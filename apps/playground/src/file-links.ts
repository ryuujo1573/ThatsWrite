import { t } from "@thatswrite/core";
import { checkName, FileProblem } from "./local-files.js";

export type OpenRequest =
  | { kind: "pick" }
  | { kind: "link"; id: string }
  | { kind: "path"; path: string; name: string };

export type LinkedHandle = FileSystemFileHandle & {
  queryPermission?(options: { mode: "read" }): Promise<PermissionState>;
  requestPermission?(options: { mode: "read" | "readwrite" }): Promise<PermissionState>;
};

const invalid = () => new FileProblem(t("本地文件链接无效，请在「文件」中重新打开。"));
const validId = /^(?:[a-f0-9]{64}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/;

function pathRequest(path: string): OpenRequest {
  // A path is just a user-assigned label. Never fetch it, traverse the disk,
  // or select a remembered file by basename.
  if (path.startsWith("file:///")) {
    const file = new URL(path);
    if (file.host || file.search || file.hash) throw invalid();
    path = decodeURIComponent(file.pathname);
  }
  if (
    !path ||
    /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(path) ||
    /^(?:[/\\]{2}|[a-z][a-z+.-]+:)/i.test(path) ||
    path.split(/[/\\]/).some((part) => part === ".." || part === ".")
  ) {
    throw invalid();
  }
  const name = path.split(/[/\\]/).at(-1)!;
  checkName(name);
  return { kind: "path", name, path };
}

function parseProtocol(value: string): OpenRequest {
  const url = new URL(value);
  if (
    url.protocol !== "web+thatswrite:" ||
    url.host !== "open" ||
    url.username ||
    url.password ||
    (url.pathname && url.pathname !== "/") ||
    url.hash ||
    url.searchParams.size > 1
  )
    throw invalid();
  if (!url.search) return { kind: "pick" };
  const id = url.searchParams.get("id");
  if (id && validId.test(id)) return { kind: "link", id };
  const path = url.searchParams.get("path");
  if (path) return pathRequest(path);
  throw invalid();
}

export function parseOpenRequest(url: URL): OpenRequest | undefined {
  const params = new URLSearchParams(url.hash.slice(1));
  if (!params.has("protocol") && !params.has("open")) return;
  if (params.size !== 1) throw invalid();
  try {
    if (params.has("protocol")) return parseProtocol(params.get("protocol")!);
    const value = params.get("open");
    if (!value) return { kind: "pick" };
    return validId.test(value) ? { kind: "link", id: value } : pathRequest(value);
  } catch (error) {
    if (error instanceof FileProblem) throw error;
    throw invalid();
  }
}

export function localLink(id: string, protocol: boolean) {
  return protocol ? "web+thatswrite://open?id=" + id : location.origin + "/#open=" + id;
}

export async function pathId(path: string) {
  const bytes = new TextEncoder().encode(path);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
}

// FileSystemHandles can be structured-cloned to IndexedDB. Store only explicit
// links, never Markdown or absolute paths. Wait for commit before copying a URL.
const storeName = "handles";
export async function fileLink(
  id: string,
  operation: "get" | "delete" | FileSystemFileHandle,
): Promise<LinkedHandle | undefined> {
  if (!validId.test(id)) throw invalid();
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("thatswrite-local-links", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(storeName);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<LinkedHandle | undefined>((resolve, reject) => {
      const transaction = db.transaction(storeName, operation === "get" ? "readonly" : "readwrite");
      const store = transaction.objectStore(storeName);
      const request =
        operation === "get"
          ? store.get(id)
          : operation === "delete"
            ? store.delete(id)
            : store.add(operation, id);
      transaction.oncomplete = () => resolve(operation === "get" ? request.result : undefined);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}
