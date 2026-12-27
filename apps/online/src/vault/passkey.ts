// Local key access only. No assertion, attestation or PRF result is sent to a server.
type Bytes = Uint8Array<ArrayBuffer>;

export function canTryPasskey(): boolean {
  return (
    globalThis.isSecureContext === true &&
    !/^(?:\[|\d+(?:\.\d+){3}$)/.test(globalThis.location?.hostname ?? "") &&
    typeof PublicKeyCredential === "function" &&
    typeof globalThis.navigator?.credentials?.create === "function" &&
    typeof navigator.credentials.get === "function"
  );
}

function randomBytes() {
  return crypto.getRandomValues(new Uint8Array(32));
}

function checkCredential(value: Credential | null): asserts value is PublicKeyCredential {
  if (
    !(value instanceof PublicKeyCredential) ||
    value.type !== "public-key" ||
    value.rawId.byteLength < 1 ||
    value.rawId.byteLength > 1023
  ) {
    throw new Error("Invalid passkey");
  }
}

/** Registration support alone is insufficient. Exercise get() on the new credential. */
export async function enrollPasskey(salt: Bytes) {
  if (!canTryPasskey()) throw new Error("Passkey unavailable");
  const user = randomBytes();
  const name =
    "ThatsWrite Vault " +
    [...user.subarray(0, 4)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const credential = await navigator.credentials.create({
    publicKey: {
      rp: { name: "ThatsWrite" },
      user: { id: user, name, displayName: name },
      challenge: randomBytes(),
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { userVerification: "required", residentKey: "required" },
      attestation: "none",
      extensions: { prf: {} },
    },
  });
  checkCredential(credential);
  if (credential.getClientExtensionResults().prf?.enabled !== true) {
    throw new Error("PRF unavailable");
  }
  const id = new Uint8Array(credential.rawId);
  return { id, key: await readPasskey(id, salt) };
}

export async function readPasskey(id: Bytes, salt: Bytes): Promise<CryptoKey> {
  if (!canTryPasskey()) throw new Error("Passkey unavailable");
  const credential = await navigator.credentials.get({
    publicKey: {
      challenge: randomBytes(),
      allowCredentials: [{ type: "public-key", id }],
      userVerification: "required",
      extensions: { prf: { eval: { first: salt } } },
    },
  });
  checkCredential(credential);
  const actual = new Uint8Array(credential.rawId);
  if (
    actual.length !== id.length ||
    actual.some((byte, i) => byte !== id[i]) ||
    !("authenticatorData" in credential.response) ||
    !(credential.response.authenticatorData instanceof ArrayBuffer)
  ) {
    throw new Error("Invalid assertion");
  }
  // WebAuthn §6.1: the flags byte follows the 32-byte RP ID hash. Require UP and UV.
  const data = new Uint8Array(credential.response.authenticatorData);
  if (data.length < 37 || (data[32]! & 0x05) !== 0x05) {
    throw new Error("User verification required");
  }
  const result = credential.getClientExtensionResults().prf?.results?.first;
  if (!(result instanceof ArrayBuffer) || result.byteLength !== 32) {
    throw new Error("PRF unavailable");
  }
  try {
    return await crypto.subtle.importKey("raw", result, "HKDF", false, ["deriveKey"]);
  } finally {
    new Uint8Array(result).fill(0);
  }
}
