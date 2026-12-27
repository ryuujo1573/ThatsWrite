import { parseMarkdown } from "@thatswrite/core";
import { DriveError, type MigrationFile } from "../drive/types.js";
import { textBytes } from "../shared/encoding.js";
import {
  docPath,
  MAX_ARCHIVE,
  MAX_ATTACHMENT,
  MAX_MARKDOWN,
  type Asset,
  type Entry,
  type DocRef,
} from "../shared/model.js";
import { api, get, request } from "./api.js";

// Bound the complete relative ZIP path, including both IDs and generated suffixes.
const PATH_BYTES = 240;
const reserved = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/iu;
function portableName(name: string, budget: number) {
  let cleaned = name
    .normalize("NFC")
    .replace(/[\\/:*?"<>|\p{Cc}\p{Surrogate}\p{Bidi_Control}]/gu, "_")
    .replace(/^[.\s]+|[.\s]+$/gu, "");
  if (reserved.test(cleaned)) cleaned = "_" + cleaned;
  const extension = /\.[a-z0-9]{1,10}$/i.exec(cleaned)?.[0] ?? "";
  const base = cleaned.slice(0, cleaned.length - extension.length);
  let remaining = budget - extension.length;
  let result = "";
  for (const char of Array.from(base).slice(0, 90 - extension.length)) {
    remaining -= textBytes(char);
    if (remaining < 0) break;
    result += char;
  }
  if (!extension) result = result.replace(/[.\s]+$/gu, "");
  result ||= "_";
  return cleaned ? result + extension : "未命名";
}

export function safeName(name: string) {
  return portableName(name, 200);
}

function assetName(asset: Asset, dir: string) {
  const prefix = "assets/" + asset.id + "-";
  return prefix + portableName(asset.name, PATH_BYTES - textBytes(dir + prefix));
}

export function relativeMarkdown(source: string, doc: DocRef, assets: readonly Asset[], dir = "") {
  if (!assets.length) return source;
  const targets = new Map<string, string>();
  for (const asset of assets) {
    const path = docPath(doc) + "/assets/" + asset.id;
    const relative = assetName(asset, dir)
      .split("/")
      .map((segment) => encodeURIComponent(segment).replaceAll("(", "%28").replaceAll(")", "%29"))
      .join("/");
    for (const target of [path, path + "/inline"]) {
      targets.set(target, relative);
      // Lezer includes the angle brackets in Markdown link destinations.
      targets.set("<" + target + ">", "<" + relative + ">");
    }
  }
  const edits: { from: number; to: number; value: string }[] = [];
  parseMarkdown(source).iterate({
    enter({ name, from, to }) {
      if (name !== "URL") return;
      const original = source.slice(from, to);
      const next = targets.get(original);
      if (next) edits.push({ from, to, value: next });
    },
  });
  let cursor = 0;
  const chunks: string[] = [];
  for (const edit of edits) {
    chunks.push(source.slice(cursor, edit.from), edit.value);
    cursor = edit.to;
  }
  return chunks.join("") + source.slice(cursor);
}

function validId(value: string) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

function verifyEntry(expected: Entry, actual: Entry) {
  if (
    actual.owner !== expected.owner ||
    actual.id !== expected.id ||
    actual.kind !== expected.kind ||
    actual.version !== expected.version ||
    actual.title !== expected.title ||
    actual.bytes !== expected.bytes ||
    actual.updated !== expected.updated ||
    actual.role !== "owner" ||
    actual.trashed !== false
  )
    throw new DriveError("conflict");
}

function snapshotAssets(entry: Entry, assets: Asset[]) {
  if (!Array.isArray(assets) || assets.length > 200 || (entry.kind === "vault" && assets.length))
    throw new DriveError("verification");
  const byId = new Map<string, Asset>();
  for (const asset of assets) {
    if (
      !validId(asset.id) ||
      byId.has(asset.id) ||
      !Number.isSafeInteger(asset.bytes) ||
      asset.bytes < 1 ||
      asset.bytes > MAX_ATTACHMENT ||
      typeof asset.name !== "string" ||
      typeof asset.mediaType !== "string"
    )
      throw new DriveError("verification");
    byId.set(asset.id, { ...asset });
  }
  return byId;
}

/** A transfer is a verified snapshot copy. Source deletion is never part of this operation. */
export async function migrationFiles(
  entries: readonly Entry[],
  signal?: AbortSignal,
): Promise<MigrationFile[]> {
  const files: MigrationFile[] = [];
  for (const entry of entries) {
    signal?.throwIfAborted();
    if (entry.trashed !== false || entry.role !== "owner") throw new DriveError("denied");
    if (
      !validId(entry.owner) ||
      !validId(entry.id) ||
      !Number.isSafeInteger(entry.version) ||
      entry.version < 1 ||
      (entry.kind !== "markdown" && entry.kind !== "vault")
    )
      throw new DriveError("invalid");
    const path = docPath(entry);
    const summary = async (signal?: AbortSignal) => {
      const info = await get<Entry & { assets: Asset[] }>(path + "/summary", signal);
      signal?.throwIfAborted();
      verifyEntry(entry, info);
      return snapshotAssets(entry, info.assets);
    };
    const assets = await summary(signal);
    const version = String(entry.version);
    // One shared check per document also covers all its immutable asset IDs.
    const currentVersion = async (signal?: AbortSignal) => {
      const latest = await summary(signal);
      if (latest.size !== assets.size) throw new DriveError("conflict");
      for (const [id, asset] of assets) {
        const next = latest.get(id);
        if (
          !next ||
          asset.name !== next.name ||
          asset.mediaType !== next.mediaType ||
          asset.bytes !== next.bytes
        )
          throw new DriveError("conflict");
      }
      return version;
    };
    if (entry.kind === "vault") {
      files.push({
        path: entry.id + ".twvault",
        version,
        currentVersion,
        async read(signal) {
          const archive = await api.vault(entry, signal);
          verifyEntry(entry, archive);
          const { owner, id, envelope } = archive;
          if (typeof envelope !== "string" || !envelope || textBytes(envelope) > MAX_ARCHIVE)
            throw new DriveError("verification");
          return new Blob([JSON.stringify({ accountId: owner, documentId: id, envelope })], {
            type: "application/json",
          });
        },
      });
      continue;
    }
    const name = portableName(entry.title, Math.floor((PATH_BYTES - entry.id.length - 5) / 2));
    const dir = name + "-" + entry.id + "/";
    files.push({
      path: dir + name + ".md",
      version,
      currentVersion,
      async read(signal) {
        const response = await request(path + "/export", { signal });
        const length = response.headers.get("Content-Length");
        const expected =
          length !== null && !response.headers.has("Content-Encoding") ? Number(length) : null;
        if (response.status !== 200 || (expected !== null && expected > MAX_MARKDOWN))
          throw new DriveError("verification");
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength > MAX_MARKDOWN || (expected !== null && expected !== bytes.byteLength))
          throw new DriveError("verification");
        const markdown = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        return new Blob([relativeMarkdown(markdown, entry, [...assets.values()], dir)], {
          type: "text/markdown;charset=utf-8",
        });
      },
    });
    for (const asset of assets.values()) {
      files.push({
        path: dir + assetName(asset, dir),
        version,
        currentVersion,
        async read(signal) {
          const response = await request(path + "/assets/" + asset.id, { signal });
          const data = await response.blob();
          if (response.status !== 200 || data.size !== asset.bytes)
            throw new DriveError("verification");
          return data;
        },
      });
    }
  }
  return files;
}
