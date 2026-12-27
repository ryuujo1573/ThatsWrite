// @vitest-environment node
import { expect, it, vi } from "vitest";
import type { ArchiveData, Asset, DocData, Entry, ShareResult } from "../shared/model.js";
import { beginVault, openVault } from "../vault/crypto.js";
import { fixture, json, rejected } from "./library-fixtures.js";

async function vaultFixture(markdown = "保密正文") {
  const client = fixture();
  const documentId = crypto.randomUUID();
  const context = { accountId: client.owner.id, documentId };
  const path = "/documents/" + documentId;
  const vault = path + "/vault";
  const setup = beginVault();
  const recoveryCode = setup.recoveryCode;
  const archive = {
    title: "保密标题",
    markdown,
    assets: [{ name: "保密附件", dataBase64: "AAE=" }],
  };
  const { session, envelope } = await setup.create(context, recoveryCode, archive);
  const entry = await json<Entry>(client.request(vault, { version: 0, envelope }), 201);
  return { ...client, context, entry, path, vault, archive, recoveryCode, session, envelope };
}

it("rejects a structurally undecodable ciphertext before replacing a readable vault", async () => {
  const { vault, request, envelope, entry } = await vaultFixture();
  const invalid = JSON.parse(envelope);
  // No byte string encodes to a base64url length of 1 modulo 4.
  invalid.payload.ciphertext = "A".repeat(25);
  const response = await request(vault, {
    version: entry.version,
    envelope: JSON.stringify(invalid),
  });
  const { envelope: stored, ...metadata } = await json<ArchiveData>(request(vault));
  expect.soft(response.status).toBe(400);
  expect.soft(await response.json()).toMatchObject({ code: "invalid_archive" });
  expect.soft(metadata).toEqual(entry);
  expect(stored === envelope, "last readable ciphertext preserved").toBe(true);
});

it("keeps a sealed archive out of the directory, Markdown routes and other accounts", async () => {
  const {
    db,
    entry,
    context,
    path,
    vault,
    request,
    upload,
    guest,
    list,
    envelope,
    recoveryCode,
    archive,
  } = await vaultFixture();
  expect(entry).toMatchObject({ kind: "vault", owner: context.accountId, bytes: envelope.length });
  expect(await list()).toEqual({
    used: envelope.length,
    quota: 100_000_000,
    incomplete: false,
    documents: [entry],
  });
  expect(entry).not.toHaveProperty("envelope");
  expect(db.kv.get("body:" + entry.id)).toBeUndefined();
  const stored = [...db.kv.list()]
    .map(
      ([key, value]) =>
        key +
        (value instanceof Uint8Array ? new TextDecoder().decode(value) : JSON.stringify(value)),
    )
    .join("");
  for (const secret of [archive.title, archive.markdown, archive.assets[0]!.name, recoveryCode]) {
    expect(stored).not.toContain(secret);
  }
  for (const route of ["", "/metadata", "/export", "/access"]) {
    await rejected(request(path + route), 404, "not_found");
  }
  await rejected(
    request(path + "/access", { type: "settings", patch: { privateOnly: false } }),
    404,
    "not_found",
  );
  await rejected(request(path + "/notes", { type: "post", message: "hello" }), 404, "not_found");
  await rejected(upload(path, new Uint8Array([1]), "secret"), 403, "forbidden");
  await rejected(request(vault, undefined, guest), 403, "forbidden");
  await rejected(request(vault, { version: entry.version, envelope }, guest), 403, "forbidden");
  await rejected(
    request(vault, { version: entry.version, envelope, title: archive.title }),
    400,
    "invalid",
  );
  expect((await list(guest)).documents).toEqual([]);
  const saved = await json<ArchiveData>(request(vault));
  expect(saved).toEqual({ ...entry, envelope });
  expect((await openVault(context, saved.envelope, { recoveryCode })).archive).toEqual(archive);
});

it("reclaims trailing ciphertext chunks on shrink, rejects stale saves and purges only after trash", async () => {
  const { db, entry, vault, path, request, envelope, session } = await vaultFixture(
    "x".repeat(800_000),
  );
  const chunks = () => Array.from(db.kv.list({ prefix: "file:" + entry.id + ":vault:" })).length;
  expect(chunks()).toBe(2);
  const smaller = await session.seal({ markdown: "新稿" });
  const saved = await json<Entry>(request(vault, { version: entry.version, envelope: smaller }));
  expect(saved.version).toBe(entry.version + 1);
  expect(chunks()).toBe(1);
  await rejected(request(vault, { version: entry.version, envelope }), 409, "conflict");
  expect(await json(request(vault))).toEqual({ ...saved, envelope: smaller });
  const trash = await json<Entry>(request(path + "/trash", { trashed: true }));
  await rejected(request(vault, { version: trash.version, envelope }), 404, "not_found");
  expect(db.used).toBe(smaller.length);
  await json(request(path + "/delete", { version: trash.version }));
  expect(chunks()).toBe(0);
  expect(db.used).toBe(0);
});

it("serves only matching image signatures inline and enforces download rights separately", async () => {
  const { create, upload, request, owner, guest, register } = fixture();
  const { path } = await create();
  await register(guest);
  await json(request(path + "/access", { type: "grant", userId: guest.id, role: "viewer" }));
  const png = new Uint8Array(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  const file = await json<Asset>(upload(path, png, "图.png", owner, "image/png"), 201);
  const url = path + "/assets/" + file.id;
  await rejected(request(url, undefined, guest), 403, "forbidden");
  const image = await request(url + "/inline", undefined, guest);
  expect(image.status).toBe(200);
  expect(image.headers.get("content-type")).toBe("image/png");
  expect(image.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''%E5%9B%BE.png");
  expect(image.headers.get("x-content-type-options")).toBe("nosniff");
  expect(new Uint8Array(await image.arrayBuffer())).toEqual(png);
  const mismatch = await json<Asset>(upload(path, png, "wrong.jpg", owner, "image/jpeg"), 201);
  expect(mismatch.mediaType).toBe("application/octet-stream");
  const wrong = path + "/assets/" + mismatch.id;
  await rejected(request(wrong + "/inline"), 403, "forbidden");
  const attachment = await request(wrong);
  expect(attachment.headers.get("content-disposition")).toMatch(/^attachment;/);
  expect(attachment.headers.get("content-type")).toBe("application/octet-stream");
  await rejected(upload(path, png, "../bad"), 400, "invalid");
  await rejected(upload(path, new Uint8Array(8_000_001), "large"), 413, "too_large");
  await rejected(upload(path, png, "guest.png", guest), 403, "forbidden");
  expect((await json<DocData>(request(path))).assets).toEqual([file, mismatch]);
});

function uploadDuring(change: () => Promise<void>) {
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        controller.enqueue(new Uint8Array([1]));
        await change();
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
}

it("rechecks an editor grant after reading the upload stream", async () => {
  const { create, request, register, upload, guest, db } = fixture();
  const { entry, path } = await create();
  await register(guest);
  await json(request(path + "/access", { type: "grant", userId: guest.id, role: "editor" }));
  const stream = uploadDuring(async () => {
    await json(request(path + "/access", { type: "remove", userId: guest.id }));
  });
  await rejected(upload(path, stream, "late.bin", guest), 403, "forbidden");
  expect(db.load(entry.id).assets).toEqual([]);
  expect(db.used).toBe(entry.bytes);
  expect([...db.kv.list({ prefix: "file:" })]).toEqual([]);
});

it("discards a pending upload if a restore changes the document epoch", async () => {
  const { create, request, upload, db } = fixture();
  const { path, entry } = await create();
  const versions = path + "/revisions";
  await json(request(versions, { type: "save", label: "备份", version: entry.version }));
  const { id } = db.load(entry.id).revisions[0]!;
  const stream = uploadDuring(async () => {
    await json(request(versions, { type: "restore", id, version: entry.version }));
  });
  await rejected(upload(path, stream, "stale.bin"), 409, "conflict");
  expect(db.load(entry.id)).toMatchObject({ assets: [], epoch: 2 });
  expect([...db.kv.list({ prefix: "file:" })]).toEqual([]);
});

it("marks a directory incomplete during an owner outage and fetches fresh metadata on recovery", async () => {
  const { create, request, register, guest, owner, list, unavailable } = fixture();
  const { path, entry } = await create();
  await register(guest);
  await json(request(path + "/access", { type: "grant", userId: guest.id, role: "viewer" }));
  expect((await list(guest)).documents).toEqual([{ ...entry, role: "viewer" }]);
  unavailable.add(owner.id);
  expect(await list(guest)).toMatchObject({ incomplete: true, documents: [] });
  unavailable.delete(owner.id);
  const renamed = await json<Entry>(
    request(path + "/rename", { previous: entry.title, title: "第二稿" }),
  );
  expect(await list(guest)).toMatchObject({
    incomplete: false,
    documents: [{ ...renamed, role: "viewer" }],
  });
});

it("projects a temporary link upgrade into the recipient directory and falls back to the direct role on revocation", async () => {
  const { create, request, register, guest, other, db, list } = fixture();
  const { path, entry } = await create();
  const access = path + "/access";
  await register(guest);
  const grant = { type: "grant", userId: guest.id, role: "commenter" };
  await rejected(request(access, { ...grant, userId: other.id }), 404, "unknown_user");
  const direct = await json<ShareResult>(request(access, { ...grant, name: "错误的名字" }));
  expect(direct.access.members).toEqual([
    { userId: guest.id, name: guest.name, role: "commenter" },
  ]);
  await json(request(path + "/star", { starred: true }));
  await json(request(access, { type: "request", role: "viewer", reason: "私人理由" }, other));
  const expiresAt = Date.now() + 60_000;
  const invitation = await json<ShareResult>(
    request(access, { type: "createLink", role: "editor", expiresAt }),
  );
  const token = invitation.token!;
  expect(token).toMatch(/^[\w-]{43}$/);
  const link = invitation.access.links[0]!;
  expect(link).toEqual({ id: expect.any(String), role: "editor", expiresAt });
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const digest = Buffer.from(hash).toString("hex");
  const persisted = db.load(entry.id);
  expect(persisted.access.links[0]!.digest).toBe(digest);
  expect(JSON.stringify(persisted)).not.toContain(token);
  await rejected(request(access, { type: "redeemLink", digest }, other), 400, "invalid");
  const redeem = { type: "redeemLink", token };
  const redeemed = await json<ShareResult>(request(access, redeem, guest));
  expect(redeemed).not.toHaveProperty("token");
  expect(redeemed.access).toMatchObject({
    permissions: { edit: true },
    members: [],
    requests: [],
    settings: null,
    links: [],
  });
  const own = await json(request(access));
  expect(JSON.stringify(own)).not.toContain(digest);
  expect(JSON.stringify(own)).not.toContain(token);
  expect((await list()).documents).toEqual([{ ...entry, starred: true, requests: 1 }]);
  expect(await list(guest)).toEqual({
    documents: [{ ...entry, role: "editor" }],
    used: 0,
    quota: 100_000_000,
    incomplete: false,
  });
  expect((await request(path + "/export", undefined, guest)).status).toBe(200);
  await json(request(access, { type: "revokeLink", id: link.id }));
  await rejected(request(access, redeem, guest), 403, "forbidden");
  await rejected(request(path + "/export", undefined, guest), 403, "forbidden");
  expect((await list(guest)).documents).toEqual([{ ...entry, role: "commenter" }]);
  await json(request(access, { type: "remove", userId: guest.id }));
  expect((await list(guest)).documents).toEqual([]);
  await rejected(request(path, undefined, guest), 403, "forbidden");
});

it("revalidates remembered links at their exact expiry even without an owner write", async () => {
  const { create, request, list, guest } = fixture();
  const { path } = await create();
  const expiresAt = Date.now() + 60_000;
  const access = path + "/access";
  const { token } = await json<ShareResult>(
    request(access, { type: "createLink", role: "viewer", expiresAt }),
  );
  const redeem = { type: "redeemLink", token };
  await json(request(access, redeem, guest));
  const now = vi.spyOn(Date, "now").mockReturnValue(expiresAt - 1);
  try {
    expect((await list(guest)).documents).toHaveLength(1);
    now.mockReturnValue(expiresAt);
    expect((await list(guest)).documents).toEqual([]);
    await rejected(request(path, undefined, guest), 403, "forbidden");
    await rejected(request(access, redeem, guest), 403, "forbidden");
  } finally {
    now.mockRestore();
  }
});

it("requires a current access request and never resurrects grants, invitations or requests after trash", async () => {
  const { create, request, guest, other, list } = fixture();
  const { path, entry } = await create();
  const access = path + "/access";
  const apply = { type: "request", role: "editor", reason: " 协作 " };
  const pending = await json<ShareResult>(request(access, apply, guest));
  expect(pending.access.permissions.read).toBe(false);
  expect(pending.access.requests).toEqual([
    {
      userId: guest.id,
      name: guest.name,
      role: "editor",
      reason: "协作",
      createdAt: expect.any(Number),
    },
  ]);
  await rejected(request(path, undefined, guest), 403, "forbidden");
  expect((await list(guest)).documents).toEqual([]);
  const { createdAt } = pending.access.requests[0]!;
  const review = { type: "review", approve: true, userId: guest.id, role: "editor", createdAt };
  await rejected(request(access, { ...review, role: "viewer" }), 403, "forbidden");
  await rejected(request(access, { ...review, createdAt: createdAt - 1 }), 403, "forbidden");
  expect((await list()).documents[0]!.requests).toBe(1);
  await json(request(access, review));
  expect((await list(guest)).documents).toEqual([{ ...entry, role: "editor" }]);
  await json(request(access, apply, other));
  const { token } = await json<ShareResult>(
    request(access, { type: "createLink", role: "editor", expiresAt: Date.now() + 60_000 }),
  );
  await rejected(request(path + "/trash", { trashed: true }, guest), 403, "forbidden");
  const before = await json<DocData>(request(path));
  await json(request(path + "/trash", { trashed: true }));
  expect((await list(guest)).documents).toEqual([]);
  await json(request(path + "/trash", { trashed: false }));
  const restored = await json<DocData>(request(path));
  expect(restored.epoch).toBe(before.epoch + 2);
  expect(restored.snapshot).toBe(before.snapshot);
  expect(restored.access).toMatchObject({ members: [], links: [], requests: [] });
  await rejected(request(access, { type: "redeemLink", token }, other), 403, "forbidden");
  await rejected(request(path, undefined, guest), 403, "forbidden");
  expect((await list(guest)).documents).toEqual([]);
});

it("separates commenting from editing and history, protects replies and refunds the deleted thread", async () => {
  const { create, request, guest, owner, register, list } = fixture();
  const { path, entry } = await create();
  await register(guest);
  await json(request(path + "/access", { type: "grant", userId: guest.id, role: "commenter" }));
  const versions = path + "/revisions";
  const checkpoint = { type: "save", label: "初稿", version: entry.version };
  const baseline = await json<Entry>(request(versions, checkpoint));
  const doc = await json<DocData>(request(path));
  const metadata = () => json<DocData>(request(path + "/metadata", undefined, guest));
  expect(await metadata()).toMatchObject({ snapshot: "", revisions: [], notes: [] });
  await rejected(
    request(versions + "/" + doc.revisions[0]!.id, undefined, guest),
    403,
    "forbidden",
  );
  await rejected(request(versions, checkpoint, guest), 403, "forbidden");
  await rejected(
    request(path + "/rename", { previous: entry.title, title: "改名" }, guest),
    403,
    "forbidden",
  );
  const notes = path + "/notes";
  await json(
    request(notes, { type: "post", quote: "初稿", message: " 问 ", author: owner }, guest),
  );
  const root = (await metadata()).notes[0]!;
  expect(root).toMatchObject({
    parent: null,
    quote: "初稿",
    message: "问",
    author: { name: guest.name, id: guest.id },
    resolved: false,
  });
  const reply = { type: "post", parent: root.id, quote: "不重复计费", message: "答" };
  await json(request(notes, reply));
  const thread = await metadata();
  expect(thread.version).toBe(entry.version);
  expect(thread.notes[1]).toMatchObject({
    parent: root.id,
    quote: "",
    message: "答",
    author: { id: owner.id, name: owner.name },
  });
  expect((await list()).used).toBe(baseline.bytes + 12);
  await rejected(
    request(notes, { type: "delete", id: thread.notes[1]!.id }, guest),
    403,
    "forbidden",
  );
  const remove = { type: "delete", id: root.id };
  await rejected(request(notes, remove, guest), 403, "replies");
  await json(request(notes, { type: "resolve", id: root.id, resolved: true }, guest));
  await rejected(request(notes, reply), 400, "invalid");
  expect((await metadata()).notes).toEqual([{ ...root, resolved: true }, thread.notes[1]]);
  await json(request(notes, remove));
  expect((await metadata()).notes).toEqual([]);
  expect((await list()).used).toBe(baseline.bytes);
});
