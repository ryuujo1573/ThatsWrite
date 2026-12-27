import {
  DriveError,
  type GoogleDrive,
  type MigrationFile,
  type MigrationOptions,
  type MigrationResult,
} from "./types";

function checkName(name: string) {
  if (
    !name.trim() ||
    name === "." ||
    name === ".." ||
    /[\\/\p{Cc}\p{Surrogate}\p{Bidi_Control}]/u.test(name)
  ) {
    throw new DriveError("invalid");
  }
}

// Reject ambiguous paths up front. Renaming a colliding asset would silently break links.
function plan({ folderName, files }: MigrationOptions) {
  checkName(folderName);
  if (!files.length) throw new DriveError("invalid");
  const entries = new Map<string, { path: string; folder: boolean }>();
  return files.map((file) => {
    const { path, version } = file;
    if (typeof version !== "string" || !version.trim()) throw new DriveError("invalid");
    const parts = path.split("/");
    const name = parts.pop()!;
    let prefix = "";
    for (const [index, segment] of [...parts, name].entries()) {
      checkName(segment);
      prefix = prefix ? prefix + "/" + segment : segment;
      const folder = index < parts.length;
      const key = prefix.normalize("NFC").toLowerCase();
      const existing = entries.get(key);
      if (existing && (!folder || !existing.folder || existing.path !== prefix))
        throw new DriveError("conflict");
      entries.set(key, { path: prefix, folder });
    }
    return { file, version, path, name, parts };
  });
}

async function unchanged(file: MigrationFile, version: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if ((await file.currentVersion(signal)) !== version) throw new DriveError("conflict");
  signal.throwIfAborted();
}

/** Copy only. A failed or cancelled batch can leave private partial output. */
export async function migrateToDrive(
  drive: Pick<GoogleDrive, "destination">,
  options: MigrationOptions,
): Promise<MigrationResult> {
  const { folderName, onProgress } = options;
  const items = plan(options);
  const destination = drive.destination(options.signal);
  const { signal } = destination;
  for (const { file, version } of items) await unchanged(file, version, signal);
  const { id: folderId } = await destination.createFolder(folderName);
  const directories = new Map<string, string>();
  const files: MigrationResult["files"] = [];
  for (const { file, version, path, name, parts } of items) {
    signal.throwIfAborted();
    const bytes = await file.read(signal);
    if (!(bytes instanceof Blob)) throw new DriveError("invalid");
    await unchanged(file, version, signal);
    let parent = folderId;
    let prefix = "";
    for (const segment of parts) {
      prefix += "/" + segment;
      let id = directories.get(prefix);
      if (!id) {
        signal.throwIfAborted();
        id = (await destination.createFolder(segment, parent)).id;
        directories.set(prefix, id);
      }
      parent = id;
    }
    signal.throwIfAborted();
    const { id } = await destination.createFile(name, bytes, parent);
    await unchanged(file, version, signal);
    files.push({ path, id });
    onProgress?.({ completed: files.length, total: items.length, path });
  }
  signal.throwIfAborted();
  await destination.verify();
  // A previously verified source may have changed while later entries were copied.
  for (const { file, version } of items) await unchanged(file, version, signal);
  return { folderId, files };
}
