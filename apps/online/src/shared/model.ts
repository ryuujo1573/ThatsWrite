import type { AccessAction, AccessActor, LinkRole, PublicAccess, Role } from "./access.js";
import type { GoogleDriveConfig } from "../drive/types.js";

export const QUOTA = 100_000_000;
export const MAX_MARKDOWN = 1_000_000;
export const MAX_ATTACHMENT = 8_000_000;
export const MAX_ARCHIVE = 16_000_000;
export const MAX_SNAPSHOT = 3_000_000;
export const markdownExtension = /\.(?:md|markdown|mdown|mkd)$/i;
export const markdownAccept = ".md,.markdown,.mdown,.mkd";

export type User = AccessActor & { plan: "free" };
export interface Session {
  user: User | null;
  expiresAt: number;
  login: "local" | "oidc" | "unavailable";
  drive: GoogleDriveConfig | null;
}
export interface DocRef {
  owner: string;
  id: string;
}
export interface Entry extends DocRef {
  title: string;
  kind: "markdown" | "vault";
  version: number;
  updated: number;
  bytes: number;
  trashed: boolean;
  role: Role;
  requests: number;
  starred: boolean;
}
export interface Library {
  used: number;
  quota: number;
  documents: Entry[];
  incomplete?: boolean;
  nextCursor?: string;
}
export interface Asset {
  id: string;
  name: string;
  mediaType: string;
  bytes: number;
}
export interface Note {
  id: string;
  parent: string | null;
  author: AccessActor;
  created: number;
  message: string;
  quote: string;
  resolved: boolean;
}
export interface Revision {
  id: string;
  created: number;
  by: string;
  bytes: number;
  label: string;
}
export interface DocData extends Entry {
  access: PublicAccess;
  assets: Asset[];
  notes: Note[];
  revisions: Revision[];
  epoch: number;
  snapshot: string;
}
export type ShareAction =
  | Exclude<AccessAction, { type: "createLink" | "redeemLink" | "grant" }>
  | { type: "grant"; userId: string; role: Exclude<Role, "owner"> }
  | { type: "createLink"; role: LinkRole; expiresAt: number }
  | { type: "redeemLink"; token: string };
export interface ShareResult {
  access: PublicAccess;
  token?: string;
}
export interface ArchiveData extends Entry {
  envelope: string;
}
export const docPath = (ref: DocRef) => "/api/libraries/" + ref.owner + "/documents/" + ref.id;
export const docLink = (ref: DocRef, token?: string) =>
  "#/d/" + ref.owner + "/" + ref.id + (token ? "?key=" + encodeURIComponent(token) : "");
export function bytesLabel(value: number): string {
  if (value < 1_000) return value + " B";
  if (value < 1_000_000)
    return (value / 1_000).toLocaleString("zh-CN", { maximumFractionDigits: 1 }) + " KB";
  return (value / 1_000_000).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + " MB";
}
