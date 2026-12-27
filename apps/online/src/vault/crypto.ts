import { enrollPasskey, readPasskey } from "./passkey";

export interface VaultContext {
  accountId: string;
  documentId: string;
}

type Archive = Record<string, unknown>;
type Bytes = Uint8Array<ArrayBuffer>;
type Unlock = { recoveryCode: string } | { passkey: true };
type Box = { iv: string; ciphertext: string };
type Header = {
  version: 1;
  salt: string;
  recovery: Box;
  passkey: { id: string; wrapped: Box } | null;
};

export interface VaultSession {
  seal(archive: Archive): Promise<string>;
  envelopeBytes(plaintextBytes: number): number;
  lock(): void;
}

type ErrorCode =
  | "CRYPTO_UNAVAILABLE"
  | "INVALID_CONTEXT"
  | "INVALID_ARCHIVE"
  | "INVALID_ENVELOPE"
  | "UNSUPPORTED_VERSION"
  | "BACKUP_REQUIRED"
  | "PASSKEY_UNAVAILABLE"
  | "AUTH_FAILED"
  | "LOCKED";

export class VaultError extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
    this.name = "VaultError";
  }
}

const encoder = new TextEncoder();
const aes = { name: "AES-GCM", length: 256 };
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));

function requireCrypto() {
  if (globalThis.isSecureContext === false || !globalThis.crypto?.subtle) {
    throw new VaultError("CRYPTO_UNAVAILABLE");
  }
}

function encode(bytes: Bytes): string {
  let binary = "";
  // Images in an archive can exceed the engine's function argument limit.
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decode(value: unknown, length?: number): Bytes {
  if (typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value)) {
    try {
      const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      if ((length === undefined || bytes.length === length) && encode(bytes) === value)
        return bytes;
    } catch {
      // Normalize malformed base64url to the same public error.
    }
  }
  throw new VaultError("INVALID_ENVELOPE");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function serialize(archive: Archive): Bytes {
  // Reject lossy JSON conversions (e.g. File -> {}, sparse array -> null, NaN -> null).
  try {
    if (!isObject(archive)) throw new VaultError("INVALID_ARCHIVE");
    const json = JSON.stringify(
      archive,
      function (this: Record<string, unknown>, key, value: unknown) {
        if (
          value !== this[key] ||
          (value !== null &&
            typeof value === "object" &&
            !Array.isArray(value) &&
            Object.getPrototypeOf(value) !== Object.prototype &&
            Object.getPrototypeOf(value) !== null) ||
          (typeof value === "number" && !Number.isFinite(value)) ||
          ["bigint", "function", "symbol", "undefined"].includes(typeof value)
        ) {
          throw new VaultError("INVALID_ARCHIVE");
        }
        return value;
      },
    );
    return encoder.encode(json);
  } catch {
    throw new VaultError("INVALID_ARCHIVE");
  }
}

function parseBox(value: unknown, wrapped: boolean): Box {
  if (!isObject(value) || typeof value.iv !== "string" || typeof value.ciphertext !== "string") {
    throw new VaultError("INVALID_ENVELOPE");
  }
  decode(value.iv, 12);
  // Leave the potentially large payload encoded until the key has been unlocked.
  if (wrapped) decode(value.ciphertext, 48);
  else if (value.ciphertext.length < 22) throw new VaultError("INVALID_ENVELOPE");
  return { iv: value.iv, ciphertext: value.ciphertext };
}

function parse(envelope: string) {
  let value: unknown;
  try {
    value = JSON.parse(envelope);
  } catch {
    throw new VaultError("INVALID_ENVELOPE");
  }
  if (!isObject(value)) throw new VaultError("INVALID_ENVELOPE");
  if (value.version !== 1) throw new VaultError("UNSUPPORTED_VERSION");
  if (typeof value.salt !== "string") throw new VaultError("INVALID_ENVELOPE");
  decode(value.salt, 32);
  const recovery = parseBox(value.recovery, true);
  let passkey: Header["passkey"] = null;
  if (value.passkey !== null) {
    const slot = value.passkey;
    if (!isObject(slot) || typeof slot.id !== "string" || decode(slot.id).length > 1023) {
      throw new VaultError("INVALID_ENVELOPE");
    }
    passkey = { id: slot.id, wrapped: parseBox(slot.wrapped, true) };
  }
  const header: Header = { version: 1, salt: value.salt, recovery, passkey };
  const payload = parseBox(value.payload, false);
  // Treat the wire format as an opaque string. Reject duplicate and unrecognized fields.
  if (JSON.stringify({ ...header, payload }) !== envelope) throw new VaultError("INVALID_ENVELOPE");
  return { header, payload };
}

/** Unauthenticated UI hint. No unlock path is chosen automatically. */
export function hasPasskey(envelope: string): boolean {
  return parse(envelope).header.passkey !== null;
}

function context({ accountId, documentId }: VaultContext) {
  if (
    typeof accountId !== "string" ||
    !accountId.trim() ||
    typeof documentId !== "string" ||
    !documentId.trim()
  )
    throw new VaultError("INVALID_CONTEXT");
  return ["ThatsWrite/vault", 1, accountId, documentId] as const;
}

type Binding = ReturnType<typeof context>;

function aad(
  binding: Binding,
  purpose: "recovery" | "passkey" | "payload",
  metadata: Header | string,
) {
  return encoder.encode(JSON.stringify([...binding, purpose, metadata]));
}

async function encrypt(key: CryptoKey, additionalData: Bytes, data: Bytes): Promise<Box> {
  const iv = random(12);
  const encrypted = await crypto.subtle.encrypt(
    { name: aes.name, iv, additionalData, tagLength: 128 },
    key,
    data,
  );
  return { iv: encode(iv), ciphertext: encode(new Uint8Array(encrypted)) };
}

async function decrypt(key: CryptoKey, additionalData: Bytes, box: Box): Promise<Bytes> {
  const ciphertext = decode(box.ciphertext);
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: aes.name, iv: decode(box.iv, 12), additionalData, tagLength: 128 },
        key,
        ciphertext,
      ),
    );
  } catch {
    throw new VaultError("AUTH_FAILED");
  }
}

async function recoveryKey(code: string) {
  try {
    const bytes = decode(code, 32);
    try {
      return await crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveKey"]);
    } finally {
      bytes.fill(0);
    }
  } catch {
    throw new VaultError("AUTH_FAILED");
  }
}

async function wrappingKey(key: CryptoKey, salt: Bytes, info: Bytes) {
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info }, key, aes, false, [
    "encrypt",
    "decrypt",
  ]);
}

async function importDek(raw: Bytes) {
  try {
    return await crypto.subtle.importKey("raw", raw, aes, false, ["encrypt", "decrypt"]);
  } finally {
    raw.fill(0);
  }
}

async function seal(key: CryptoKey, binding: Binding, header: Header, plaintext: Bytes) {
  try {
    const payload = await encrypt(key, aad(binding, "payload", header), plaintext);
    return JSON.stringify({ ...header, payload });
  } finally {
    plaintext.fill(0);
  }
}

function sessionFor(binding: Binding, header: Header, key: CryptoKey | null): VaultSession {
  // v1 uses ASCII JSON, a 12-byte IV, a 16-byte tag and unpadded base64url.
  const overhead = JSON.stringify({
    ...header,
    payload: { iv: "A".repeat(16), ciphertext: "" },
  }).length;
  return {
    envelopeBytes(plaintextBytes) {
      return overhead + Math.ceil(((plaintextBytes + 16) * 4) / 3);
    },
    async seal(archive) {
      if (!key) throw new VaultError("LOCKED");
      const envelope = await seal(key, binding, header, serialize(archive));
      if (!key) throw new VaultError("LOCKED");
      return envelope;
    },
    lock() {
      key = null;
    },
  };
}

function unavailable(): never {
  throw new VaultError("PASSKEY_UNAVAILABLE");
}

/** One fresh setup per document. Only a successful creation consumes the setup. */
export function beginVault() {
  requireCrypto();
  const secret = random(32);
  let code = encode(secret);
  secret.fill(0);
  let busy = false;
  const setup = {
    get recoveryCode() {
      return code;
    },
    async create(ctx: VaultContext, confirmedCode: string, archive: Archive, usePasskey = false) {
      if (!code || busy) throw new VaultError("LOCKED");
      if (confirmedCode !== code) throw new VaultError("BACKUP_REQUIRED");
      const binding = context(ctx);
      const plaintext = serialize(archive);
      const salt = random(32);
      const raw = random(32);
      busy = true;
      try {
        const credential = usePasskey ? await enrollPasskey(salt).catch(unavailable) : null;
        const info = aad(binding, "recovery", encode(salt));
        const recovery = await encrypt(
          await wrappingKey(await recoveryKey(code), salt, info),
          info,
          raw,
        );
        const header: Header = { version: 1, salt: encode(salt), recovery, passkey: null };
        if (credential) {
          const id = encode(credential.id);
          const data = aad(binding, "passkey", id);
          const wrapped = await encrypt(await wrappingKey(credential.key, salt, data), data, raw);
          header.passkey = { id, wrapped };
        }
        const key = await importDek(raw);
        const envelope = await seal(key, binding, header, plaintext);
        code = "";
        return { session: sessionFor(binding, header, key), envelope };
      } finally {
        plaintext.fill(0);
        raw.fill(0);
        busy = false;
      }
    },
  };
  // Only explicit reads should reveal the code, never object spreads or JSON.stringify.
  return Object.defineProperty(setup, "recoveryCode", { enumerable: false });
}

export async function openVault(ctx: VaultContext, envelope: string, unlock: Unlock) {
  requireCrypto();
  const binding = context(ctx);
  const { header, payload } = parse(envelope);
  const salt = decode(header.salt, 32);
  let raw: Bytes;
  if ("passkey" in unlock && unlock.passkey === true && !("recoveryCode" in unlock)) {
    if (!header.passkey) throw new VaultError("PASSKEY_UNAVAILABLE");
    const { id, wrapped } = header.passkey;
    const key = await readPasskey(decode(id), salt).catch(unavailable);
    const info = aad(binding, "passkey", id);
    raw = await decrypt(await wrappingKey(key, salt, info), info, wrapped);
  } else if ("recoveryCode" in unlock && !("passkey" in unlock)) {
    const key = await recoveryKey(unlock.recoveryCode);
    const info = aad(binding, "recovery", header.salt);
    raw = await decrypt(await wrappingKey(key, salt, info), info, header.recovery);
  } else {
    throw new VaultError("AUTH_FAILED");
  }
  const key = await importDek(raw);
  const plaintext = await decrypt(key, aad(binding, "payload", header), payload);
  try {
    const archive: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(plaintext),
    );
    if (!isObject(archive)) throw new VaultError("INVALID_ARCHIVE");
    return { session: sessionFor(binding, header, key), archive };
  } catch {
    throw new VaultError("INVALID_ARCHIVE");
  } finally {
    plaintext.fill(0);
  }
}
