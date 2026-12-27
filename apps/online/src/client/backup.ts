import { downloadZip, predictLength } from "client-zip";
import { DriveError, type MigrationFile } from "../drive/types.js";
import { QUOTA, type Entry, type Session } from "../shared/model.js";
import { api, ApiError, get } from "./api.js";
import { migrationFiles } from "./export.js";

export class BackupError extends Error {
  constructor(readonly code: "empty" | "changed" | "incomplete") {
    super(code);
    this.name = "BackupError";
  }
}

async function checkAccount(accountId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const session = await get<Session>("/api/session", signal);
  signal.throwIfAborted();
  if (!accountId || session.user?.id !== accountId) throw new BackupError("changed");
}

async function owned(accountId: string, signal: AbortSignal) {
  const library = await api.ownedLibrary(signal);
  signal.throwIfAborted();
  if (
    library.incomplete ||
    library.nextCursor ||
    !Array.isArray(library.documents) ||
    library.documents.length > 500 ||
    !Number.isSafeInteger(library.quota) ||
    !Number.isSafeInteger(library.used) ||
    library.used < 0 ||
    library.used > QUOTA ||
    library.used > library.quota
  )
    throw new BackupError("incomplete");
  const entries = new Map<string, Entry>();
  let bytes = 0;
  for (const doc of library.documents) {
    if (typeof doc.owner !== "string" || !doc.owner) throw new BackupError("incomplete");
    if (doc.owner !== accountId || doc.trashed === true) continue;
    if (
      doc.role !== "owner" ||
      doc.trashed !== false ||
      entries.has(doc.id) ||
      !Number.isSafeInteger(doc.bytes) ||
      doc.bytes < 0
    )
      throw new BackupError("incomplete");
    bytes += doc.bytes;
    if (bytes > QUOTA || bytes > library.quota) throw new BackupError("incomplete");
    entries.set(doc.id, { ...doc });
  }
  return entries;
}

async function recheck(
  entries: Map<string, Entry>,
  files: MigrationFile[],
  accountId: string,
  signal: AbortSignal,
) {
  // Each document and its assets share a single summary reader in migrationFiles.
  const checked = new Set<MigrationFile["currentVersion"]>();
  for (const file of files) {
    if (checked.has(file.currentVersion)) continue;
    if ((await file.currentVersion(signal)) !== file.version) throw new BackupError("changed");
    checked.add(file.currentVersion);
  }
  const latest = await owned(accountId, signal);
  if (latest.size !== entries.size) throw new BackupError("changed");
  for (const [id, entry] of entries) {
    const current = latest.get(id);
    if (
      !current ||
      current.kind !== entry.kind ||
      current.version !== entry.version ||
      current.title !== entry.title ||
      current.updated !== entry.updated ||
      current.bytes !== entry.bytes
    )
      throw new BackupError("changed");
  }
  await checkAccount(accountId, signal);
}

/** Build a private, read-only snapshot. No caller receives a partial ZIP. */
export async function prepareBackup(
  accountId: string,
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
): Promise<{ blob: Blob; documents: number; files: number }> {
  try {
    await checkAccount(accountId, signal);
    const entries = await owned(accountId, signal);
    if (!entries.size) throw new BackupError("empty");
    const files = await migrationFiles([...entries.values()], signal);
    // The classic ZIP entry count saturates at 0xffff, even for a small payload.
    if (files.length < entries.size || files.length >= 0xffff) throw new BackupError("incomplete");
    const names = new Set<string>();
    for (const file of files) {
      const name = file.path.normalize("NFC").toLowerCase();
      if (names.has(name)) throw new BackupError("incomplete");
      names.add(name);
    }
    const sizes: { name: string; size: number }[] = [];
    async function* inputs() {
      let bytes = 0;
      progress(0, files.length);
      for (const file of files) {
        signal.throwIfAborted();
        const data = await file.read(signal);
        signal.throwIfAborted();
        // Allow for rewritten URLs and JSON escaping above the source quota.
        bytes += data.size;
        if (bytes > 2 * QUOTA) throw new BackupError("incomplete");
        sizes.push({ name: file.path, size: data.size });
        // Some DOM implementations lack Blob.stream(), or return a different realm's Blob.
        const input =
          data instanceof Blob && typeof data.stream === "function"
            ? data
            : new Uint8Array(await data.arrayBuffer());
        signal.throwIfAborted();
        yield { name: file.path, input };
        signal.throwIfAborted();
        if (sizes.length < files.length) progress(sizes.length, files.length);
      }
    }
    const blob = await downloadZip(inputs()).blob();
    signal.throwIfAborted();
    if (sizes.length !== files.length || BigInt(blob.size) !== predictLength(sizes))
      throw new BackupError("incomplete");
    await recheck(entries, files, accountId, signal);
    progress(files.length, files.length);
    signal.throwIfAborted();
    return { blob, documents: entries.size, files: files.length };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof BackupError) throw error;
    if (
      (error instanceof DriveError && (error.code === "conflict" || error.code === "denied")) ||
      (error instanceof ApiError && [401, 403, 404, 409].includes(error.status))
    )
      throw new BackupError("changed");
    throw new BackupError("incomplete");
  }
}
