// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { beginVault, hasPasskey, openVault } from "./crypto";
import { canTryPasskey } from "./passkey";

const ctx = { accountId: "owner", documentId: "private" };
const archive = { title: "private", markdown: "# Hello" };

class FakeCredential {
  type = "public-key";
  rawId = new Uint8Array([1, 2, 3]).buffer;
  response = { authenticatorData: new Uint8Array(37).buffer };
  constructor(
    readonly output: AuthenticationExtensionsClientOutputs,
    flags = 5,
  ) {
    new Uint8Array(this.response.authenticatorData)[32] = flags;
  }
  getClientExtensionResults() {
    return this.output;
  }
}

function assertion(flags = 5, length = 32, value = 8) {
  return new FakeCredential(
    { prf: { results: { first: new Uint8Array(length).fill(value).buffer } } },
    flags,
  );
}

function browser() {
  const create = vi
    .fn<(options: CredentialCreationOptions) => Promise<FakeCredential | null>>()
    .mockResolvedValue(new FakeCredential({ prf: { enabled: true } }));
  const get = vi
    .fn<(options: CredentialRequestOptions) => Promise<FakeCredential | null>>()
    .mockImplementation(async () => assertion());
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("PublicKeyCredential", FakeCredential);
  vi.stubGlobal("navigator", { credentials: { create, get } });
  return { create, get };
}

afterEach(() => vi.unstubAllGlobals());

describe("local passkey PRF", () => {
  it("checks the secure context and browser APIs without promising device support", async () => {
    expect(canTryPasskey()).toBe(false);
    const { create } = browser();
    expect(canTryPasskey()).toBe(true);
    vi.stubGlobal("isSecureContext", false);
    expect(canTryPasskey()).toBe(false);
    expect(() => beginVault()).toThrow("CRYPTO_UNAVAILABLE");
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("PublicKeyCredential", undefined);
    const setup = beginVault();
    await expect(setup.create(ctx, setup.recoveryCode, archive, true)).rejects.toMatchObject({
      code: "PASSKEY_UNAVAILABLE",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("requires backup before registration and respects devices without PRF", async () => {
    const { create, get } = browser();
    const setup = beginVault();
    await expect(setup.create(ctx, "", archive, true)).rejects.toMatchObject({
      code: "BACKUP_REQUIRED",
    });
    expect(create).not.toHaveBeenCalled();
    for (const result of [
      null,
      new FakeCredential({}),
      new FakeCredential({ prf: { enabled: false } }),
    ]) {
      create.mockResolvedValueOnce(result);
      await expect(setup.create(ctx, setup.recoveryCode, archive, true)).rejects.toMatchObject({
        code: "PASSKEY_UNAVAILABLE",
      });
    }
    expect(get).not.toHaveBeenCalled();
    const { recoveryCode } = setup;
    const { envelope } = await setup.create(ctx, recoveryCode, archive, false);
    expect(hasPasskey(envelope)).toBe(false);
    expect((await openVault(ctx, envelope, { recoveryCode })).archive).toEqual(archive);
  });

  it("asks for UV on create and get, scopes get to one credential and keeps the PRF local", async () => {
    const { create, get } = browser();
    const first = assertion();
    const secret = first.output.prf!.results!.first as ArrayBuffer;
    get.mockResolvedValueOnce(first);
    const setup = beginVault();
    const { recoveryCode } = setup;
    const { envelope } = await setup.create(ctx, recoveryCode, archive, true);
    const registration = create.mock.calls[0]![0].publicKey!;
    const request = get.mock.calls[0]![0].publicKey!;
    expect(registration.authenticatorSelection?.userVerification).toBe("required");
    expect(registration.extensions).toEqual({ prf: {} });
    expect(request.userVerification).toBe("required");
    expect(request.allowCredentials).toEqual([
      { type: "public-key", id: new Uint8Array(first.rawId) },
    ]);
    expect(request.challenge).not.toEqual(registration.challenge);
    expect(request.extensions?.prf?.eval?.first.byteLength).toBe(32);
    expect(new Uint8Array(secret)).toEqual(new Uint8Array(32));
    expect(envelope).not.toContain(recoveryCode);
    expect(envelope).not.toContain(
      btoa(String.fromCharCode(...new Uint8Array(32).fill(8))).slice(0, 42),
    );
    expect(hasPasskey(envelope)).toBe(true);
    const opened = await openVault(ctx, envelope, { passkey: true });
    expect(opened.archive).toEqual(archive);
    const again = get.mock.calls[1]![0].publicKey!;
    expect(again.challenge).not.toEqual(request.challenge);
    expect(again.extensions).toEqual(request.extensions);
    const edited = await opened.session.seal({ markdown: "updated" });
    vi.unstubAllGlobals();
    expect((await openVault(ctx, edited, { recoveryCode })).archive).toEqual({
      markdown: "updated",
    });
  });

  it("refuses ignored extensions, wrong credential, missing UP/UV, short data and invalid PRF output", async () => {
    const { get } = browser();
    const setup = beginVault();
    const wrong = assertion();
    wrong.rawId = new Uint8Array([1, 2, 4]).buffer;
    const short = assertion();
    short.response.authenticatorData = new Uint8Array(33).buffer;
    for (const result of [
      null,
      new FakeCredential({}),
      new FakeCredential({ prf: { enabled: true } }),
      wrong,
      short,
      assertion(1),
      assertion(4),
      assertion(5, 31),
      assertion(5, 33),
    ]) {
      get.mockResolvedValueOnce(result);
      await expect(setup.create(ctx, setup.recoveryCode, archive, true)).rejects.toMatchObject({
        code: "PASSKEY_UNAVAILABLE",
      });
    }
  });

  it("never falls back on cancellation, PRF refusal, wrong secret or wrong account", async () => {
    const { get } = browser();
    const setup = beginVault();
    const { recoveryCode } = setup;
    const { envelope } = await setup.create(ctx, recoveryCode, archive, true);
    get.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
    await expect(openVault(ctx, envelope, { passkey: true })).rejects.toMatchObject({
      code: "PASSKEY_UNAVAILABLE",
    });
    get.mockResolvedValueOnce(new FakeCredential({}));
    await expect(openVault(ctx, envelope, { passkey: true })).rejects.toMatchObject({
      code: "PASSKEY_UNAVAILABLE",
    });
    get.mockResolvedValueOnce(assertion(5, 32, 10));
    await expect(openVault(ctx, envelope, { passkey: true })).rejects.toMatchObject({
      code: "AUTH_FAILED",
    });
    await expect(
      openVault({ ...ctx, accountId: "someone" }, envelope, { passkey: true }),
    ).rejects.toMatchObject({ code: "AUTH_FAILED" });
    expect((await openVault(ctx, envelope, { recoveryCode })).archive).toEqual(archive);
  });

  it("authenticates even the unused slot and refuses a stripped passkey", async () => {
    browser();
    const setup = beginVault();
    const { recoveryCode } = setup;
    const { envelope } = await setup.create(ctx, recoveryCode, archive, true);
    const box = JSON.parse(envelope);
    const stripped = JSON.stringify({ ...box, passkey: null });
    await expect(openVault(ctx, stripped, { recoveryCode })).rejects.toMatchObject({
      code: "AUTH_FAILED",
    });
    const changed = JSON.stringify({ ...box, recovery: box.passkey.wrapped });
    await expect(openVault(ctx, changed, { passkey: true })).rejects.toMatchObject({
      code: "AUTH_FAILED",
    });
  });
});
