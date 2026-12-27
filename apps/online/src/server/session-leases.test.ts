// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { docPath } from "../shared/model.js";
import { beginVault } from "../vault/crypto.js";
import { authFixture, origin } from "./auth-fixtures.js";
import { internal, sha256 } from "./common.js";
import { fixture, json, rejected } from "./library-fixtures.js";
import { serve } from "./router.js";
import { signIn } from "./sessions.js";

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function setup(asGuest = false) {
  const library = fixture();
  const auth = authFixture();
  const env = { ...auth.env, LIBRARY: library.env.LIBRARY };
  const { id, name } = asGuest ? library.guest : library.owner;
  const signed = await signIn(new Request(origin), env, { id, name }, true);
  const cookie = signed.headers.getSetCookie()[0]!.split(";")[0]!;
  const sid = await sha256("sid:" + cookie.split("=")[1]);
  const identity = auth.identities.get(sid)!;
  function post(path: string, body: unknown, extra?: Record<string, string>) {
    return serve(
      new Request(origin + path, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: origin,
          "X-ThatsWrite": "1",
          "X-Account": id,
          "Content-Type": "application/json",
          ...extra,
        },
        body: body instanceof ReadableStream ? body : JSON.stringify(body),
        duplex: "half",
      } as RequestInit),
      env,
    );
  }
  return { ...library, env, identity, sid, cookie, post, logout: () => post("/api/logout", {}) };
}

// Consume the first chunk only after Library has started processing the request.
function duringBody(body: unknown, change: () => Promise<void>) {
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        controller.enqueue(
          body instanceof Uint8Array ? body : new TextEncoder().encode(JSON.stringify(body)),
        );
        await change();
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
}

it("fences a pending create on logout without any WebSocket registration", async () => {
  const { post, logout, db } = await setup();
  let loggedOut = false;
  const body = duringBody({ title: "文档", markdown: "a" }, async () => {
    expect(await json(logout())).toEqual({ ok: true });
    loggedOut = true;
  });
  await rejected(post("/api/documents", body), 403, "forbidden");
  expect(loggedOut).toBe(true);
  expect(db.index()).toEqual([]);
  expect(db.used).toBe(0);
  await rejected(post("/api/documents", { title: "文档", markdown: "b" }), 401, "expired");
});

it("fences a guest upload in the owner's library on logout", async () => {
  const { post, logout, db, create, guest, request } = await setup(true);
  const { entry, path } = await create();
  await json(request(path + "/access", { type: "grant", userId: guest.id, role: "editor" }));
  const stream = duringBody(new Uint8Array([1, 2]), async () => {
    expect((await logout()).status).toBe(200);
  });
  await rejected(
    post(docPath(entry) + "/assets", stream, {
      "Content-Type": "application/octet-stream",
      "X-Name": "a.bin",
    }),
    403,
    "forbidden",
  );
  expect(db.load(entry.id).assets).toEqual([]);
  expect(db.used).toBe(entry.bytes);
});

it("invalidates an in-flight write before a different account is signed in", async () => {
  const { post, cookie, env, guest, db } = await setup();
  const body = duringBody({ title: "旧账号", markdown: "a" }, async () => {
    const signed = await signIn(
      new Request(origin, { headers: { Cookie: cookie } }),
      env,
      {
        id: guest.id,
        name: guest.name,
      },
      true,
    );
    expect((await signed.json()).user.id).toEqual(guest.id);
  });
  await rejected(post("/api/documents", body), 403, "forbidden");
  expect(db.index()).toEqual([]);
});

it("retains pre-upgrade socket registrations when issuing new write leases", async () => {
  const { identity, post, logout, guest, env } = await setup();
  const previous = identity.storage.kv.get("value") as { principal: unknown; expiresAt: number };
  identity.storage.kv.put("value", {
    principal: previous.principal,
    expiresAt: previous.expiresAt,
    watchers: [guest.id],
  });
  await json(post("/api/documents", { title: "文档", markdown: "a" }), 201);
  vi.advanceTimersByTime(120_000);
  const calls = vi.spyOn(env.LIBRARY, "get");
  expect(await json(logout())).toEqual({ ok: true });
  expect(calls).toHaveBeenCalledExactlyOnceWith(guest.id);
});

it("retains the previous vault when logout occurs during a replacement", async () => {
  const { post, logout, owner, db } = await setup();
  const id = crypto.randomUUID();
  const vault = beginVault();
  const { session, envelope } = await vault.create(
    { accountId: owner.id, documentId: id },
    vault.recoveryCode,
    { title: "标题", markdown: "a", assets: [] },
  );
  const path = docPath({ owner: owner.id, id }) + "/vault";
  await json(post(path, { version: 0, envelope }), 201);
  const next = await session.seal({ title: "标题", markdown: "b", assets: [] });
  session.lock();
  const body = duringBody({ version: 1, envelope: next }, async () => {
    expect((await logout()).status).toBe(200);
  });
  await rejected(post(path, body), 403, "forbidden");
  expect(db.archive(db.load(id))).toBe(envelope);
  expect(db.load(id).version).toBe(1);
});

it("checks revocation after a grant lookup, even in a library with no socket", async () => {
  const client = await setup();
  const { entry } = await client.create();
  await client.register(client.guest);
  const get = client.env.LIBRARY.get;
  const lookup = vi.fn(async () => {
    expect((await client.logout()).status).toBe(200);
  });
  vi.spyOn(client.env.LIBRARY, "get").mockImplementation((id) => ({
    async fetch(request) {
      const response = await get(id).fetch(request);
      if (new URL(request.url).pathname === "/lookup") await lookup();
      return response;
    },
  }));
  await rejected(
    client.post(docPath(entry) + "/access", {
      type: "grant",
      userId: client.guest.id,
      role: "viewer",
    }),
    403,
    "forbidden",
  );
  expect(lookup).toHaveBeenCalledOnce();
  expect(client.db.load(entry.id).access.members).toEqual([]);
});

it("never lets a delayed write outlive a watch reclaimed before logout", async () => {
  const { post, logout, db, sid } = await setup();
  const body = duringBody({ title: "文档", markdown: "a" }, async () => {
    vi.advanceTimersByTime(120_000);
    expect(await json(logout())).toEqual({ ok: true });
  });
  await rejected(post("/api/documents", body), 403, "forbidden");
  expect(db.kv.get("revoked:" + sid)).toBeUndefined();
  expect(db.index()).toEqual([]);
});

it("does not treat a failed logout as a successful one on retry", async () => {
  const { post, logout, unavailable, owner, db, sid } = await setup();
  const body = duringBody({ title: "文档", markdown: "a" }, async () => {
    unavailable.add(owner.id);
    await rejected(logout(), 503, "partial_logout");
    await rejected(logout(), 503, "partial_logout");
    unavailable.clear();
    await rejected(post("/api/documents", { title: "文档", markdown: "b" }), 401, "expired");
    expect(await json(logout())).toEqual({ ok: true });
  });
  await rejected(post("/api/documents", body), 403, "forbidden");
  expect(db.kv.get("revoked:" + sid)).toBeGreaterThan(Date.now());
  expect(db.index()).toEqual([]);
});

it("shares a watch across HTTP and heartbeats, writing only on initial registration or renewal", async () => {
  const { post, logout, owner, identity, env, sid, db } = await setup();
  const put = vi.spyOn(identity.storage.kv, "put");
  const fetch = vi.spyOn(identity.object, "fetch");
  for (let i = 0; i < 3; i++)
    await json(post("/api/documents", { title: "文档", markdown: "a" }), 201);
  const heartbeat = () => internal(env.IDENTITY, sid, "/read?watch=" + owner.id);
  for (let i = 0; i < 4; i++) {
    vi.advanceTimersByTime(12_000);
    expect((await (await heartbeat()).json()).id).toEqual(owner.id);
  }
  expect(fetch).toHaveBeenCalledTimes(7);
  expect(put).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(12_000);
  expect((await (await heartbeat()).json()).watchUntil).toBe(Date.now() + 120_000);
  expect(put).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(60_000);
  expect(await json(logout())).toEqual({ ok: true });
  expect(db.kv.get("revoked:" + sid)).toBeGreaterThan(Date.now());
  expect(await (await heartbeat()).json()).toBeNull();
});
