// @vitest-environment node
import * as oauth from "oauth4webapi";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authFixture, clientId, issuer, origin, secret } from "./auth-fixtures.js";
import { authenticate, authorize } from "./oidc.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function flow() {
  const fixture = authFixture();
  const { url, pending } = await authorize(fixture.env);
  return { ...fixture, url: new URL(url), pending, callback: fixture.redirect(url) };
}

describe("OIDC code flow", () => {
  it("exchanges the code using S256, Basic client authentication and the registered redirect URI", async () => {
    const { env, url, pending, callback, exchanges, requests } = await flow();
    const redirectUri = origin + "/auth/callback";
    expect(url.origin + url.pathname).toBe(issuer + "/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      scope: "openid profile",
      client_id: clientId,
      redirect_uri: redirectUri,
      state: pending.state,
      nonce: pending.nonce,
      code_challenge_method: "S256",
      code_challenge: expect.stringMatching(/^[\w-]{43}$/),
    });
    expect(url.href).not.toContain(pending.verifier);
    expect(url.href).not.toContain(secret);
    expect(pending.verifier).toMatch(/^[\w.~-]{43,128}$/);
    const next = (await authorize(env)).pending;
    for (const field of ["nonce", "state", "verifier"] as const) {
      expect(pending[field]).toBeTruthy();
      expect(pending[field]).not.toBe(next[field]);
    }

    await expect(authenticate(env, callback, pending)).resolves.toEqual({
      id: expect.stringMatching(/^[a-f0-9]{64}$/),
      name: "Ada",
    });
    expect(exchanges).toHaveLength(1);
    const exchange = exchanges[0]!;
    const authorization = exchange.headers.get("Authorization")!;
    expect(authorization).toMatch(/^Basic /);
    expect(decodeURIComponent(atob(authorization.slice(6)))).toBe(clientId + ":" + secret);
    expect(exchange.headers.get("Content-Type")).toContain("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(await exchange.text()))).toEqual({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code"),
      code_verifier: pending.verifier,
      redirect_uri: redirectUri,
    });
    expect(requests.at(-1)).toBe(issuer + "/keys");
  });

  it("propagates invalid_grant if the verifier differs from the authorization challenge", async () => {
    const { env, pending, callback, exchanges } = await flow();
    await expect(
      authenticate(env, callback, { ...pending, verifier: oauth.generateRandomCodeVerifier() }),
    ).rejects.toMatchObject({ code: oauth.RESPONSE_BODY_ERROR, error: "invalid_grant" });
    expect(exchanges).toHaveLength(1);
  });

  it.each(["authorization_endpoint", "token_endpoint", "jwks_uri"] as const)(
    "rejects a foreign discovery %s",
    async (field) => {
      const { env, metadata, requests } = authFixture();
      metadata[field] = "https://other.example/endpoint";
      await expect(authorize(env)).rejects.toMatchObject({ status: 502, code: "issuer_error" });
      expect(requests).toEqual([issuer + "/.well-known/openid-configuration"]);
    },
  );

  it("requires discovery issuer equality", async () => {
    const { env, metadata } = authFixture();
    metadata.issuer = issuer + "/other";
    await expect(authorize(env)).rejects.toMatchObject({ code: oauth.JSON_ATTRIBUTE_COMPARISON });
  });

  it("accepts a callback without iss when the issuer does not advertise that parameter", async () => {
    const { env, metadata, redirect } = authFixture();
    metadata.authorization_response_iss_parameter_supported = false;
    const { url, pending } = await authorize(env);
    const callback = redirect(url);
    callback.searchParams.delete("iss");
    await expect(authenticate(env, callback, pending)).resolves.toMatchObject({ name: "Ada" });
  });

  it.each(["state", "iss"])(
    "requires a matching callback %s before contacting the token endpoint",
    async (field) => {
      const { env, pending, callback, exchanges } = await flow();
      for (const value of [null, "wrong"]) {
        if (value === null) callback.searchParams.delete(field);
        else callback.searchParams.set(field, value);
        await expect(authenticate(env, callback, pending)).rejects.toMatchObject({
          code: oauth.INVALID_RESPONSE,
        });
      }
      expect(exchanges).toHaveLength(0);
    },
  );

  it.each([
    ["nonce", { nonce: "other" }, oauth.JWT_CLAIM_COMPARISON],
    ["missing nonce", { nonce: undefined }, oauth.INVALID_RESPONSE],
    ["iss", { iss: issuer + "/other" }, oauth.JWT_CLAIM_COMPARISON],
    ["aud", { aud: "another-client" }, oauth.JWT_CLAIM_COMPARISON],
    [
      "azp",
      { aud: [clientId, "another-client"], azp: "another-client" },
      oauth.JWT_CLAIM_COMPARISON,
    ],
    ["expired", { exp: 1 }, oauth.JWT_TIMESTAMP_CHECK],
    ["missing sub", { sub: undefined }, oauth.INVALID_RESPONSE],
  ] as const)("rejects a signed ID token with invalid %s", async (_, claims, code) => {
    const { env, pending, callback, tokens, exchanges } = await flow();
    tokens.claims = claims;
    await expect(authenticate(env, callback, pending)).rejects.toMatchObject({ code });
    expect(exchanges).toHaveLength(1);
  });

  it("requires an ID token even when the token endpoint returned a bearer token", async () => {
    const { env, pending, callback, tokens } = await flow();
    tokens.omitIdToken = true;
    await expect(authenticate(env, callback, pending)).rejects.toMatchObject({
      code: oauth.INVALID_RESPONSE,
    });
  });

  it.each([
    ["unknown kid", { kid: "different-key" }, oauth.KEY_SELECTION],
    ["different public key with matching kid", { wrongKey: true }, oauth.INVALID_RESPONSE],
  ] as const)("checks the issuer JWKS with %s", async (_, settings, code) => {
    const { env, pending, callback, tokens, requests } = await flow();
    Object.assign(tokens, settings);
    await expect(authenticate(env, callback, pending)).rejects.toMatchObject({ code });
    expect(requests.at(-1)).toBe(issuer + "/keys");
  });
});
