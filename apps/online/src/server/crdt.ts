import * as Y from "yjs";
import { textBytes } from "../shared/encoding.js";
import { decodeUpdate } from "../collab/wire.js";
import { MAX_MARKDOWN, MAX_SNAPSHOT } from "../shared/model.js";
import type { Cursor, Position } from "../shared/protocol.js";
import { check, Fault } from "./common.js";

function invalid(): never {
  throw new Fault(400, "bad_update", "不支持的文档更新，请保留本地副本后重新加载");
}
export function limitText(markdown: string) {
  check(textBytes(markdown) <= MAX_MARKDOWN, 413, "text_limit", "单篇 Markdown 正文不能超过 1 MB");
}
export function seed(markdown: string) {
  limitText(markdown);
  const doc = new Y.Doc();
  try {
    doc.getText("markdown").insert(0, markdown.replace(/\r\n?/g, "\n"));
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}
export function readMarkdown(snapshot: Uint8Array) {
  const doc = new Y.Doc();
  try {
    doc.getText("markdown");
    Y.applyUpdate(doc, snapshot);
    return doc.getText("markdown").toString();
  } finally {
    doc.destroy();
  }
}

export function merge(snapshot: Uint8Array, encoded: unknown) {
  return mergeDocument(snapshot, encoded, false)?.next ?? null;
}

/** Validate the complete candidate in isolation. A failed or over-quota operation
 * must never enter persistent state or a broadcast. Only plain Y.Text is supported. */
export function mergeDocument(snapshot: Uint8Array, encoded: unknown, capturePrevious: boolean) {
  if (typeof encoded !== "string" || encoded.length > 4_100_000) invalid();
  const doc = new Y.Doc();
  try {
    const update = decodeUpdate(encoded);
    if (!update.length || update.length > MAX_SNAPSHOT) invalid();
    const decoded = Y.decodeUpdate(update);
    if (decoded.structs.length > 75_000 || decoded.ds.clients.size > 8192) invalid();
    for (const struct of decoded.structs) {
      if (struct instanceof Y.Item) {
        if (
          struct.parentSub !== null ||
          (typeof struct.parent === "string" && struct.parent !== "markdown")
        )
          invalid();
        if (!(
          struct.content instanceof Y.ContentString || struct.content instanceof Y.ContentDeleted
        ))
          invalid();
        if (struct.content instanceof Y.ContentString && struct.content.str.includes("\r"))
          invalid();
      }
      if (!Number.isSafeInteger(struct.id.clock + struct.length) || struct.length <= 0) invalid();
    }
    const text = doc.getText("markdown");
    Y.applyUpdate(doc, snapshot);
    // Capture only for a potential checkpoint, before applying the incoming delta.
    const previous = capturePrevious ? text.toString() : undefined;
    let changed = false;
    doc.on("update", () => {
      changed = true;
    });
    Y.applyUpdate(doc, update);
    if (doc.share.size !== 1 || doc.store.pendingStructs || doc.store.pendingDs) invalid();
    if (!changed) return null;
    const markdown = text.toString();
    if (markdown.length !== text.length) invalid();
    limitText(markdown);
    const next = Y.encodeStateAsUpdate(doc);
    check(
      next.byteLength <= MAX_SNAPSHOT,
      413,
      "state_limit",
      "协作历史已满，请导出备份并新建文档",
    );
    return { next, previous };
  } catch (err) {
    if (err instanceof Fault) throw err;
    invalid();
  } finally {
    doc.destroy();
  }
}
function uint(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function parsePosition(input: unknown): Position {
  check(input && typeof input === "object");
  const { tname, item, assoc } = input as Position;
  check(
    tname === "markdown" && (assoc === undefined || assoc === -1 || assoc === 0 || assoc === 1),
  );
  if (item == null) return { tname, item: null, assoc };
  check(uint(item.client) && uint(item.clock));
  return { tname, item: { client: item.client, clock: item.clock }, assoc };
}
export function parseCursor(input: unknown): Cursor | null {
  if (input === null) return null;
  check(input && typeof input === "object");
  const cursor = input as Cursor;
  return { anchor: parsePosition(cursor.anchor), head: parsePosition(cursor.head) };
}
