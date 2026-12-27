import type { DocRef } from "../shared/model";
import { hasPasskey } from "./crypto";

export type BackupSource = { documentId: string; envelope: string; hasKey: boolean };
// This client holds the entire file and decoded archive in memory. Leave room
// above the server limit for recovery, but bound both input and output.
export const MAX_LOCAL_ENVELOPE = 24_000_000;
export const MAX_LOCAL_FILE = MAX_LOCAL_ENVELOPE + 1024;
export type Inspection = { file: File; owner: string } & (
  | { error: string }
  | { refDoc: DocRef; source: BackupSource }
);

// Keep the server's account and document ID formats without bundling Worker code.
const account = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const invalid = "无法识别备份。请选择完整、未经修改的 .twvault 文件。";

export async function inspectVaultBackup(file: File, owner: string): Promise<Inspection> {
  const input = { file, owner };
  // The outer JSON adds the two IDs, field names and escaping for a fixed v1 header.
  if (file.size > MAX_LOCAL_FILE)
    return {
      ...input,
      error:
        "文件超过本机救援上限（24,001,024 字节）。请保留原文件，如编辑页仍打开，请在原页精简后重新备份。",
    };
  if (!file.size || !/\.twvault$/i.test(file.name)) return { ...input, error: invalid };
  if (!globalThis.crypto?.subtle || typeof crypto.randomUUID !== "function")
    return { ...input, error: "请在安全连接下使用支持本机加密的浏览器。" };
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    return { ...input, error: "无法读取文件。请检查本地文件权限并重新选择。" };
  }
  try {
    if (bytes.byteLength !== file.size) throw new Error();
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const data: unknown = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    const { accountId, documentId, envelope } = data as Record<string, unknown>;
    if (
      typeof accountId !== "string" ||
      !account.test(accountId) ||
      typeof documentId !== "string" ||
      !uuid.test(documentId) ||
      typeof envelope !== "string" ||
      JSON.stringify({ accountId, documentId, envelope }) !== text
    )
      throw new Error();
    if (envelope.length > MAX_LOCAL_ENVELOPE)
      return {
        ...input,
        error: "密文超过本机 24 MB 救援上限。请保留原文件，在原编辑页精简后重新备份。",
      };
    if (accountId !== owner)
      return { ...input, error: "这份备份属于其他账号。请使用原账号登录后再恢复。" };
    const hasKey = hasPasskey(envelope);
    const payload: string = JSON.parse(envelope).payload.ciphertext;
    if (/[^A-Za-z0-9_-]/.test(payload) || payload.length % 4 === 1) throw new Error();
    const id = crypto.randomUUID();
    if (!uuid.test(id) || id === documentId) throw new Error();
    return { ...input, refDoc: { owner, id }, source: { documentId, envelope, hasKey } };
  } catch {
    return { ...input, error: invalid };
  }
}
