// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../shared/model.js";
import { authFixture, accessToken, refreshToken, secret, issuer, origin } from "./auth-fixtures.js";
import { sha256, type Principal } from "./common.js";
import { serve } from "./router.js";
import { readSession } from "./sessions.js";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const write = { Origin: origin, "X-ThatsWrite": "1" };
const upgrade = { Origin: origin, Upgrade: "websocket" };
const foreign = "https://foreign.example";
const owner = "a".repeat(64);
const documentId = "252da477-1bdd-4b47-9c87-fd629d42f28d";
const socket = (account = owner) =>
  "/api/libraries/" + account + "/documents/" + documentId + "/socket";

function cookie(res: Response, kind: "flow" | "sid", ttl: number) {
  const header = res.headers
    .getSetCookie()
    .find((value) => value.startsWith("__Host-tw-" + kind + "="))!;
  const [pair, ...attributes] = header.split("; ");
  expect(attributes).toEqual(
    expect.arrayContaining(["Path=/", "Max-Age=" + ttl, "HttpOnly", "SameSite=Lax", "Secure"]),
  );
  expect(attributes.join(";")).not.toMatch(/Domain=/i);
  expect(pair!.split("=")[1]).toMatch(ttl ? /^[\w-]{43}$/ : /^$/);
  return pair!;
}

function app(provider = issuer) {
  const fixture = authFixture(provider);
  function request(
    path: string | URL,
    cookies = "",
    headers: Record<string, string> = {},
    method = "GET",
  ) {
    return serve(
      new Request(new URL(path, origin), { method, headers: { ...headers, Cookie: cookies } }),
      fixture.env,
    );
  }
  async function begin(previous = "") {
    const start = await request("/auth/login", previous, write, "POST");
    expect(start.status).toBe(200);
    const flow = cookie(start, "flow", 600);
    const { url } = (await start.json()) as { url: string };
    const callback = fixture.redirect(url);
    return { callback, flow };
  }
  function finish(callback: URL, cookies: string) {
    return request(callback, cookies, { "Sec-Fetch-Site": "cross-site" });
  }
  async function session(cookies: string) {
    const response = await request("/api/session", cookies);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    return (await response.json()) as Session;
  }
  async function login(previous = "") {
    const { callback, flow } = await begin(previous);
    const result = await finish(callback, previous ? previous + "; " + flow : flow);
    expect(result.status).toBe(303);
    expect(result.headers.get("Location")).toBe("/");
    cookie(result, "flow", 0);
    const sid = cookie(result, "sid", 28800);
    return { sid, result, flow, callback };
  }
  return { ...fixture, request, session, begin, finish, login };
}

function failed(response: Response) {
  expect(response.status).toBe(303);
  expect(response.headers.get("Location")).toBe("/?login=failed");
  cookie(response, "flow", 0);
  expect(response.headers.getSetCookie()).toHaveLength(1);
}

describe("private responses at the CDN", () => {
  it.each(["/", "/drive/", "/drive/index.html", "/api/session", "/auth/callback"])(
    "rejects caching and automatic HTML rewriting on %s",
    async (path) => {
      const { request, env } = app();
      env.ASSETS.fetch = async () =>
        new Response("<main/>", {
          headers: { "Content-Type": "text/html", "Cache-Control": "public, max-age=60" },
        });
      const result = await request(path);
      const directives = result.headers.get("Cache-Control")?.split(/,\s*/).sort();
      expect(directives).toEqual(["no-store", "no-transform", "private"]);
      expect(result.headers.get("Content-Security-Policy")).not.toContain("cloudflareinsights");
    },
  );

  it("keeps the origin caching policy on successful hashed assets", async () => {
    const { request, env } = app();
    const cache = "public, max-age=31536000, immutable";
    env.ASSETS.fetch = async () => new Response("", { headers: { "Cache-Control": cache } });
    expect((await request("/assets/entry-abc.js")).headers.get("Cache-Control")).toBe(cache);
  });
});

describe("edge throttles", () => {
  it("stops excess logins before issuer discovery and never spends a flow on them", async () => {
    const { env, request, identities, begin, finish } = app();
    const { flow, callback } = await begin();
    const limit = vi.fn(async () => ({ success: false }));
    env.SIGN_IN_LIMIT = { limit };
    const source = "192.0.2.41";
    const result = await request(
      "/auth/login",
      "",
      { ...write, "CF-Connecting-IP": source, "X-Forwarded-For": "192.0.2.101" },
      "POST",
    );
    expect(result.status).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: await sha256("tw-login:" + source) });
    expect(result.headers.has("Set-Cookie")).toBe(false);
    expect(identities.size).toBe(1);
    expect((await finish(callback, flow)).headers.get("Location")).toBe("/");
    expect(limit).toHaveBeenCalledTimes(1);
  });
  it("uses the authenticated actor only and leaves reads and logout available", async () => {
    const { env, request, library, login, session } = app();
    const { sid } = await login();
    const account = (await session(sid)).user!;
    library.mockClear();
    const limit = vi.fn(async () => ({ success: false }));
    env.MUTATION_LIMIT = { limit };
    expect((await request("/api/documents", "", write, "POST")).status).toBe(401);
    expect(
      (await request("/api/documents", sid, { ...write, "X-Actor": "ignored" }, "POST")).status,
    ).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: account.id });
    expect(library).not.toHaveBeenCalled();
    expect((await session(sid)).user?.id).toBe(account.id);
    expect((await request("/api/logout", sid, write, "POST")).status).toBe(200);
    expect(limit).toHaveBeenCalledTimes(1);
  });
});

describe("one-use login and session lifetimes", () => {
  it("cancels a claimed login while the token exchange is in flight", async () => {
    const { begin, finish, onExchange, request, identities, exchanges, library } = app();
    const { callback, flow } = await begin();
    const key = await sha256("flow:" + flow.split("=")[1]);
    let logout!: Response;
    let claimed: unknown;
    onExchange.mockImplementationOnce(async () => {
      claimed = identities.get(key)!.storage.kv.get("value");
      logout = await request("/api/logout", flow, write, "POST");
    });
    const result = await finish(callback, flow);
    expect(logout.status).toBe(200);
    cookie(logout, "flow", 0);
    failed(result);
    expect([...identities.keys()]).toEqual([key]);
    expect(claimed).toEqual({ claimed: true, expiresAt: Date.now() + 600_000 });
    failed(await finish(callback, flow));
    expect(exchanges).toHaveLength(1);
    expect(library).not.toHaveBeenCalled();
  });

  it("leaves the existing session usable if a claimed flow expires during exchange", async () => {
    const { login, begin, finish, session, onExchange, library } = app();
    const { sid } = await login();
    const { callback, flow } = await begin(sid);
    library.mockClear();
    onExchange.mockImplementationOnce(async () => {
      vi.advanceTimersByTime(600_000);
    });
    failed(await finish(callback, sid + "; " + flow));
    expect(library).not.toHaveBeenCalled();
    expect((await session(sid)).user).not.toBeNull();
  });

  it("allows a watch during exchange and fences it when logout includes both cookies", async () => {
    const { login, begin, finish, session, onExchange, request, library, exchanges } = app();
    const { sid } = await login();
    const { callback, flow } = await begin(sid);
    const cookies = sid + "; " + flow;
    library.mockClear();
    const statuses: number[] = [];
    onExchange.mockImplementationOnce(async () => {
      statuses.push((await request(socket(), cookies, upgrade)).status);
      statuses.push((await request("/api/logout", cookies, write, "POST")).status);
    });
    failed(await finish(callback, cookies));
    expect(statuses).toEqual([200, 200]);
    expect((await session(sid)).user).toBeNull();
    expect(library.mock.calls.map(([, req]) => new URL(req.url).pathname)).toEqual([
      "/documents/" + documentId + "/socket",
      "/revoke",
    ]);
    failed(await finish(callback, cookies));
    expect(exchanges).toHaveLength(2);
  });

  it.each(["logout", "expiry", "503", "lost response"])(
    "withdraws only the newly issued SID when completion fails (%s)",
    async (failure) => {
      const { login, begin, finish, request, identities, env, session, exchanges } = app();
      const unrelated = await login();
      const { callback, flow } = await begin();
      const key = await sha256("flow:" + flow.split("=")[1]);
      const object = identities.get(key)!.object;
      const fetch = object.fetch.bind(object);
      const existing = new Set(identities.keys());
      let issued!: Principal | null;
      let logout: Response | undefined;
      vi.spyOn(object, "fetch").mockImplementation(async (req) => {
        if (new URL(req.url).pathname === "/complete") {
          const sid = [...identities.keys()].find((id) => !existing.has(id))!;
          issued = await readSession(env, sid);
          if (failure === "logout") logout = await request("/api/logout", flow, write, "POST");
          if (failure === "expiry") vi.advanceTimersByTime(600_000);
          if (failure === "503") return new Response(null, { status: 503 });
          if (failure === "lost response") {
            await fetch(req);
            throw new Error("Completion response unavailable");
          }
        }
        return fetch(req);
      });
      failed(await finish(callback, flow));
      if (failure === "logout") expect(logout?.status).toBe(200);
      expect(issued).toBeTruthy();
      expect(await readSession(env, issued!.sid)).toBeNull();
      expect((await session(unrelated.sid)).user).not.toBeNull();
      failed(await finish(callback, flow));
      expect(exchanges).toHaveLength(2);
    },
  );

  it("reports unconfirmed cancellation while still revoking the current SID", async () => {
    const { login, begin, request, session, identities } = app();
    const { sid } = await login();
    const { flow } = await begin(sid);
    const key = await sha256("flow:" + flow.split("=")[1]);
    vi.spyOn(identities.get(key)!.object, "fetch").mockResolvedValueOnce(Response.json(null));
    const cookies = sid + "; " + flow;
    const result = await request("/api/logout", cookies, write, "POST");
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ code: "partial_logout" });
    cookie(result, "sid", 0);
    cookie(result, "flow", 0);
    expect((await session(sid)).user).toBeNull();
    expect((await request("/api/logout", cookies, write, "POST")).status).toBe(200);
  });

  it("consumes the pending login atomically, even when callbacks race", async () => {
    const { begin, finish, exchanges, library } = app();
    const { callback, flow } = await begin();
    const results = await Promise.all([finish(callback, flow), finish(callback, flow)]);
    expect(results.map((r) => r.headers.get("Location")).toSorted()).toEqual([
      "/",
      "/?login=failed",
    ]);
    failed(await finish(callback, flow));
    expect(exchanges).toHaveLength(1);
    expect(library).toHaveBeenCalledTimes(1);
  });

  it("requires a unique flow cookie without consuming a different request's login", async () => {
    const { begin, finish, exchanges } = app();
    const { callback, flow } = await begin();
    failed(await finish(callback, ""));
    failed(await finish(callback, flow + "; " + flow));
    expect(exchanges).toHaveLength(0);
    expect((await finish(callback, flow)).headers.get("Location")).toBe("/");
  });

  it("consumes the login even if state validation fails", async () => {
    const { begin, finish, exchanges, library } = app();
    const { callback, flow } = await begin();
    const invalid = new URL(callback);
    invalid.searchParams.set("state", "mismatch");
    failed(await finish(invalid, flow));
    failed(await finish(callback, flow));
    expect(exchanges).toHaveLength(0);
    expect(library).not.toHaveBeenCalled();
  });

  it("rejects the flow exactly ten minutes later even before the cleanup alarm runs", async () => {
    const { begin, finish, identities, exchanges } = app();
    const { callback, flow } = await begin();
    const deadline = Date.now() + 600_000;
    const identity = identities.get(await sha256("flow:" + flow.split("=")[1]))!;
    expect(identity.storage.setAlarm).toHaveBeenCalledWith(deadline);
    vi.setSystemTime(deadline);
    failed(await finish(callback, flow));
    expect(exchanges).toHaveLength(0);
    await identity.object.alarm();
    expect(identity.storage.kv.get("value")).toBeUndefined();
  });

  it("keeps provider tokens out of cookies, session data, profile writes and identity storage", async () => {
    const { login, session, identities, library, tokens, exchanges } = app();
    const { sid, result, flow, callback } = await login();
    const digest = await sha256("sid:" + sid.split("=")[1]);
    const expiresAt = Date.now() + 28_800_000;
    const identity = identities.get(digest)!;
    expect(identity.storage.setAlarm).toHaveBeenCalledWith(expiresAt);
    const profile = await session(sid);
    expect(profile).toEqual({
      user: { id: expect.stringMatching(/^[a-f0-9]{64}$/), name: "Ada", plan: "free" },
      expiresAt,
      login: "oidc",
      drive: null,
    });
    expect(result.headers.get("Cache-Control")).toContain("no-store");
    expect(result.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(await result.text()).toBe("");
    const [account, req] = library.mock.calls[0]!;
    expect(account).toBe(profile.user!.id);
    expect(new URL(req.url).pathname).toBe("/profile");
    expect(await req.json()).toEqual({ id: account, name: "Ada" });
    const persisted = Array.from(identities.values(), (entry) => entry.storage.kv.get("value"));
    const verifier = new URLSearchParams(await exchanges[0]!.text()).get("code_verifier")!;
    const output = JSON.stringify([[...result.headers], profile, persisted, [...req.headers]]);
    for (const value of [
      secret,
      accessToken,
      refreshToken,
      tokens.idToken,
      verifier,
      callback.searchParams.get("code"),
      flow.split("=")[1],
    ]) {
      expect(output).not.toContain(value);
    }
    expect(JSON.stringify([profile, persisted])).not.toContain(sid.split("=")[1]);
    expect(JSON.stringify(profile)).not.toContain(digest);
    expect((await session(sid + "; " + sid)).user).toBeNull();
    vi.setSystemTime(expiresAt - 1);
    expect(await session(sid)).toEqual(profile);
    vi.setSystemTime(expiresAt);
    expect((await session(sid)).user).toBeNull();
  });

  it("ties the free account to issuer and subject regardless of verified email or display name", async () => {
    const first = app();
    const email = "ada@example.test";
    first.tokens.claims = { email, email_verified: true, plan: "paid" };
    const original = (await first.session((await first.login()).sid)).user!;
    expect(original.plan).toBe("free");
    first.tokens.claims = { email: "new@example.test", name: "Renamed" };
    const renamed = (await first.session((await first.login()).sid)).user!;
    expect(renamed).toEqual({ ...original, name: "Renamed" });
    first.tokens.claims = { email, email_verified: true, sub: "subject-2" };
    expect((await first.session((await first.login()).sid)).user!.id).not.toBe(original.id);
    const second = app("https://another-id.example");
    second.tokens.claims = { email, email_verified: true };
    expect((await second.session((await second.login()).sid)).user!.id).not.toBe(original.id);
  });

  it("consumes a failed exchange without surfacing provider data or writing a profile", async () => {
    const { begin, finish, tokens, exchanges, library } = app();
    tokens.wrongKey = true;
    const { callback, flow } = await begin();
    const result = await finish(callback, flow);
    failed(result);
    expect(await result.text()).toBe("");
    expect(JSON.stringify([...result.headers])).not.toContain(tokens.idToken);
    failed(await finish(callback, flow));
    expect(exchanges).toHaveLength(1);
    expect(library).not.toHaveBeenCalled();
  });
});

describe("origin and session boundaries", () => {
  it("rejects cross-site and unmarked writes with a valid session", async () => {
    const { login, request, library, session } = app();
    const { sid } = await login();
    library.mockClear();
    const rejected: Record<string, string>[] = [
      { Origin: foreign, "X-ThatsWrite": "1" },
      { "X-ThatsWrite": "1" },
      { Origin: origin },
      { ...write, "Sec-Fetch-Site": "cross-site" },
    ];
    for (const headers of rejected) {
      for (const path of ["/auth/login", "/api/documents", "/api/logout"]) {
        expect((await request(path, sid, headers, "POST")).status).toBe(403);
      }
    }
    expect(library).not.toHaveBeenCalled();
    expect((await session(sid)).user).not.toBeNull();
    expect((await request("/api/documents", sid, write, "POST")).status).toBe(200);
    expect(library).toHaveBeenCalledTimes(1);
  });

  it("does not forward or register rejected WebSocket upgrades", async () => {
    const { request, login, library } = app();
    const { sid } = await login();
    library.mockClear();
    const rejected: Record<string, string>[] = [
      { Upgrade: "websocket" },
      { ...upgrade, Origin: foreign },
      { ...upgrade, "Sec-Fetch-Site": "same-site" },
    ];
    for (const headers of rejected) {
      expect((await request(socket(), sid, headers)).status).toBe(403);
    }
    expect((await request(socket(), "", upgrade)).status).toBe(401);
    expect((await request("/api/logout", sid, write, "POST")).status).toBe(200);
    expect(library).not.toHaveBeenCalled();
  });

  it("forwards only server identity, revokes each watched library once and rejects the old cookie", async () => {
    const { login, request, session, library } = app();
    const { sid } = await login();
    const profile = await session(sid);
    const digest = await sha256("sid:" + sid.split("=")[1]);
    library.mockClear();
    for (const account of [owner, owner, profile.user!.id]) {
      const result = await request(socket(account), sid, {
        ...upgrade,
        "X-Actor": "client",
        "X-Owner": "client",
        Authorization: "Bearer client",
      });
      expect(result.status).toBe(200);
      const [id, req] = library.mock.lastCall!;
      expect(id).toBe(account);
      expect(req.headers.get("Upgrade")).toBe("websocket");
      expect(req.headers.get("X-Owner")).toBe(account);
      expect(req.headers.has("Cookie")).toBe(false);
      expect(req.headers.has("Authorization")).toBe(false);
      const actor = JSON.parse(decodeURIComponent(req.headers.get("X-Actor")!)) as Principal;
      expect(actor).toEqual({
        id: profile.user!.id,
        name: "Ada",
        sid: digest,
        expiresAt: profile.expiresAt,
      });
    }
    library.mockClear();
    const logout = await request("/api/logout", sid, write, "POST");
    expect(await logout.json()).toEqual({ ok: true });
    cookie(logout, "sid", 0);
    cookie(logout, "flow", 0);
    expect((await session(sid)).user).toBeNull();
    expect((await request(socket(), sid, upgrade)).status).toBe(401);
    expect((await request("/api/documents", sid, write, "POST")).status).toBe(401);
    await request("/api/logout", sid, write, "POST");
    expect(library.mock.calls.map(([id]) => id).toSorted()).toEqual(
      [owner, profile.user!.id].toSorted(),
    );
    for (const [, req] of library.mock.calls) {
      expect(new URL(req.url).pathname).toBe("/revoke");
      expect(await req.json()).toEqual({ sid: digest, expiresAt: profile.expiresAt });
    }
  });

  it.each(["503", "exception"])(
    "does not report complete logout when a watched library cannot revoke its sockets (%s)",
    async (failure) => {
      const { login, request, session, library } = app();
      const { sid } = await login();
      const other = "b".repeat(64);
      for (const account of [owner, other]) {
        expect((await request(socket(account), sid, upgrade)).ok).toBe(true);
      }
      library.mockClear();
      library.mockImplementation(async (account) => {
        if (account === other) return Response.json(true);
        if (failure === "exception") throw new Error("Library unavailable");
        return new Response(null, { status: 503 });
      });
      const logout = await request("/api/logout", sid, write, "POST");
      expect((await session(sid)).user).toBeNull();
      const attempts = library.mock.calls
        .filter(([, req]) => new URL(req.url).pathname === "/revoke")
        .map(([id]) => id);
      expect(attempts).toEqual(expect.arrayContaining([owner, other]));
      expect({ status: logout.status, body: await logout.json() }).not.toEqual({
        status: 200,
        body: { ok: true },
      });
    },
  );

  it("rotates the session on sign-in and revokes the previous connection", async () => {
    const { login, request, session, library } = app();
    const old = await login();
    await request(socket(), old.sid, upgrade);
    library.mockClear();
    const current = await login(old.sid);
    expect(current.sid).not.toBe(old.sid);
    expect((await session(old.sid)).user).toBeNull();
    expect((await session(current.sid)).user).not.toBeNull();
    expect(library.mock.calls.map(([, req]) => new URL(req.url).pathname)).toEqual([
      "/profile",
      "/revoke",
    ]);
  });

  it("invalidates an outstanding login at logout even if its flow cookie is replayed", async () => {
    const { login, begin, request, finish, exchanges } = app();
    const { sid } = await login();
    const { callback, flow } = await begin(sid);
    const logout = await request("/api/logout", sid + "; " + flow, write, "POST");
    cookie(logout, "flow", 0);
    failed(await finish(callback, flow));
    expect(exchanges).toHaveLength(1);
  });
});

const id = (n: number) => n.toString(16).padStart(64, "0");

it("distinguishes 40 active libraries from an expired login and reclaims idle watches", async () => {
  const { login, request, session, library } = app();
  const { sid } = await login();
  for (let i = 1; i <= 40; i++)
    expect((await request(socket(id(i)), sid, upgrade)).status).toBe(200);
  const atCapacity = await request(socket(id(41)), sid, upgrade);
  expect(atCapacity.status).toBe(429);
  expect(await atCapacity.json()).toMatchObject({ code: "library_limit" });
  expect((await session(sid)).user).not.toBeNull();
  vi.advanceTimersByTime(90_000);
  expect((await request(socket(id(1)), sid, upgrade)).status).toBe(200);
  vi.advanceTimersByTime(30_000);
  expect((await request(socket(id(41)), sid, upgrade)).status).toBe(200);
  library.mockClear();
  expect((await request("/api/logout", sid, write, "POST")).status).toBe(200);
  expect(library.mock.calls.map(([ownerId]) => ownerId).toSorted()).toEqual([id(1), id(41)]);
});

it("never acknowledges a concurrent logout until revocation reaches the library", async () => {
  const { login, request, library, session } = app();
  const { sid } = await login();
  await request(socket(), sid, upgrade);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  library
    .mockImplementationOnce(async () => {
      entered();
      await gate;
      return Response.json(true);
    })
    .mockImplementationOnce(async () => new Response(null, { status: 503 }));
  const logout = () => request("/api/logout", sid, write, "POST");
  const first = logout();
  await started;
  expect((await session(sid)).user).toBeNull();
  expect((await logout()).status).toBe(503);
  release();
  expect((await first).status).toBe(200);
});
