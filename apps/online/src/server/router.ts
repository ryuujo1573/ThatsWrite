import {
  accountId,
  check,
  errorResponse,
  found,
  json,
  object,
  sha256,
  uuid,
  type Env,
} from "./common.js";
import {
  callback,
  current,
  describe,
  logout,
  signIn,
  start,
  type SessionRead,
} from "./sessions.js";
import type { AccessActor } from "../shared/access.js";

type LocalAuth = (choice: unknown) => Promise<AccessActor>;

function policy(origin: string, drive: boolean) {
  const ws = origin.replace(/^http/, "ws");
  return [
    "default-src 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "worker-src 'self'",
    "font-src 'self'",
    "img-src 'self' data: blob:",
    "script-src 'self'" +
      (drive ? " https://accounts.google.com/gsi/client https://apis.google.com" : ""),
    "style-src 'self' 'unsafe-inline'" + (drive ? " https://accounts.google.com/gsi/style" : ""),
    "connect-src 'self' " +
      ws +
      (drive ? " https://accounts.google.com/gsi/ https://www.googleapis.com" : ""),
    drive
      ? "frame-src https://accounts.google.com/gsi/ https://docs.google.com https://drive.google.com"
      : "frame-src 'none'",
  ].join("; ");
}
export function withHeaders(res: Response, origin: string, path: string) {
  if (res.status === 101) return res;
  const drive = path === "/drive/" || path === "/drive/index.html";
  const headers = new Headers(res.headers);
  headers.set("Content-Security-Policy", policy(origin, drive));
  headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), publickey-credentials-get=(self), publickey-credentials-create=(self)",
  );
  headers.set("Cross-Origin-Opener-Policy", drive ? "same-origin-allow-popups" : "same-origin");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("Referrer-Policy", drive ? "strict-origin-when-cross-origin" : "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  if (origin.startsWith("https:")) headers.set("Strict-Transport-Security", "max-age=31536000");
  // Keep edge HTML rewriting (including automatic analytics) out of private pages.
  if (!path.startsWith("/assets/") || !res.ok)
    headers.set("Cache-Control", "private, no-store, no-transform");
  return new Response(res.body, { status: res.status, headers });
}
function sameOrigin(req: Request, env: Env) {
  const site = req.headers.get("Sec-Fetch-Site");
  check(!site || site === "same-origin" || site === "none", 403);
  const origin = req.headers.get("Origin");
  const ws = req.headers.get("upgrade")?.toLowerCase() === "websocket";
  check(origin === env.ORIGIN || (!origin && req.method === "GET" && !ws), 403);
  if (req.method === "POST") check(req.headers.get("X-ThatsWrite") === "1", 403);
}
function target(path: string) {
  if (path === "/api/library" || path === "/api/documents") {
    return { owner: "self", route: path.slice(4) };
  }
  const parts = path.split("/");
  const owner = parts[3] ?? "";
  found(
    parts[2] === "libraries" &&
      accountId.test(owner) &&
      parts[4] === "documents" &&
      uuid.test(parts[5] ?? ""),
  );
  return { owner, route: "/" + parts.slice(4).join("/") };
}
function forward(
  req: Request,
  env: Env,
  session: SessionRead,
  url: URL,
  library: ReturnType<typeof target>,
) {
  const { watchUntil, ...actor } = session;
  const owner = library.owner === "self" ? actor.id : library.owner;
  const route = library.route;
  const ws = req.headers.get("upgrade")?.toLowerCase() === "websocket";
  // All mutation paths (including the ACL transaction after an async lookup)
  // already check actor.expiresAt. No write may outlive the logout watch.
  if (req.method === "POST" || ws) {
    check(watchUntil && watchUntil > Date.now(), 503);
    if (!ws) actor.expiresAt = Math.min(actor.expiresAt, watchUntil);
  }
  const headers = new Headers({
    "X-Actor": encodeURIComponent(JSON.stringify(actor)),
    "X-Owner": owner,
  });
  if (ws) {
    check(req.method === "GET" && route.endsWith("/socket"));
    headers.set("X-Watch-Until", String(watchUntil));
    headers.set("Upgrade", "websocket");
  }
  for (const name of ["Content-Type", "Content-Length", "X-Name"]) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  // No incoming cookies, client-supplied identity or internal-only route names cross this boundary.
  const destination = "https://private" + route + url.search;
  return object(env.LIBRARY, owner).fetch(
    new Request(destination, {
      method: req.method,
      headers,
      body: req.body,
      ...(req.body ? { duplex: "half" } : {}),
    }),
  );
}
async function dispatch(req: Request, env: Env, url: URL, local?: LocalAuth) {
  const path = url.pathname;
  check(
    url.origin === env.ORIGIN && (url.protocol === "https:" || !!local),
    403,
    "host",
    "请从正确的地址访问文档库",
  );
  if (!path.startsWith("/auth/") && !path.startsWith("/api/")) {
    check(req.method === "GET" || req.method === "HEAD", 405);
    return env.ASSETS.fetch(req);
  }
  if (path === "/auth/callback" && req.method === "GET" && !local) return callback(req, env);
  check(req.method === "POST" || req.method === "GET", 405);
  sameOrigin(req, env);
  if (path === "/auth/login" && req.method === "POST" && !local) {
    // A generous shared-network ceiling for starting new flows. Never gate a
    // callback or a logout this way. No IP or limiter key is stored in a DO.
    if (env.SIGN_IN_LIMIT) {
      const key = await sha256("tw-login:" + (req.headers.get("cf-connecting-ip") ?? "unknown"));
      check(
        (await env.SIGN_IN_LIMIT.limit({ key })).success,
        429,
        "rate_limit",
        "登录请求较多，请稍等一分钟再试",
      );
    }
    return start(env);
  }
  if (path === "/auth/dev" && req.method === "POST" && local) {
    return signIn(req, env, await local((await json(req, 512)).identity), true);
  }
  const loggingOut = path === "/api/logout" && req.method === "POST";
  const sessionInfo = path === "/api/session" && req.method === "GET";
  const library = loggingOut || sessionInfo ? null : target(path);
  const writable =
    req.method === "POST" || req.headers.get("Upgrade")?.toLowerCase() === "websocket";
  const actor = await current(req, env, writable ? library?.owner : undefined);
  const expected =
    req.headers.get("X-Account") ??
    (req.headers.has("Upgrade") ? url.searchParams.get("account") : null);
  if (expected && actor)
    check(actor.id === expected, 409, "account_changed", "登录账号已切换，请重新打开文档库");
  if (loggingOut) return logout(req, env);
  if (sessionInfo)
    return Response.json(describe(env, actor, !!local), {
      headers:
        env.BUILD_SHA && /^[0-9a-f]{40}$/.test(env.BUILD_SHA)
          ? { "X-ThatsWrite-Revision": env.BUILD_SHA }
          : {},
    });
  check(actor, 401, "expired", "登录已过期，请重新登录");
  if (req.method === "POST" && env.MUTATION_LIMIT) {
    check(
      (await env.MUTATION_LIMIT.limit({ key: actor.id })).success,
      429,
      "rate_limit",
      "操作频繁，请稍等一分钟再试",
    );
  }
  return forward(req, env, actor, url, library!);
}
export async function serve(req: Request, env: Env, local?: LocalAuth) {
  const url = new URL(req.url);
  const res = await dispatch(req, env, url, local).catch(errorResponse);
  return withHeaders(res, env.ORIGIN, url.pathname);
}
