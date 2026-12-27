// Exercise the exact Worker module to be uploaded, including its SQLite
// bindings. Only the external issuer is simulated. No outgoing network.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Miniflare, Response } from "miniflare";
import * as Y from "yjs";

const folder = new URL("../release/", import.meta.url);
const read = (path) => readFileSync(new URL(path, folder), "utf8");
const config = JSON.parse(read("wrangler.json"));
const origin = "https://writer.example";
const issuer = "https://identity.example";
const client = "preview";
const codes = new Map();
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");

async function loginFixture(req) {
  const endpoint = new URL(req.url);
  assert.equal(endpoint.origin, issuer);
  if (endpoint.pathname === "/.well-known/openid-configuration")
    return Response.json({
      issuer,
      authorization_endpoint: issuer + "/authorize",
      token_endpoint: issuer + "/token",
      jwks_uri: issuer + "/keys",
      id_token_signing_alg_values_supported: ["RS256"],
    });
  if (endpoint.pathname === "/keys")
    return Response.json({
      keys: [{ ...publicKey.export({ format: "jwk" }), kid: "preview", alg: "RS256", use: "sig" }],
    });
  assert.equal(endpoint.pathname, "/token");
  const form = new URLSearchParams(await req.text());
  const code = form.get("code");
  const grant = codes.get(code);
  assert(grant);
  codes.delete(code);
  assert.equal(form.get("redirect_uri"), origin + "/auth/callback");
  assert.equal(
    createHash("sha256").update(form.get("code_verifier")).digest("base64url"),
    grant.challenge,
  );
  const iat = Math.floor(Date.now() / 1000);
  const input =
    encode({ alg: "RS256", kid: "preview" }) +
    "." +
    encode({
      iss: issuer,
      aud: client,
      iat,
      exp: iat + 60,
      sub: grant.name,
      name: grant.name,
      nonce: grant.nonce,
    });
  const sig = sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
  return Response.json({
    token_type: "Bearer",
    access_token: randomUUID(),
    id_token: input + "." + sig,
  });
}

const bindings = {};
for (const [name, value] of Object.entries({
  ...config.vars,
  ORIGIN: origin,
  OIDC_ISSUER: issuer,
  OIDC_CLIENT_ID: client,
  OIDC_CLIENT_SECRET: randomUUID(),
})) {
  bindings[name] = { type: "text", value };
}
const classes = {};
for (const item of config.durable_objects.bindings) {
  assert(config.migrations.some((m) => m.new_sqlite_classes?.includes(item.class_name)));
  classes[item.class_name] = { type: "durable-object", storage: "sqlite" };
  bindings[item.name] = { type: "durable-object", worker: "", exportName: item.class_name };
}
for (const rule of config.ratelimits) {
  bindings[rule.name] = { type: "rate-limit", namespace: rule.namespace_id, simple: rule.simple };
}
const runtime = new Miniflare({
  cf: false,
  enableDevRegistry: false,
  logRequests: false,
  telemetry: { enabled: false },
  workers: [
    {
      config: {
        name: "",
        compatibilityDate: config.compatibility_date,
        manifest: {
          mainModule: "worker.mjs",
          modulesRoot: fileURLToPath(folder),
          modules: { "worker.mjs": { type: "esm", contents: read(config.main) } },
        },
        env: bindings,
        exports: classes,
      },
      dev: { outboundService: { type: "fetcher", handler: loginFixture } },
    },
  ],
});

function call(path, cookie = "", data, extra = {}) {
  return runtime.dispatchFetch(origin + path, {
    headers: {
      Origin: origin,
      "X-ThatsWrite": "1",
      ...(data === undefined ? {} : { "Content-Type": "application/json" }),
      cookie,
      ...extra,
    },
    redirect: "manual",
    ...(data === undefined ? {} : { method: "POST", body: JSON.stringify(data) }),
  });
}
async function response(path, cookie, data, status = 200) {
  const res = await call(path, cookie, data);
  assert.equal(res.status, status, path);
  return res.json();
}
function cookie(res, kind) {
  const name = "__Host-tw-" + kind + "=";
  const header = res.headers.getSetCookie().find((x) => x.startsWith(name));
  assert(header?.includes("HttpOnly") && header.includes("Secure"));
  return header.split(";")[0];
}
async function signIn(name) {
  const auth = await call("/auth/login", "", {});
  const params = new URL((await auth.json()).url).searchParams;
  assert.equal(params.get("code_challenge_method"), "S256");
  const code = randomUUID();
  codes.set(code, { name, challenge: params.get("code_challenge"), nonce: params.get("nonce") });
  const callback = await call(
    "/auth/callback?" + new URLSearchParams({ code, state: params.get("state") }),
    cookie(auth, "flow"),
  );
  assert.equal(callback.status, 303);
  assert.equal(callback.headers.get("Location"), "/");
  const sid = cookie(callback, "sid");
  const { user } = await response("/api/session", sid);
  assert.equal(user.plan, "free");
  assert.equal(user.name, name);
  return { sid, id: user.id };
}

async function connect(path, sid) {
  const res = await call(path, sid, undefined, { Upgrade: "websocket" });
  assert.equal(res.status, 101);
  const ws = res.webSocket;
  function waitFor(type) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Missing socket event " + type)), 8000);
      function handle(e) {
        const value = JSON.parse(e.data);
        if (value.type !== type) return;
        ws.removeEventListener("message", handle);
        clearTimeout(timer);
        resolve(value);
      }
      ws.addEventListener("message", handle);
    });
  }
  const hello = waitFor("hello");
  ws.accept();
  return { ws, waitFor, initial: await hello };
}

try {
  const state = await call("/api/session");
  assert.equal(state.headers.get("X-ThatsWrite-Revision"), config.vars.BUILD_SHA);
  assert.match(state.headers.get("Cache-Control"), /no-store/);
  assert.match(state.headers.get("Cache-Control"), /no-transform/);
  const session = await state.json();
  assert.equal(session.login, "oidc");
  assert.equal(session.user, null);
  assert.equal((await call("/auth/dev", "", { identity: "lin" })).status, 404);
  const first = await signIn("甲");
  const second = await signIn("乙");
  assert.notEqual(first.id, second.id);
  const record = await response(
    "/api/documents",
    first.sid,
    { title: "协作", markdown: "初稿" },
    201,
  );
  const path = "/api/libraries/" + first.id + "/documents/" + record.id;
  await response(path, second.sid, undefined, 403);
  const grant = { type: "grant", userId: second.id, role: "editor" };
  await response(path + "/access", first.sid, grant);
  const data = await response(path, second.sid);
  const socketPath = path + "/socket?epoch=" + data.epoch;
  const a = await connect(socketPath, first.sid),
    b = await connect(socketPath, second.sid);
  const doc = new Y.Doc();
  const text = doc.getText("markdown");
  Y.applyUpdate(doc, Buffer.from(b.initial.snapshot, "base64"));
  assert.equal(text.toString(), "初稿");
  const vector = Y.encodeStateVector(doc);
  text.insert(text.length, " · 修订");
  const update = Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64");
  const write = b.waitFor("ack"),
    received = a.waitFor("update");
  b.ws.send(JSON.stringify({ type: "update", seq: 1, update }));
  assert.equal((await write).seq, 1);
  assert.equal((await received).update, update);
  assert.equal(await (await call(path + "/export", first.sid)).text(), text.toString());
  await response(path + "/access", first.sid, { type: "remove", userId: second.id });
  await response(path, second.sid, undefined, 403);
  if (b.ws.readyState < 2) b.ws.close();
  a.ws.close();
  await response("/api/logout", first.sid, {});
  await response(path, first.sid, undefined, 401);
  doc.destroy();
  console.log("Verified the release module with OIDC, SQLite, ACLs, two Yjs sockets and logout.");
} finally {
  await runtime.dispose();
}
