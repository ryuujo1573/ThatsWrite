// @vitest-environment node
import { describe, expect, it } from "vitest";
import { beginVault, hasPasskey, openVault } from "./crypto";

const ctx = { accountId: "owner", documentId: "personal" };
const archive = {
  title: "保密计划",
  markdown: "# Private journal\n\n![image](asset:id)",
  assets: [{ id: "id", data: "a".repeat(150_000), size: 112500 }],
};

async function create() {
  const setup = beginVault();
  const { recoveryCode } = setup;
  return { recoveryCode, ...(await setup.create(ctx, recoveryCode, archive)) };
}

function flip(value: string) {
  return (value.startsWith("A") ? "B" : "A") + value.slice(1);
}

describe("personal archive", () => {
  it("requires the exact generated backup, then consumes setup exactly once", async () => {
    const setup = beginVault();
    const { recoveryCode } = setup;
    expect(recoveryCode).toMatch(/^[a-zA-Z0-9_-]{43}$/);
    expect(JSON.stringify(setup)).toBe("{}");
    expect({ ...setup }).not.toHaveProperty("recoveryCode");
    expect(beginVault().recoveryCode).not.toBe(recoveryCode);
    for (const code of ["", "passphrase", flip(recoveryCode)]) {
      await expect(setup.create(ctx, code, archive)).rejects.toMatchObject({
        code: "BACKUP_REQUIRED",
      });
    }
    const pending = setup.create(ctx, recoveryCode, archive);
    await expect(setup.create(ctx, recoveryCode, archive)).rejects.toMatchObject({
      code: "LOCKED",
    });
    await pending;
    expect(setup.recoveryCode).toBe("");
    await expect(setup.create(ctx, recoveryCode, archive)).rejects.toMatchObject({
      code: "LOCKED",
    });
  });

  it("restores JSON including large assets without passkeys or network", async () => {
    const { envelope, recoveryCode } = await create();
    expect(hasPasskey(envelope)).toBe(false);
    for (const value of [
      recoveryCode,
      archive.title,
      archive.markdown,
      "a".repeat(100),
      "personal",
    ]) {
      expect(envelope).not.toContain(value);
    }
    const migrated = JSON.parse(JSON.stringify({ ctx, envelope }));
    const restored = await openVault(migrated.ctx, migrated.envelope, { recoveryCode });
    expect(restored.archive).toEqual(archive);
    await expect(openVault(ctx, envelope, { passkey: true })).rejects.toMatchObject({
      code: "PASSKEY_UNAVAILABLE",
    });
  });

  it("keeps the same wrapped DEK and generates a fresh 96-bit IV for every save", async () => {
    const { envelope, recoveryCode } = await create();
    const { session } = await openVault(ctx, envelope, { recoveryCode });
    const next = await Promise.all([session.seal(archive), session.seal(archive)]);
    const boxes = [envelope, ...next].map((item) => JSON.parse(item));
    expect(new Set(boxes.map(({ payload }) => payload.iv)).size).toBe(3);
    expect(new Set(boxes.map(({ payload }) => payload.ciphertext)).size).toBe(3);
    for (const box of boxes) {
      expect(box.payload.iv).toHaveLength(16);
      expect(box.recovery).toEqual(boxes[0].recovery);
    }
    const edited = await session.seal({ markdown: "edited" });
    expect((await openVault(ctx, edited, { recoveryCode })).archive).toEqual({
      markdown: "edited",
    });
    const saving = session.seal(archive);
    session.lock();
    await expect(saving).rejects.toMatchObject({ code: "LOCKED" });
    await expect(session.seal(archive)).rejects.toMatchObject({ code: "LOCKED" });
  });

  it("binds the session to a snapshot of the original document and account", async () => {
    const mutable = { ...ctx };
    const setup = beginVault();
    const { recoveryCode } = setup;
    const { session } = await setup.create(mutable, recoveryCode, archive);
    mutable.documentId = "changed";
    const envelope = await session.seal({ edit: true });
    await expect(openVault(ctx, envelope, { recoveryCode })).resolves.toMatchObject({
      archive: { edit: true },
    });
    for (const other of [mutable, { ...ctx, accountId: "another" }]) {
      await expect(openVault(other, envelope, { recoveryCode })).rejects.toMatchObject({
        code: "AUTH_FAILED",
      });
    }
    await expect(
      openVault({ ...ctx, accountId: "" }, envelope, { recoveryCode }),
    ).rejects.toMatchObject({ code: "INVALID_CONTEXT" });
  });

  it("rejects wrong codes, malformed codes and ambiguous unlock attempts", async () => {
    const { envelope, recoveryCode } = await create();
    for (const code of ["", "password", recoveryCode + "=", beginVault().recoveryCode]) {
      await expect(openVault(ctx, envelope, { recoveryCode: code })).rejects.toMatchObject({
        code: "AUTH_FAILED",
      });
    }
    await expect(openVault(ctx, envelope, { recoveryCode, passkey: true })).rejects.toMatchObject({
      code: "AUTH_FAILED",
    });
  });

  it("authenticates salt, wrapping, content, and purpose even across independent setups", async () => {
    const { envelope, recoveryCode } = await create();
    const box = JSON.parse(envelope);
    const other = JSON.parse((await create()).envelope);
    for (const tampered of [
      { ...box, salt: flip(box.salt) },
      { ...box, recovery: { ...box.recovery, ciphertext: flip(box.recovery.ciphertext) } },
      { ...box, recovery: { ...box.recovery, iv: flip(box.recovery.iv) } },
      { ...box, payload: { ...box.payload, ciphertext: flip(box.payload.ciphertext) } },
      { ...box, payload: { ...box.payload, iv: flip(box.payload.iv) } },
      { ...box, payload: box.recovery },
      { ...box, payload: other.payload },
    ]) {
      await expect(
        openVault(ctx, JSON.stringify(tampered), { recoveryCode }),
      ).rejects.toMatchObject({ code: "AUTH_FAILED" });
    }
  });

  it("refuses unknown versions and noncanonical or truncated envelopes", async () => {
    const { envelope, recoveryCode } = await create();
    const box = JSON.parse(envelope);
    for (const version of [0, 2, "1"]) {
      await expect(
        openVault(ctx, JSON.stringify({ ...box, version }), { recoveryCode }),
      ).rejects.toMatchObject({ code: "UNSUPPORTED_VERSION" });
    }
    for (const bad of [
      "null",
      "{",
      envelope.slice(0, -2),
      JSON.stringify({ ...box, extra: true }),
      JSON.stringify({ ...box, salt: box.salt + "=" }),
      JSON.stringify({ ...box, recovery: { ...box.recovery, iv: "AA" } }),
      JSON.stringify({ ...box, payload: { ...box.payload, ciphertext: "AQ" } }),
      envelope.replace('{"version":1', '{"version":1,"version":1'),
    ]) {
      await expect(openVault(ctx, bad, { recoveryCode })).rejects.toMatchObject({
        code: "INVALID_ENVELOPE",
      });
    }
  });

  it("refuses lossy JSON before saving", async () => {
    const { session } = await create();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const sparse: number[] = [];
    sparse.length = 1;
    for (const bad of [
      undefined,
      NaN,
      Infinity,
      1n,
      new Date(),
      new Uint8Array(1),
      sparse,
      circular,
    ]) {
      await expect(session.seal({ bad })).rejects.toMatchObject({ code: "INVALID_ARCHIVE" });
    }
  });
});
