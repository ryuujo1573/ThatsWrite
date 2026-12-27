import * as oauth from "oauth4webapi";
import { check, cleanLabel, sha256, type Env } from "./common.js";

export interface PendingLogin {
  state: string;
  nonce: string;
  verifier: string;
  expiresAt: number;
}
export function configured(env: Env) {
  return !!(
    env.OIDC_CLIENT_SECRET &&
    env.OIDC_CLIENT_ID &&
    env.OIDC_ISSUER?.startsWith("https://")
  );
}
async function provider(env: Env) {
  check(configured(env), 503, "login_unavailable", "尚未配置登录服务");
  const issuer = new URL(env.OIDC_ISSUER!);
  const metadata = await oauth.processDiscoveryResponse(
    issuer,
    await oauth.discoveryRequest(issuer, { signal: AbortSignal.timeout(6000) }),
  );
  for (const endpoint of [
    metadata.authorization_endpoint,
    metadata.token_endpoint,
    metadata.jwks_uri,
  ]) {
    check(
      endpoint && new URL(endpoint).origin === issuer.origin,
      502,
      "issuer_error",
      "身份服务的地址与配置不符",
    );
  }
  const client: oauth.Client = {
    client_id: env.OIDC_CLIENT_ID!,
    id_token_signed_response_alg: "RS256",
  };
  return { metadata, client, redirectUri: env.ORIGIN + "/auth/callback" };
}
export async function authorize(env: Env) {
  const { metadata, client, redirectUri } = await provider(env);
  const pending: PendingLogin = {
    state: oauth.generateRandomState(),
    nonce: oauth.generateRandomNonce(),
    verifier: oauth.generateRandomCodeVerifier(),
    expiresAt: Date.now() + 600_000,
  };
  const url = new URL(metadata.authorization_endpoint!);
  url.search = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid profile",
    code_challenge: await oauth.calculatePKCECodeChallenge(pending.verifier),
    code_challenge_method: "S256",
    nonce: pending.nonce,
    state: pending.state,
  }).toString();
  return { url: url.href, pending };
}
export async function authenticate(env: Env, url: URL, pending: PendingLogin) {
  check(
    pending.expiresAt > Date.now() && url.origin + url.pathname === env.ORIGIN + "/auth/callback",
  );
  const { metadata, client, redirectUri } = await provider(env);
  const params = oauth.validateAuthResponse(metadata, client, url, pending.state);
  const tokenResponse = await oauth.authorizationCodeGrantRequest(
    metadata,
    client,
    oauth.ClientSecretBasic(env.OIDC_CLIENT_SECRET!),
    params,
    redirectUri,
    pending.verifier,
    { signal: AbortSignal.timeout(6000) },
  );
  const tokens = await oauth.processAuthorizationCodeResponse(metadata, client, tokenResponse, {
    expectedNonce: pending.nonce,
    requireIdToken: true,
  });
  await oauth.validateApplicationLevelSignature(metadata, tokenResponse, {
    signal: AbortSignal.timeout(6000),
  });
  const claims = oauth.getValidatedIdTokenClaims(tokens);
  check(claims && typeof claims.sub === "string" && claims.sub.length > 0);
  const id = await sha256(JSON.stringify([claims.iss, claims.sub]));
  let name = "作者 " + id.slice(0, 6);
  try {
    name = cleanLabel(claims.name || claims.preferred_username, 60);
  } catch {
    /* A profile is optional. */
  }
  return { id, name };
}
