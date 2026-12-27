import type { DurableObjectState } from "@cloudflare/workers-types";
import { vi } from "vitest";
import type { Env } from "./common.js";
import { Identity } from "./sessions.js";

export const origin = "https://editor.example";
export const issuer = "https://id.example";
export const clientId = "editor";
export const secret = "test-client-secret";
export const accessToken = "test-access-token";
export const refreshToken = "test-refresh-token";

function memoryIdentity() {
  const values = new Map<string, unknown>();
  const storage = {
    kv: {
      get: (key: string) => structuredClone(values.get(key)),
      put: (key: string, value: unknown) => values.set(key, structuredClone(value)),
      delete: (key: string) => values.delete(key),
    },
    setAlarm: vi.fn(async (_time: number) => {}),
    deleteAll: async () => values.clear(),
  };
  const object = new Identity({ storage } as unknown as DurableObjectState);
  return { object, storage };
}

const algorithm = "RSASSA-PKCS1-v1_5";
function keyPair() {
  return crypto.subtle.generateKey(
    {
      name: algorithm,
      hash: "SHA-256",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
    },
    false,
    ["sign", "verify"],
  );
}

// Only immutable signing keys are shared between cases. No provider or DO state is shared.
const signing = keyPair();
const other = keyPair();

function encode(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

async function sign(payload: unknown) {
  const input = encode({ alg: "RS256", kid: "test-key" }) + "." + encode(payload);
  const signature = await crypto.subtle.sign(
    algorithm,
    (await signing).privateKey,
    new TextEncoder().encode(input),
  );
  return input + "." + Buffer.from(signature).toString("base64url");
}

export function authFixture(provider = issuer) {
  const identities = new Map<string, ReturnType<typeof memoryIdentity>>();
  const library = vi.fn(async (_owner: string, _request: Request) => Response.json(true));
  const env: Env = {
    ORIGIN: origin,
    OIDC_ISSUER: provider,
    OIDC_CLIENT_ID: clientId,
    OIDC_CLIENT_SECRET: secret,
    IDENTITY: {
      idFromName: (name) => name,
      get(id) {
        const key = String(id);
        if (!identities.has(key)) identities.set(key, memoryIdentity());
        return identities.get(key)!.object;
      },
    },
    LIBRARY: {
      idFromName: (name) => name,
      get: (id) => ({ fetch: (req) => library(String(id), req) }),
    },
    ASSETS: {
      fetch: async () => {
        throw new Error("Unexpected asset request");
      },
    },
  };

  const metadata = {
    issuer: provider,
    authorization_endpoint: provider + "/authorize",
    token_endpoint: provider + "/token",
    jwks_uri: provider + "/keys",
    authorization_response_iss_parameter_supported: true,
    id_token_signing_alg_values_supported: ["RS256"],
  };
  const grants = new Map<string, URLSearchParams>();
  const tokens = {
    claims: {} as Record<string, unknown>,
    omitIdToken: false,
    wrongKey: false,
    kid: "test-key",
    idToken: "",
  };
  const exchanges: Request[] = [];
  const onExchange = vi.fn(async () => {});
  const requests: string[] = [];

  // Emulate the issuer's authorization redirect. Bind each code to the original request.
  function redirect(url: string) {
    const params = new URL(url).searchParams;
    const code = crypto.randomUUID();
    grants.set(code, params);
    const callback = new URL(params.get("redirect_uri")!);
    callback.search = new URLSearchParams({
      code,
      state: params.get("state")!,
      iss: provider,
    }).toString();
    return callback;
  }

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    requests.push(req.url);
    if (req.url === provider + "/.well-known/openid-configuration" && req.method === "GET") {
      return Response.json(metadata);
    }
    if (req.url === provider + "/keys" && req.method === "GET") {
      const key = (await (tokens.wrongKey ? other : signing)).publicKey;
      const jwk = await crypto.subtle.exportKey("jwk", key);
      return Response.json({ keys: [{ ...jwk, kid: tokens.kid, use: "sig" }] });
    }
    if (req.url !== provider + "/token" || req.method !== "POST")
      throw new Error("Unexpected fetch " + req.url);
    exchanges.push(req.clone());
    await onExchange();
    const body = new URLSearchParams(await req.text());
    const code = body.get("code")!;
    const grant = grants.get(code);
    grants.delete(code);
    const verifier = body.get("code_verifier") ?? "";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    if (
      !grant ||
      !verifier ||
      Buffer.from(digest).toString("base64url") !== grant.get("code_challenge") ||
      body.get("redirect_uri") !== grant.get("redirect_uri")
    ) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    const now = Math.floor(Date.now() / 1000);
    tokens.idToken = await sign({
      iss: provider,
      aud: clientId,
      sub: "subject-1",
      name: "Ada",
      iat: now,
      exp: now + 300,
      nonce: grant.get("nonce"),
      ...tokens.claims,
    });
    return Response.json({
      token_type: "Bearer",
      access_token: accessToken,
      refresh_token: refreshToken,
      id_token: tokens.omitIdToken ? undefined : tokens.idToken,
    });
  });
  return { env, identities, library, metadata, redirect, tokens, exchanges, onExchange, requests };
}
