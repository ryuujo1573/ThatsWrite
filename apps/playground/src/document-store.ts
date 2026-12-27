import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { LinkedHandle } from "./file-links.js";
import type { LocalFile } from "./local-files.js";

// A handle is an identity, not a permanent read/write grant. Browsers without
// handles can only reopen the imported bytes as an independent copy.
export interface RecentFile {
  id: string;
  opened: number;
  name: string;
  handle?: LinkedHandle;
  raw?: string;
}

export interface Draft {
  id: string;
  owner?: string;
  updated: number;
  title: string;
  text: string;
  saved: string;
  file?: LocalFile;
  recentId?: string;
}

interface DocumentDB extends DBSchema {
  recent: { key: string; value: RecentFile; indexes: { opened: number } };
  drafts: { key: string; value: Draft };
}

const maxRecent = 20;

export const newId = () =>
  crypto.randomUUID?.() ??
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

export async function connectDocuments() {
  const db = await openDB<DocumentDB>("thatswrite-documents", 1, {
    upgrade(db) {
      db.createObjectStore("recent", { keyPath: "id" }).createIndex("opened", "opened");
      db.createObjectStore("drafts", { keyPath: "id" });
    },
    blocking(_old, _next, event) {
      (event.target as IDBDatabase).close();
    },
  });
  return new DocumentStore(db);
}

export class DocumentStore {
  constructor(private readonly db: IDBPDatabase<DocumentDB>) {}

  async recents() {
    return (await this.db.getAllFromIndex("recent", "opened")).reverse();
  }

  async drafts() {
    return (await this.db.getAll("drafts")).sort((a, b) => b.updated - a.updated);
  }

  remember(file: LocalFile, knownCopyId?: string) {
    // isSameEntry is asynchronous and cannot run inside an IndexedDB write
    // transaction. Serialize the lookup with insertion across PWA windows.
    const save = () => this.record(file, knownCopyId);
    return navigator.locks ? navigator.locks.request("thatswrite:recent", save) : save();
  }

  private async record(file: LocalFile, knownCopyId?: string) {
    const entries = await this.recents();
    let id: string | undefined;
    if (file.handle) {
      // Never match by filename. Even two same-named files with identical
      // bytes can be different documents in different directories.
      for (const item of entries) {
        if (item.handle && (await file.handle.isSameEntry(item.handle).catch(() => false))) {
          id = item.id;
          break;
        }
      }
    } else if (knownCopyId && entries.some((item) => item.id === knownCopyId && !item.handle)) {
      id = knownCopyId;
    }
    id ??= newId();
    // Keep pruning and insertion atomic. Eviction never touches drafts or
    // explicit URL associations, which have independent lifetimes.
    const tx = this.db.transaction("recent", "readwrite");
    const index = tx.store.index("opened");
    const latest = await index.openKeyCursor(null, "prev");
    const opened = Math.max(Date.now(), (latest?.key ?? 0) + 1);
    const entry = {
      id,
      opened,
      name: file.name,
      ...(file.handle ? { handle: file.handle } : { raw: file.raw }),
    };
    try {
      await tx.store.put(entry);
      const ordered = await index.getAllKeys();
      for (const key of ordered.slice(0, -maxRecent)) await tx.store.delete(key);
      await tx.done;
    } catch (error) {
      await tx.done.catch(() => {});
      throw error;
    }
    return id;
  }

  removeRecent(id: string) {
    return this.db.delete("recent", id);
  }

  clearRecent() {
    return this.db.clear("recent");
  }

  async replaceDrafts(removed: string[], added: Draft[]) {
    // Each replacement has a new key. Two windows that resume the same draft
    // can only replace the precise version they read, never the other's edits.
    const tx = this.db.transaction("drafts", "readwrite");
    try {
      for (const item of added) await tx.store.add(item);
      for (const key of removed) await tx.store.delete(key);
      await tx.done;
    } catch (error) {
      // A synchronous structured-clone error must not commit a partial batch.
      try {
        tx.abort();
      } catch {
        /* already aborted */
      }
      await tx.done.catch(() => {});
      throw error;
    }
  }
}
