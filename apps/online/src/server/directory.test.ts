// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Entry, Library, ShareResult } from "../shared/model.js";
import type { Env, Principal } from "./common.js";
import { remember } from "./directory.js";
import { deliveryFixture, fixture, json, rejected } from "./library-fixtures.js";

type Client = ReturnType<typeof fixture>;

function next(page: Library) {
  expect(page.nextCursor).toBeTruthy();
  return "?cursor=" + encodeURIComponent(page.nextCursor!);
}

// Run another operation between an internal service reading its state and the caller getting the reply.
function beforeReply(env: Env, path: string, change: () => Promise<void>) {
  const get = env.LIBRARY.get;
  const fetch = vi.fn(async (id: unknown, req: Request) => {
    const response = await get(id).fetch(req);
    await change();
    return response;
  });
  vi.spyOn(env.LIBRARY, "get").mockImplementationOnce((id) => ({
    fetch(req) {
      expect(new URL(req.url).pathname).toBe(path);
      return fetch(id, req);
    },
  }));
  return fetch;
}

async function shareWithOwner(client: Client, author: Principal) {
  const send = (path: string, body: unknown) =>
    client.request(path, body, author, undefined, author);
  const doc = await json<Entry>(send("/documents", { title: "共享", markdown: "稿" }), 201);
  await json(
    send("/documents/" + doc.id + "/access", {
      type: "grant",
      userId: client.owner.id,
      role: "viewer",
    }),
  );
  return doc;
}

it("rejects a grant that crossed epochs while reading JSON before looking up the account", async () => {
  const { create, request, owner, guest, env, db } = fixture();
  const { path, entry } = await create();
  const lookup = vi.spyOn(env.LIBRARY, "get");
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        await json(request(path + "/trash", { trashed: true }));
        await json(request(path + "/trash", { trashed: false }));
        controller.enqueue(
          new TextEncoder().encode(
            JSON.stringify({ type: "grant", userId: guest.id, role: "editor" }),
          ),
        );
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  await rejected(
    request(path + "/access", stream, owner, { "Content-Type": "application/json" }),
    409,
    "conflict",
  );
  expect(lookup).not.toHaveBeenCalled();
  expect(db.load(entry.id)).toMatchObject({ epoch: 3, access: { members: [] } });
});

it("does not apply an in-flight grant after trash and restore, but accepts a fresh grant", async () => {
  const { create, request, register, guest, list, env, db } = fixture();
  const { path, entry } = await create();
  await register(guest);
  const grant = { type: "grant", userId: guest.id, role: "editor" };
  const lookup = beforeReply(env, "/lookup", async () => {
    await json(request(path + "/trash", { trashed: true }));
    await json(request(path + "/trash", { trashed: false }));
  });
  await rejected(request(path + "/access", grant), 409, "conflict");
  expect(lookup).toHaveBeenCalledOnce();
  expect(db.load(entry.id)).toMatchObject({ epoch: 3, access: { members: [] } });
  await rejected(request(path, undefined, guest), 403, "forbidden");
  expect((await list(guest)).documents).toEqual([]);
  await json(request(path + "/access", grant));
  expect((await list(guest)).documents).toMatchObject([{ id: entry.id, role: "editor" }]);
});

it("reads only the owned index even when a shared owner is unavailable", async () => {
  const client = fixture();
  const { owner, guest, register, create, db, list, env, unavailable } = client;
  await register(owner);
  const { entry } = await create();
  const shared = await shareWithOwner(client, guest);
  db.kv.put("inbox", [{ owner: guest.id, id: shared.id }]);
  unavailable.add(guest.id);
  const calls = vi.spyOn(env.LIBRARY, "get");
  expect(await list(owner, "?owned=1")).toEqual({
    documents: [entry],
    used: entry.bytes,
    quota: 100_000_000,
    incomplete: false,
  });
  expect(calls).not.toHaveBeenCalled();
  expect(db.kv.get("inbox")).toBeDefined();
  expect(await list()).toMatchObject({ documents: [entry], incomplete: true });
  unavailable.delete(guest.id);
  expect((await list()).documents).toMatchObject([entry, { id: shared.id, role: "viewer" }]);
});

it("retains 101 distinct grants from one owner and rechecks the next page without repeating owned entries", async () => {
  const client = fixture();
  const { owner, guest, register, create, list, request, env } = client;
  await register(owner);
  const { entry } = await create();
  const ids: string[] = [];
  for (let i = 0; i < 101; i++) ids.push((await shareWithOwner(client, guest)).id);
  const sorted = ids.toSorted();
  const calls = vi.spyOn(env.LIBRARY, "get");
  const first = await list();
  expect(calls).toHaveBeenCalledOnce();
  expect(first.incomplete).toBe(false);
  expect(first.documents.map((doc) => doc.id)).toEqual([entry.id, ...sorted.slice(0, 100)]);
  const query = next(first);
  const last = sorted[100]!;
  const page = await list(owner, query);
  expect(page).toEqual({
    documents: [expect.objectContaining({ id: last, role: "viewer" })],
    used: entry.bytes,
    quota: first.quota,
    incomplete: false,
  });
  await json(
    request(
      "/documents/" + last + "/access",
      { type: "remove", userId: owner.id },
      guest,
      undefined,
      guest,
    ),
  );
  expect((await list(owner, query)).documents).toEqual([]);
  expect((await list()).nextCursor).toBeUndefined();
});

it("stops after 40 owner lookups and reports only actual failures as incomplete", async () => {
  const client = fixture();
  const { owner, guest, register, list, env, unavailable } = client;
  await register(owner);
  const ids: string[] = [];
  for (let i = 1; i <= 41; i++) {
    const author = { ...guest, id: i.toString(16).padStart(64, "0") };
    ids.push((await shareWithOwner(client, author)).id);
  }
  const calls = vi.spyOn(env.LIBRARY, "get");
  const first = await list();
  expect(calls).toHaveBeenCalledTimes(40);
  expect(first.incomplete).toBe(false);
  expect(first.documents.map((d) => d.id)).toEqual(ids.slice(0, 40));
  const query = next(first);
  const lastOwner = (41).toString(16).padStart(64, "0");
  unavailable.add(lastOwner);
  expect(await list(owner, query)).toMatchObject({ documents: [], incomplete: true });
  unavailable.delete(lastOwner);
  const last = await list(owner, query);
  expect(last).toMatchObject({ documents: [{ id: ids[40] }], incomplete: false });
  expect(last.nextCursor).toBeUndefined();
});

it("migrates the legacy inbox once and continues past a full page of obsolete addresses", async () => {
  const client = fixture();
  const { owner, guest, register, db, list } = client;
  await register(owner);
  const shared = await shareWithOwner(client, guest);
  for (const [key] of db.kv.list({ prefix: "inbox:" })) db.kv.delete(key);
  db.kv.put("inbox", [{ owner: guest.id, id: shared.id }]);
  for (let i = 0; i < 100; i++) remember(db, { owner: "0".repeat(64), id: crypto.randomUUID() });
  const first = await list();
  expect(first).toMatchObject({ documents: [], incomplete: false });
  expect(db.kv.get("inbox")).toBeUndefined();
  expect([...db.kv.list({ prefix: "inbox:" })]).toHaveLength(1);
  const last = await list(owner, next(first));
  expect(last.documents).toMatchObject([{ id: shared.id, role: "viewer" }]);
  expect(last.nextCursor).toBeUndefined();
  expect(await list()).toEqual(last);
});

it("rolls back an interrupted legacy migration and keeps the addresses for retry", async () => {
  const { db, guest, request, unavailable, list } = fixture();
  const legacy = [1, 2].map(() => ({ owner: guest.id, id: crypto.randomUUID() }));
  db.kv.put("inbox", legacy);
  const put = db.kv.put.bind(db.kv);
  const write = vi
    .spyOn(db.kv, "put")
    .mockImplementationOnce(put)
    .mockImplementationOnce(() => {
      throw new Error("storage unavailable");
    });
  await rejected(request("/library"), 500, "unavailable");
  write.mockRestore();
  expect(db.kv.get("inbox")).toEqual(legacy);
  expect([...db.kv.list({ prefix: "inbox:" })]).toHaveLength(0);
  unavailable.add(guest.id);
  expect((await list()).incomplete).toBe(true);
  expect(db.kv.get("inbox")).toBeUndefined();
  expect([...db.kv.list({ prefix: "inbox:" })]).toHaveLength(2);
});

it("does not prune a newer grant when an old empty summary arrives late", async () => {
  const client = fixture();
  const { owner, guest, register, request, list, env } = client;
  await register(owner);
  const shared = await shareWithOwner(client, guest);
  const share = (body: object) =>
    json(request("/documents/" + shared.id + "/access", body, guest, undefined, guest));
  await share({ type: "remove", userId: owner.id });
  const summaries = beforeReply(env, "/summaries", async () => {
    await share({ type: "grant", userId: owner.id, role: "editor" });
  });
  expect(await list()).toMatchObject({ documents: [], incomplete: false });
  expect(summaries).toHaveBeenCalledOnce();
  expect((await list()).documents).toMatchObject([{ id: shared.id, role: "editor" }]);
});

it("rejects invalid cursors and ambiguous owned-only pagination", async () => {
  const { request } = fixture();
  for (const query of ["?cursor=", "?cursor=bad", "?owned=1&cursor=bad", "?owned=0"]) {
    await rejected(request("/library" + query), 400, "invalid");
  }
});

describe("durable shared address delivery", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("recovers a 503 on the next due owner listing without repeating the grant", async () => {
    const { send, grant, share, guest, owner, entry, path, request, list, pending } =
      await deliveryFixture();
    send.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await json(request(share, grant));
    expect(await json(request(path, undefined, guest))).toMatchObject({ role: "viewer" });
    expect((await list(guest)).documents).toEqual([]);
    expect(pending()).toHaveLength(1);
    expect(console.warn).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(4_999);
    await list();
    expect(send).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    await Promise.all([list(), list()]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(
      guest.id,
      { owner: owner.id, id: entry.id },
      expect.any(Function),
    );
    expect(pending()).toEqual([]);
    expect((await list(guest)).documents).toEqual([{ ...entry, role: "viewer" }]);
    vi.advanceTimersByTime(60_000);
    await list();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each(["delivery-due:", "record:"])(
    "rolls back both the grant and address when writing %s fails",
    async (prefix) => {
      const { db, entry, request, share, grant, guest, send, pending } = await deliveryFixture();
      const put = db.kv.put.bind(db.kv);
      vi.spyOn(db.kv, "put").mockImplementation((key, value) => {
        if (key.startsWith(prefix)) throw new Error("write interrupted");
        put(key, value);
      });
      await rejected(request(share, grant), 500, "unavailable");
      expect(db.can(db.load(entry.id), guest.id).read).toBe(false);
      expect(send).not.toHaveBeenCalled();
      expect(pending()).toEqual([]);
      expect([...db.kv.list({ prefix: "delivery:" })]).toEqual([]);
    },
  );

  it("replays an approved request idempotently after a lost reply and backs off on a negative acknowledgement", async () => {
    const { send, guest, entry, share, request, list, pending } = await deliveryFixture();
    const result = await json<ShareResult>(
      request(share, { type: "request", role: "editor" }, guest),
    );
    const { createdAt } = result.access.requests[0]!;
    send
      .mockImplementationOnce(async (_to, _address, forward) => {
        await forward();
        throw new Error("reply lost");
      })
      .mockResolvedValueOnce(Response.json(false));
    await json(
      request(share, {
        type: "review",
        approve: true,
        userId: guest.id,
        role: "editor",
        createdAt,
      }),
    );
    expect((await list(guest)).documents).toEqual([{ ...entry, role: "editor" }]);
    vi.advanceTimersByTime(5_000);
    await list();
    expect(pending()).toHaveLength(1);
    vi.advanceTimersByTime(9_999);
    await list();
    expect(send).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    await json(request(share, { type: "settings", patch: { allowRequests: false } }));
    expect(send).toHaveBeenCalledTimes(3);
    expect(pending()).toEqual([]);
    expect((await list(guest)).documents).toEqual([{ ...entry, role: "editor" }]);
  });

  it("keeps a newer undelivered grant when an earlier success arrives after revocation and pruning", async () => {
    const { send, guest, share, grant, request, list, pending } = await deliveryFixture();
    send.mockImplementationOnce(async (_to, _address, forward) => {
      const ack = await forward();
      await json(request(share, { type: "remove", userId: guest.id }));
      await list(guest);
      send.mockResolvedValueOnce(new Response(null, { status: 503 }));
      await json(request(share, { ...grant, role: "editor" }));
      return ack;
    });
    await json(request(share, grant));
    expect(send).toHaveBeenCalledTimes(2);
    expect((await list(guest)).documents).toEqual([]);
    expect(pending()).toHaveLength(1);
    vi.advanceTimersByTime(5_000);
    await list();
    expect((await list(guest)).documents).toMatchObject([{ role: "editor" }]);
    expect(pending()).toEqual([]);
  });

  it.each(["removed", "trashed", "deleted", "expired"])(
    "retires %s addresses before issuing any retry",
    async (state) => {
      const { send, guest, share, grant, path, request, list, pending } = await deliveryFixture();
      send.mockRejectedValueOnce(new Error("unavailable"));
      if (state === "expired") {
        const { token } = await json<ShareResult>(
          request(share, { type: "createLink", role: "viewer", expiresAt: Date.now() + 5_000 }),
        );
        await json(request(share, { type: "redeemLink", token }, guest));
        expect(JSON.stringify(pending())).not.toContain(token);
      } else {
        await json(request(share, grant));
        if (state === "removed") await json(request(share, { type: "remove", userId: guest.id }));
        else {
          const trash = await json<Entry>(request(path + "/trash", { trashed: true }));
          if (state === "deleted")
            await json(request(path + "/delete", { version: trash.version }));
        }
      }
      expect(pending()).toHaveLength(1);
      vi.advanceTimersByTime(5_000);
      await list();
      expect(send).toHaveBeenCalledOnce();
      expect(pending()).toEqual([]);
      expect((await list(guest)).documents).toEqual([]);
    },
  );

  it("bounds replay per first page and lets other addresses progress despite repeated failures", async () => {
    const { send, owner, guest, share, grant, request, create, list, pending } =
      await deliveryFixture();
    send.mockRejectedValue(new Error("unavailable"));
    await json(request(share, grant));
    for (let i = 0; i < 5; i++) await json(request((await create()).path + "/access", grant));
    expect(pending()).toHaveLength(6);
    send.mockClear();
    vi.advanceTimersByTime(5_000);
    expect((await list(owner, "?owned=1")).documents).toHaveLength(6);
    expect(send).not.toHaveBeenCalled();
    expect(await list()).toMatchObject({ incomplete: false });
    expect(send).toHaveBeenCalledTimes(4);
    send.mockImplementation((_to, _address, forward) => forward());
    await list();
    expect(send).toHaveBeenCalledTimes(6);
    expect(new Set(send.mock.calls.map(([, address]) => address.id)).size).toBe(6);
    expect((await list(guest)).documents).toHaveLength(2);
    expect(pending()).toHaveLength(4);
  });

  it("coalesces repeated grants while keeping different recipients of one document separate", async () => {
    const { send, share, grant, guest, other, register, request, list, pending } =
      await deliveryFixture();
    await register(other);
    send.mockRejectedValue(new Error("unavailable"));
    await json(request(share, grant));
    await json(request(share, { ...grant, role: "editor" }));
    await json(request(share, { ...grant, userId: other.id }));
    expect(pending()).toHaveLength(2);
    send.mockClear().mockImplementation((_to, _address, forward) => forward());
    vi.advanceTimersByTime(5_000);
    await list();
    expect(send.mock.calls.map(([recipient]) => recipient).sort()).toEqual(
      [guest.id, other.id].sort(),
    );
    expect((await list(guest)).documents).toMatchObject([{ role: "editor" }]);
    expect((await list(other)).documents).toMatchObject([{ role: "viewer" }]);
    expect(pending()).toEqual([]);
  });

  it("retries an acknowledged address after cleanup rollback without duplicating the inbox entry", async () => {
    const { db, share, grant, request, guest, list, entry, send, pending } =
      await deliveryFixture();
    const remove = db.kv.delete.bind(db.kv);
    const deletion = vi.spyOn(db.kv, "delete").mockImplementation((key) => {
      if (key.startsWith("delivery-due:")) throw new Error("cleanup interrupted");
      return remove(key);
    });
    await json(request(share, grant));
    deletion.mockRestore();
    expect(pending()).toHaveLength(1);
    expect((await list(guest)).documents).toEqual([{ ...entry, role: "viewer" }]);
    vi.advanceTimersByTime(5_000);
    await list();
    expect(send).toHaveBeenCalledTimes(2);
    expect(pending()).toEqual([]);
    expect((await list(guest)).documents).toEqual([{ ...entry, role: "viewer" }]);
  });

  it("limits the wait for a stalled recipient and leaves the job durable", async () => {
    const { send, share, grant, request, list, entry, pending } = await deliveryFixture();
    send.mockRejectedValueOnce(new Error("unavailable"));
    await json(request(share, grant));
    send.mockImplementationOnce(() => new Promise<Response>(() => {}));
    vi.advanceTimersByTime(5_000);
    const page = list();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await page).toMatchObject({ documents: [entry], incomplete: false });
    expect(send).toHaveBeenCalledTimes(2);
    expect(pending()).toHaveLength(1);
  });
});
