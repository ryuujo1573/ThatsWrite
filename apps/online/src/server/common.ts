import { AccessError, type AccessActor } from "../shared/access.js";

interface Binding {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}
interface EdgeLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}
export interface Env {
  ORIGIN: string;
  BUILD_SHA?: string;
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  DRIVE_CLIENT_ID?: string;
  DRIVE_API_KEY?: string;
  DRIVE_APP_ID?: string;
  SIGN_IN_LIMIT?: EdgeLimit;
  MUTATION_LIMIT?: EdgeLimit;
  IDENTITY: Binding;
  LIBRARY: Binding;
  ASSETS: { fetch(request: Request): Promise<Response> };
}
export interface Principal extends AccessActor {
  sid: string;
  expiresAt: number;
}

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const accountId = /^[0-9a-f]{64}$/;
export function object(binding: Binding, name: string) {
  return binding.get(binding.idFromName(name));
}
export function internal(binding: Binding, id: string, path: string, data: unknown = {}) {
  return object(binding, id).fetch(
    new Request("https://private" + path, { method: "POST", body: JSON.stringify(data) }),
  );
}
export class Fault extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export function check(
  value: unknown,
  status = 400,
  code = "invalid",
  message = "参数有误，请检查后再试",
): asserts value {
  if (!value) throw new Fault(status, code, message);
}
export function allowed(value: unknown): asserts value {
  check(value, 403, "forbidden", "你没有这项权限，或原有授权已失效");
}
export function found(value: unknown): asserts value {
  check(value, 404, "not_found", "找不到文档或内容已被移除");
}
export function failure(error: unknown): Fault {
  if (error instanceof Fault) return error;
  if (error instanceof AccessError) {
    if (error.code === "forbidden")
      return new Fault(403, error.code, "你没有这项权限，或邀请链接已失效");
    if (error.code === "invalid_action")
      return new Fault(400, error.code, "授权信息有误或已发生变化，请刷新后重试");
    if (error.code === "limit_reached")
      return new Fault(409, error.code, "成员、邀请或申请数量已达上限");
  }
  return new Fault(500, "unavailable", "暂时无法处理请求，请稍后重试");
}
export function errorResponse(err: unknown) {
  const { code, status, message } = failure(err);
  return Response.json({ code, message }, { status });
}
export async function sha256(value: string) {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  );
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
export function randomToken() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
export function cleanLabel(value: unknown, max = 128) {
  check(
    typeof value === "string" &&
      value.length <= max &&
      !!value.trim() &&
      !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value),
  );
  return value.trim();
}
export async function bytes(req: Request, max: number) {
  const tooLarge = new Fault(413, "too_large", "内容超出单次上传大小限制");
  if (Number(req.headers.get("content-length")) > max) throw tooLarge;
  const reader = req.body?.getReader();
  check(reader);
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > max) {
      void reader.cancel();
      throw tooLarge;
    }
    chunks.push(value);
  }
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}
export async function json(req: Request, max = 16_384): Promise<Record<string, unknown>> {
  check(req.headers.get("content-type")?.split(";")[0]?.trim() === "application/json", 415);
  const body = await bytes(req, max);
  try {
    const obj = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    if (obj && typeof obj === "object" && !Array.isArray(obj)) return obj;
  } catch {
    /* Reject malformed UTF-8 and invalid JSON equally. */
  }
  throw new Fault(400, "bad_json", "请求内容无效");
}
