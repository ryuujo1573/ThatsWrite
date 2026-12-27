import { get, ApiError } from "../client/api.js";
import { migrationFiles } from "../client/export.js";
import type { Entry, Session } from "../shared/model.js";
import { DriveError, type MigrationFile } from "./types.js";

/** A library login may have changed in another tab while Picker was open. */
export async function prepareExport(
  entries: readonly Entry[],
  signal: AbortSignal,
): Promise<MigrationFile[]> {
  signal.throwIfAborted();
  const { user } = await get<Session>("/api/session", signal);
  signal.throwIfAborted();
  if (
    !user ||
    !entries.length ||
    entries.some(
      (entry) => entry.owner !== user.id || entry.role !== "owner" || entry.trashed !== false,
    )
  )
    throw new ApiError(403, "owner_changed", "请重新检查文档所属账号");
  const files = await migrationFiles(entries, signal);
  signal.throwIfAborted();
  if (files.length < entries.length) throw new DriveError("verification");
  return files;
}
