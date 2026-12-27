import {
  docPath,
  type DocRef,
  type ShareAction,
  type ShareResult,
  type ArchiveData,
  type Library,
  type DocData,
  type Session,
  type Entry,
  type Asset,
} from "../shared/model.js";

let expectedAccount: string | undefined;
export function bindAccount(id?: string) {
  expectedAccount = id;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export async function request(path: string, options: RequestInit = {}): Promise<Response> {
  if (!path.startsWith("/api/") && !path.startsWith("/auth/")) throw new Error("未知的服务地址");
  const headers = new Headers(options.headers);
  headers.set("X-ThatsWrite", "1");
  if (expectedAccount && path !== "/api/session") headers.set("X-Account", expectedAccount);
  const response = await fetch(path, {
    ...options,
    headers,
    credentials: "same-origin",
    mode: "same-origin",
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new ApiError(
      response.status,
      data?.code ?? "unknown",
      data?.message ?? "服务暂不可用，请稍后重试",
    );
  }
  return response;
}
export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  return (await request(path, { signal })).json();
}
export async function post<T>(path: string, data: unknown = {}, signal?: AbortSignal): Promise<T> {
  return (
    await request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal,
    })
  ).json();
}
export const api = {
  session: () => get<Session>("/api/session"),
  local: (identity: string) => post<Session>("/auth/dev", { identity }),
  logout: () => post("/api/logout"),
  library: (signal?: AbortSignal, cursor?: string) =>
    get<Library>("/api/library" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""), signal),
  ownedLibrary: (signal?: AbortSignal) => get<Library>("/api/library?owned=1", signal),
  create: (title: string, markdown: string) => post<Entry>("/api/documents", { title, markdown }),
  document: (ref: DocRef, signal?: AbortSignal) => get<DocData>(docPath(ref), signal),
  access: (ref: DocRef) => get<ShareResult>(docPath(ref) + "/access"),
  share: (ref: DocRef, action: ShareAction) => post<ShareResult>(docPath(ref) + "/access", action),
  vault: (ref: DocRef, signal?: AbortSignal) => get<ArchiveData>(docPath(ref) + "/vault", signal),
  saveVault: (ref: DocRef, envelope: string, version: number) =>
    post<Entry>(docPath(ref) + "/vault", { envelope, version }),
  upload: async (ref: DocRef, file: File): Promise<Asset> => {
    const res = await request(docPath(ref) + "/assets", {
      method: "POST",
      body: file,
      headers: {
        "X-Name": encodeURIComponent(file.name),
        "Content-Type": file.type || "application/octet-stream",
      },
    });
    return res.json();
  },
};
export function explain(error: unknown): string {
  return error instanceof ApiError ? error.message : "无法连接到文档库，请检查网络后重试";
}
