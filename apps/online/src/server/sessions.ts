import type { DurableObjectState } from "@cloudflare/workers-types";
import type { AccessActor } from "../shared/access.js";
import type { Session } from "../shared/model.js";
import {
  accountId,
  check,
  Fault,
  internal,
  randomToken,
  sha256,
  type Env,
  type Principal,
} from "./common.js";
import { authenticate, authorize, configured, type PendingLogin } from "./oidc.js";

type SessionRecord = {
  principal: Principal;
  expiresAt: number;
  // Earlier sessions have unbounded watches. Keep those until the session expires.
  watchers?: string[];
  leases?: Record<string, number>;
  revoking?: boolean;
};
type LoginRecord =
  | { pending: PendingLogin; expiresAt: number }
  | { claimed: true; expiresAt: number }
  | SessionRecord;
export type SessionRead = Principal & { watchUntil?: number };

const watchDuration = 120_000;
const renewBefore = 60_000;
const maxLibraries = 40;

function activeLeases(stored: SessionRecord, now: number) {
  const leases = stored.leases ?? {};
  for (const owner of stored.watchers ?? []) leases[owner] = stored.expiresAt;
  for (const [owner, deadline] of Object.entries(leases)) {
    if (deadline <= now) delete leases[owner];
  }
  return leases;
}

/** Only reachable via the identity binding. The object name is a digest of an opaque cookie. */
export class Identity {
  constructor(private ctx: DurableObjectState) {}
  async fetch(req: Request) {
    const { kv } = this.ctx.storage;
    const { pathname: path, searchParams } = new URL(req.url);
    if (path === "/issue") {
      const value = (await req.json()) as LoginRecord;
      if (kv.get("value")) return new Response(null, { status: 409 });
      kv.put("value", value);
      await this.ctx.storage.setAlarm(value.expiresAt);
      return Response.json(true);
    }
    const stored = kv.get<LoginRecord>("value");
    const now = Date.now();
    if (path === "/cancel") {
      if (stored && !("principal" in stored)) kv.delete("value");
      return Response.json(true);
    }
    if (!stored || stored.expiresAt <= now) return Response.json(null);
    if (path === "/claim" && "pending" in stored) {
      // Drop the verifier immediately. Only this callback can reach completion,
      // but logout can still cancel it until the final synchronous transition.
      kv.put("value", { claimed: true, expiresAt: stored.expiresAt });
      return Response.json(stored.pending);
    }
    if ("claimed" in stored && (path === "/active" || path === "/complete")) {
      if (path === "/complete") kv.delete("value");
      return Response.json(true);
    }
    if ("principal" in stored) {
      if (path === "/logout") {
        // Fail closed immediately, but keep the targets for concurrent logout or a retry.
        const watchers = Object.keys(activeLeases(stored, now));
        if (!watchers.length) kv.delete("value");
        else if (!stored.revoking) kv.put("value", { ...stored, revoking: true });
        return Response.json({ watchers, expiresAt: stored.expiresAt });
      }
      if (stored.revoking) {
        if (path === "/revoked") kv.delete("value");
        return Response.json(null);
      }
      if (path === "/read") {
        const watch = searchParams.get("watch");
        if (watch === null) return Response.json(stored.principal);
        const owner = watch === "self" ? stored.principal.id : watch;
        if (!accountId.test(owner)) return new Response(null, { status: 400 });
        const leases = activeLeases(stored, now);
        let watchUntil = leases[owner];
        if (!watchUntil && Object.keys(leases).length >= maxLibraries) {
          return new Response(null, { status: 429 });
        }
        // Register and authenticate in the same synchronous operation. Reuse a
        // single durable lease across tabs, HTTP writes and heartbeat reads.
        if (!watchUntil || (watchUntil < stored.expiresAt && watchUntil - now <= renewBefore)) {
          watchUntil = Math.min(stored.expiresAt, now + watchDuration);
          leases[owner] = watchUntil;
          kv.put("value", { principal: stored.principal, expiresAt: stored.expiresAt, leases });
        }
        return Response.json({ ...stored.principal, watchUntil });
      }
    }
    return Response.json(null);
  }
  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}
function cookieName(env: Env, kind: "flow" | "sid") {
  return (env.ORIGIN.startsWith("https://") ? "__Host-" : "") + "tw-" + kind;
}
function cookie(env: Env, kind: "flow" | "sid", value: string, ttl: number) {
  return (
    cookieName(env, kind) +
    "=" +
    value +
    "; Path=/; Max-Age=" +
    ttl +
    "; HttpOnly; SameSite=Lax" +
    (env.ORIGIN.startsWith("https://") ? "; Secure" : "")
  );
}
async function digest(req: Request, env: Env, kind: "flow" | "sid") {
  const prefix = cookieName(env, kind) + "=";
  const values =
    req.headers
      .get("Cookie")
      ?.split(";")
      .map((value) => value.trim())
      .filter((value) => value.startsWith(prefix)) ?? [];
  const value = values.length === 1 ? values[0]!.slice(prefix.length) : "";
  return /^[\w-]{43}$/.test(value) ? sha256(kind + ":" + value) : null;
}
export async function current(req: Request, env: Env, watch?: string): Promise<SessionRead | null> {
  const sid = await digest(req, env, "sid");
  if (!sid) return null;
  return readSession(env, sid, watch);
}

export async function readSession(
  env: Env,
  sid: string,
  watch?: string,
): Promise<SessionRead | null> {
  const res = await internal(env.IDENTITY, sid, watch ? "/read?watch=" + watch : "/read");
  check(
    res.status !== 429,
    429,
    "library_limit",
    "正在使用的文档库过多，请关闭暂不用的文档，稍后重试",
  );
  check(res.ok, 503);
  const principal = (await res.json()) as SessionRead | null;
  return principal?.sid === sid && principal.expiresAt > Date.now() ? principal : null;
}
export function describe(env: Env, actor: Principal | null, local: boolean): Session {
  return {
    user: actor ? { id: actor.id, name: actor.name, plan: "free" } : null,
    expiresAt: actor?.expiresAt ?? 0,
    login: local ? "local" : configured(env) ? "oidc" : "unavailable",
    drive:
      actor && env.DRIVE_CLIENT_ID && env.DRIVE_APP_ID && env.DRIVE_API_KEY
        ? { clientId: env.DRIVE_CLIENT_ID, appId: env.DRIVE_APP_ID, apiKey: env.DRIVE_API_KEY }
        : null,
  };
}
export async function start(env: Env) {
  const { url, pending } = await authorize(env).catch(() => {
    throw new Fault(503, "login_unavailable", "暂时无法连接身份服务，请稍后重试");
  });
  const token = randomToken();
  const issued = await internal(env.IDENTITY, await sha256("flow:" + token), "/issue", {
    pending,
    expiresAt: pending.expiresAt,
  });
  check(issued.ok, 503);
  return Response.json({ url }, { headers: { "Set-Cookie": cookie(env, "flow", token, 600) } });
}
async function flowAction(env: Env, flow: string, path: "/active" | "/complete" | "/cancel") {
  const response = await internal(env.IDENTITY, flow, path);
  return response.ok && (await response.json()) === true;
}
export async function signIn(req: Request, env: Env, actor: AccessActor, local: boolean) {
  const flow = local ? null : await digest(req, env, "flow");
  // Avoid touching the profile or previous session for a cancelled exchange.
  check(local || (flow && (await flowAction(env, flow, "/active"))));
  const token = randomToken();
  const sid = await sha256("sid:" + token);
  const expiresAt = Date.now() + 8 * 3_600_000;
  const principal: Principal = { ...actor, sid, expiresAt };
  const logged = await internal(env.LIBRARY, actor.id, "/profile", actor);
  check(logged.ok, 503);
  check(await revoke(req, env), 503);
  check(
    (await internal(env.IDENTITY, sid, "/issue", { principal, expiresAt, leases: {} })).ok,
    503,
  );
  if (flow) {
    try {
      check(await flowAction(env, flow, "/complete"));
    } catch (error) {
      // Never expose the cookie unless completion is positively acknowledged.
      await revokeSession(env, sid);
      throw error;
    }
  }
  const headers = new Headers({ "Set-Cookie": cookie(env, "sid", token, 8 * 3600) });
  headers.append("Set-Cookie", cookie(env, "flow", "", 0));
  if (local) return Response.json(describe(env, principal, true), { headers });
  headers.set("Location", "/");
  return new Response(null, { status: 303, headers });
}
export async function callback(req: Request, env: Env) {
  try {
    const key = await digest(req, env, "flow");
    check(key);
    const flow = await internal(env.IDENTITY, key, "/claim");
    const pending = (await flow.json()) as PendingLogin | null;
    check(flow.ok && pending);
    const identity = await authenticate(env, new URL(req.url), pending);
    return await signIn(req, env, identity, false);
  } catch {
    return new Response(null, {
      status: 303,
      headers: { Location: "/?login=failed", "Set-Cookie": cookie(env, "flow", "", 0) },
    });
  }
}
async function revoke(req: Request, env: Env) {
  const sid = await digest(req, env, "sid");
  if (!sid) return true;
  return revokeSession(env, sid);
}
async function revokeSession(env: Env, sid: string) {
  const res = await internal(env.IDENTITY, sid, "/logout");
  check(res.ok, 503);
  const old = (await res.json()) as { watchers: string[]; expiresAt: number } | null;
  // Do not acknowledge logout until every library with a live lease has fenced the SID.
  if (old?.watchers.length) {
    const results = await Promise.allSettled(
      old.watchers.map(async (id) =>
        internal(env.LIBRARY, id, "/revoke", { sid, expiresAt: old.expiresAt }),
      ),
    );
    if (!results.every((r) => r.status === "fulfilled" && r.value.ok)) return false;
    check((await internal(env.IDENTITY, sid, "/revoked")).ok, 503);
  }
  return true;
}
export async function logout(req: Request, env: Env) {
  const flow = await digest(req, env, "flow");
  const [cancelled, revoked] = await Promise.allSettled([
    flow ? flowAction(env, flow, "/cancel") : Promise.resolve(true),
    revoke(req, env),
  ]);
  const headers = new Headers({ "Set-Cookie": cookie(env, "sid", "", 0) });
  headers.append("Set-Cookie", cookie(env, "flow", "", 0));
  if (
    cancelled.status !== "fulfilled" ||
    revoked.status !== "fulfilled" ||
    !cancelled.value ||
    !revoked.value
  ) {
    return Response.json(
      {
        code: "partial_logout",
        message: "已清除本机登录信息，部分会话未能确认断开，请关闭其他窗口。",
      },
      { status: 503, headers },
    );
  }
  return Response.json({ ok: true }, { headers });
}
