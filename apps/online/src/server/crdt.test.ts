// @vitest-environment node
import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { toBase64 } from "../shared/encoding.js";
import { MAX_MARKDOWN } from "../shared/model.js";
import { limitText, merge, mergeDocument, parseCursor, readMarkdown, seed } from "./crdt.js";

function replica(snapshot: Uint8Array) {
  const doc = new Y.Doc();
  onTestFinished(() => doc.destroy());
  const text = doc.getText("markdown");
  Y.applyUpdate(doc, snapshot);
  let base = Y.encodeStateVector(doc);
  function delta() {
    const bytes = Y.encodeStateAsUpdate(doc, base);
    base = Y.encodeStateVector(doc);
    return toBase64(bytes);
  }
  return { doc, text, delta };
}

const badUpdate = expect.objectContaining({ status: 400, code: "bad_update" });

it("normalizes line endings on import and limits UTF-8 bytes, not characters", () => {
  expect(readMarkdown(seed("一\r\n二\r三\n"))).toBe("一\n二\n三\n");
  const exact = "🌏".repeat(MAX_MARKDOWN / 4);
  expect(() => limitText(exact)).not.toThrow();
  const start = seed("a");
  const client = replica(start);
  client.text.insert(1, exact);
  const update = client.delta();
  expect(() => merge(start, update)).toThrowError(
    expect.objectContaining({ status: 413, code: "text_limit" }),
  );
  expect(readMarkdown(start)).toBe("a");
});

it("converges concurrent inserts and overlapping deletions in either order and treats retries as no-ops", () => {
  const start = seed("abcdef");
  const one = replica(start);
  const two = replica(start);
  one.text.delete(1, 3);
  two.text.delete(2, 3);
  one.text.insert(1, "甲");
  two.text.insert(1, "乙");
  const a = one.delta(),
    b = two.delta();
  const ab = merge(merge(start, a)!, b)!;
  const ba = merge(merge(start, b)!, a)!;
  expect(readMarkdown(ab)).toMatch(/^a(甲乙|乙甲)f$/);
  expect(readMarkdown(ba)).toBe(readMarkdown(ab));
  expect(merge(ab, a)).toBeNull();
  expect(merge(ab, b)).toBeNull();
  expect(readMarkdown(start)).toBe("abcdef");
});

it("captures only the pre-merge Markdown when requested and only for a changed candidate", () => {
  const snapshot = seed("a\r\n乙");
  const client = replica(snapshot);
  client.text.delete(0, client.text.length);
  const delta = client.delta();
  const saved = mergeDocument(snapshot, delta, true)!;
  expect(saved.previous).toBe("a\n乙");
  expect(readMarkdown(saved.next)).toBe("");
  expect(mergeDocument(snapshot, delta, false)).toEqual({ next: saved.next, previous: undefined });
  expect(mergeDocument(saved.next, delta, true)).toBeNull();
  expect(() => mergeDocument(snapshot, "!", true)).toThrowError(badUpdate);
});

it("requires the dependencies of inserts and delete-only updates before persisting either", () => {
  const start = seed("");
  const client = replica(start);
  client.text.insert(0, "ab");
  const first = client.delta();
  client.text.insert(2, "c");
  const next = client.delta();
  client.text.delete(0, 1);
  const deletion = client.delta();
  expect(() => merge(start, next)).toThrowError(badUpdate);
  expect(() => merge(start, deletion)).toThrowError(badUpdate);
  const combined = merge(merge(start, first)!, next)!;
  const result = merge(combined, deletion)!;
  expect(readMarkdown(result)).toBe("bc");
  expect(merge(result, deletion)).toBeNull();
});

const unsupported: [string, (doc: Y.Doc) => void][] = [
  ["another root", (doc: Y.Doc) => doc.getText("notes").insert(0, "note")],
  ["map keys", (doc: Y.Doc) => doc.getMap("metadata").set("role", "editor")],
  ["formatting", (doc: Y.Doc) => doc.getText("markdown").format(0, 1, { bold: true })],
  ["an embed", (doc: Y.Doc) => doc.getText("markdown").insertEmbed(0, { image: "ref" })],
  ["a carriage return", (doc: Y.Doc) => doc.getText("markdown").insert(0, "\r")],
];
it.each(unsupported)("rejects the entire batch containing %s", (_, edit) => {
  const start = seed("initial");
  const client = replica(start);
  client.text.insert(0, "normal edit");
  edit(client.doc);
  const update = client.delta();
  expect(() => merge(start, update)).toThrowError(badUpdate);
  expect(readMarkdown(start)).toBe("initial");
});

it("reports unsupported packets consistently", () => {
  const start = seed("a");
  for (const raw of [null, {}, "", "!", "AQ==", "a".repeat(4_100_001)]) {
    expect(() => merge(start, raw)).toThrowError(badUpdate);
  }
});

it("keeps only Markdown-relative cursor positions that follow concurrent edits", () => {
  const { doc, text } = replica(seed("abc"));
  const position = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, 1));
  const cursor = parseCursor({
    anchor: { ...position, extra: "private" },
    head: position,
    user: "other",
  })!;
  expect(JSON.stringify(cursor)).not.toContain("private");
  expect(Object.keys(cursor).toSorted()).toEqual(["anchor", "head"]);
  text.insert(0, "前");
  const absolute = Y.createAbsolutePositionFromRelativePosition(
    Y.createRelativePositionFromJSON(cursor.anchor),
    doc,
  );
  expect(absolute?.type).toBe(text);
  expect(absolute?.index).toBe(2);
  expect(parseCursor(null)).toBeNull();
});

it("rejects incorrect roots, associations and malformed item clocks", () => {
  const head = { tname: "markdown" };
  for (const anchor of [
    { tname: "other" },
    { ...head, assoc: 2 },
    { ...head, item: { client: 1, clock: -1 } },
    { ...head, item: { client: 1.5, clock: 0 } },
  ]) {
    expect(() => parseCursor({ anchor, head })).toThrowError(
      expect.objectContaining({ status: 400 }),
    );
  }
});
