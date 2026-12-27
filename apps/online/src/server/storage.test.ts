// @vitest-environment node
import { expect, it, vi } from "vitest";
import type { Asset, DocData, Entry } from "../shared/model.js";
import { readMarkdown } from "./crdt.js";
import { append, fixture, json, rejected } from "./library-fixtures.js";

const chunk = 1_000_000;

it.each([
  { before: chunk - 1, after: chunk, puts: 1, deletes: [] },
  { before: chunk, after: chunk + 1, puts: 2, deletes: [] },
  { before: chunk + 1, after: chunk, puts: 1, deletes: [chunk] },
  { before: 2 * chunk, after: chunk + 1, puts: 2, deletes: [] },
  { before: 3 * chunk + 1, after: chunk - 1, puts: 1, deletes: [chunk, 2 * chunk, 3 * chunk] },
  { before: 16 * chunk, after: 16 * chunk, puts: 16, deletes: [] },
])(
  "replaces a $before-byte vault with $after bytes and deletes only unused keys",
  ({ before, after, puts, deletes }) => {
    const { db, owner } = fixture();
    const id = crypto.randomUUID();
    const prefix = "file:" + id + ":vault:";
    const original = db.create(owner, id, "", "a".repeat(before), "vault");
    const put = vi.spyOn(db.kv, "put");
    const remove = vi.spyOn(db.kv, "delete");
    const envelope = "b".repeat(after);
    const saved = db.replaceVault(original, original.version, envelope);
    const keys = Array.from({ length: puts }, (_, i) => prefix + i * chunk);
    expect(put.mock.calls.map(([key]) => key).toSorted()).toEqual(
      [...keys, "usage", "record:" + id, "index:" + id].toSorted(),
    );
    expect(remove.mock.calls.map(([key]) => key)).toEqual(deletes.map((offset) => prefix + offset));
    expect(Array.from(db.kv.list({ prefix }), ([key]) => key)).toEqual(keys.toSorted());
    expect(saved).toMatchObject({
      version: original.version + 1,
      bytes: after,
      contentBytes: after,
    });
    expect(db.used).toBe(after);
    expect(db.archive(db.load(id))).toBe(envelope);
  },
);

it("rejects a stale vault version before writing or deleting any chunk", () => {
  const { db, owner } = fixture();
  const id = crypto.randomUUID();
  const original = db.create(owner, id, "", "old", "vault");
  const current = db.replaceVault(original, original.version, "b".repeat(chunk + 1));
  const put = vi.spyOn(db.kv, "put");
  const remove = vi.spyOn(db.kv, "delete");
  expect(() => db.replaceVault(original, original.version, "stale")).toThrowError(
    expect.objectContaining({ status: 409, code: "conflict" }),
  );
  expect(put).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(db.load(id)).toEqual(current);
  expect(db.archive(current)).toBe("b".repeat(chunk + 1));
});

it("rolls back overwritten and newly allocated vault chunks when growth exceeds quota", () => {
  const { db, owner } = fixture();
  const id = crypto.randomUUID();
  const envelope = "a".repeat(chunk);
  const record = db.create(owner, id, "", envelope, "vault");
  db.kv.put("usage", 100_000_000);
  expect(() => db.replaceVault(record, record.version, "b".repeat(chunk + 1))).toThrowError(
    expect.objectContaining({ status: 413, code: "quota" }),
  );
  expect(db.used).toBe(100_000_000);
  expect(db.load(id)).toEqual(record);
  expect(db.archive(record)).toBe(envelope);
  expect(db.kv.get("file:" + id + ":vault:" + chunk)).toBeUndefined();
});

it.each([chunk, 3 * chunk])(
  "rolls back a vault replacement of %i bytes on index failure",
  (size) => {
    const { db, owner } = fixture();
    const id = crypto.randomUUID();
    const original = "a".repeat(chunk) + "tail";
    const record = db.create(owner, id, "", original, "vault");
    const index = db.index();
    const write = db.kv.put.bind(db.kv);
    vi.spyOn(db.kv, "put").mockImplementation((key, value) => {
      if (key === "index:" + id) throw new Error("index unavailable");
      write(key, value);
    });
    expect(() => db.replaceVault(record, record.version, "b".repeat(size))).toThrow(
      "index unavailable",
    );
    expect(db.load(id)).toEqual(record);
    expect(db.used).toBe(original.length);
    expect(db.index()).toEqual(index);
    expect(db.archive(record)).toBe(original);
    expect(Array.from(db.kv.list({ prefix: "file:" + id + ":vault:" }))).toHaveLength(2);
  },
);

it("charges exactly 100,000,000 bytes and rolls back even the last byte over quota", async () => {
  const { create, db, list, upload, request, owner } = fixture();
  const { entry, path } = await create("稿");
  const { id } = entry;
  const snapshot = db.snapshot(id);
  expect(entry.bytes).toBe(snapshot.length + 3);
  let used = entry.bytes;
  const block = new Uint8Array(8_000_000);
  for (let i = 0; i < 12; i++) {
    const name = i + ".bin";
    await json<Asset>(upload(path, block, name), 201);
    used += block.length + name.length;
  }
  expect((await list()).used).toBe(used);
  const remaining = 100_000_000 - used - 3; // UTF-8 filename “尾”
  const before = db.load(id);
  const files = () => Array.from(db.kv.list({ prefix: "file:" + id + ":" }), ([key]) => key);
  const chunks = files();
  await rejected(upload(path, new Uint8Array(remaining + 1), "尾"), 413, "quota");
  expect(files()).toEqual(chunks);
  expect(db.load(id)).toEqual(before);
  expect(db.used).toBe(used);

  const last = await json<Asset>(upload(path, new Uint8Array(remaining), "尾"), 201);
  const full = await list();
  expect(full).toMatchObject({
    quota: 100_000_000,
    used: 100_000_000,
    documents: [{ id, bytes: 100_000_000 }],
  });
  await rejected(request(path + "/rename", { previous: "稿", title: "稿!" }), 413, "quota");
  await rejected(request("/documents", { title: "新", markdown: "" }), 413, "quota");
  expect(db.kv.get("count")).toBe(1);
  expect([...db.kv.list({ prefix: "body:" })]).toHaveLength(1);
  await rejected(
    request(path + "/revisions", { type: "save", label: "备份", version: db.load(id).version }),
    413,
    "quota",
  );
  expect([...db.kv.list({ prefix: "revision:" })]).toEqual([]);
  const update = append(snapshot, "!");
  expect(() => db.updateDocument(db.load(id), owner, update)).toThrowError(
    expect.objectContaining({ code: "quota" }),
  );
  expect(db.snapshot(id)).toEqual(snapshot);
  expect(await list()).toEqual(full);
  expect(db.load(id)).toMatchObject({ title: "稿", revisions: [], bytes: 100_000_000 });

  await json(request(path + "/remove-asset", { id: last.id }));
  expect(db.used).toBe(used);
  db.updateDocument(db.load(id), owner, update);
  expect(readMarkdown(db.snapshot(id))).toBe("# 初稿!");
  expect(db.used).toBe(used + db.snapshot(id).length - snapshot.length);
});

it("rejects missing and truncated chunks and erases all parts without touching another file", async () => {
  const { db, create, upload, request } = fixture();
  const { entry, path } = await create();
  const data = new Uint8Array(2_000_001);
  data.set([1, 2, 3], 999_999);
  data.set([4, 5], 1_999_999);
  const file = await json<Asset>(upload(path, data, "图.bin"), 201);
  const keep = await json<Asset>(upload(path, new Uint8Array([7]), "k"), 201);
  const prefix = "file:" + entry.id + ":" + file.id + ":";
  const parts = () =>
    Array.from(db.kv.list<Uint8Array>({ prefix }), ([key, value]) => [key, value.length]);
  expect(parts()).toEqual([
    [prefix + "0", 1_000_000],
    [prefix + "1000000", 1_000_000],
    [prefix + "2000000", 1],
  ]);
  const download = () => request(path + "/assets/" + file.id);
  expect(Buffer.from(await (await download()).arrayBuffer()).equals(data)).toBe(true);
  const middle = prefix + "1000000";
  db.kv.delete(middle);
  await rejected(download(), 404, "not_found");
  db.kv.put(middle, data.slice(1_000_000, 1_999_999));
  await rejected(download(), 404, "not_found");
  await json(request(path + "/remove-asset", { id: file.id }));
  expect(parts()).toEqual([]);
  expect(db.used).toBe(entry.bytes + keep.bytes + 1);
  expect(db.readBlob(entry.id, keep.id, 1)).toEqual(new Uint8Array([7]));
});

it("atomically restores the pre-edit snapshot after a storage failure and retries the same Yjs delta once", async () => {
  const { db, owner, create, list } = fixture();
  const { entry } = await create();
  const { id } = entry;
  const before = await list();
  const snapshot = db.snapshot(id);
  const previous = db.load(id);
  const update = append(snapshot, "\n第二段");
  const save = db.kv.put.bind(db.kv);
  const write = vi.spyOn(db.kv, "put").mockImplementation((key, value) => {
    if (key === "index:" + id) throw new Error("index unavailable");
    save(key, value);
  });
  const now = vi.spyOn(Date, "now").mockReturnValue(previous.lastCheckpoint + 600_001);
  try {
    expect(() => db.updateDocument(previous, owner, update)).toThrow("index unavailable");
    expect(db.snapshot(id)).toEqual(snapshot);
    expect(db.load(id)).toEqual(previous);
    expect([...db.kv.list({ prefix: "revision:" })]).toEqual([]);
    expect(await list()).toEqual(before);
    write.mockRestore();
    const saved = db.updateDocument(previous, owner, update);
    expect(readMarkdown(db.snapshot(id))).toBe("# 初稿\n第二段");
    expect(saved.revisions).toMatchObject([{ by: owner.name, label: "自动保存" }]);
    expect(db.revision(id, saved.revisions[0]!.id)).toBe("# 初稿");
    expect(db.updateDocument(saved, owner, update)).toEqual(saved);
    expect(db.load(id)).toEqual(saved);
  } finally {
    write.mockRestore();
    now.mockRestore();
  }
});

it.each(["", "首行\n🌏"])(
  "reads the body once and restores the automatic checkpoint for %j",
  async (original) => {
    const { create, db, owner, request } = fixture();
    const { entry, path } = await create("文档", original);
    const { id } = entry;
    const record = db.load(id);
    const update = append(db.snapshot(id), "新");
    const get = vi.spyOn(db.kv, "get");
    const now = vi.spyOn(Date, "now").mockReturnValue(record.lastCheckpoint + 600_001);
    try {
      const saved = db.updateDocument(record, owner, update);
      expect(get.mock.calls.filter(([key]) => key === "body:" + id)).toHaveLength(1);
      expect(saved.epoch).toBe(record.epoch);
      expect(saved.revisions).toMatchObject([
        { label: "自动保存", bytes: Buffer.byteLength(original), by: owner.name },
      ]);
      const revision = saved.revisions[0]!;
      expect(db.revision(id, revision.id)).toBe(original);
      expect(readMarkdown(db.snapshot(id))).toBe(original + "新");
      expect(db.used).toBe(
        entry.bytes +
          saved.contentBytes -
          record.contentBytes +
          Buffer.byteLength(original + revision.label),
      );

      const restore = { type: "restore", id: revision.id, version: record.version };
      await rejected(request(path + "/revisions", restore), 409, "conflict");
      await json(request(path + "/revisions", { ...restore, version: saved.version }));
      const restored = db.load(id);
      expect(readMarkdown(db.snapshot(id))).toBe(original);
      expect(restored.revisions[1]).toEqual(revision);
      expect(db.revision(id, restored.revisions[0]!.id)).toBe(original + "新");
      expect(restored.epoch).toBe(record.epoch + 1);
    } finally {
      now.mockRestore();
      get.mockRestore();
    }
  },
);

it("skips automatic checkpoints at the time boundary, at the revision cap and near quota", async () => {
  const { create, db, owner } = fixture();
  const {
    entry: { id },
  } = await create();
  const initial = db.load(id);
  const now = vi.spyOn(Date, "now").mockReturnValue(initial.lastCheckpoint + 600_000);
  try {
    const edit = () => db.updateDocument(db.load(id), owner, append(db.snapshot(id), "!"));
    expect(edit().revisions).toEqual([]);
    now.mockReturnValue(initial.lastCheckpoint + 600_001);
    db.kv.put("usage", 100_000_000 - 64);
    const saved = edit();
    expect(saved.revisions).toEqual([]);
    expect(readMarkdown(db.snapshot(id))).toBe("# 初稿!!");
    db.kv.put("usage", saved.bytes);
    const full = db.modify(
      id,
      (doc) => {
        for (let i = 0; i < 12; i++) db.checkpoint(doc, owner.name, "版本" + i);
      },
      false,
    );
    now.mockReturnValue(full.lastCheckpoint + 600_001);
    expect(edit().revisions).toEqual(full.revisions);
  } finally {
    now.mockRestore();
  }
});

it("never names an unseen revision when a collaborator edits during a save", async () => {
  const { create, db, owner, request } = fixture();
  const { entry, path } = await create("草稿", "初稿");
  const versions = path + "/revisions";
  const stale = { type: "save", version: entry.version, label: "初稿" };
  const current = db.updateDocument(db.load(entry.id), owner, append(db.snapshot(entry.id), "乙"));
  const before = db.used;
  await rejected(request(versions, stale), 409, "conflict");
  await rejected(request(versions, { type: "save", label: "未看过" }), 409, "conflict");
  expect(db.used).toBe(before);
  expect(db.load(entry.id)).toEqual(current);
  await json(request(versions, { ...stale, version: current.version, label: "第二稿" }));
  const [checkpoint] = db.load(entry.id).revisions;
  expect(checkpoint?.label).toBe("第二稿");
  expect(db.revision(entry.id, checkpoint!.id)).toBe("初稿乙");
});

it("restores Markdown into a new epoch, preserves the displaced version and refunds deleted checkpoints", async () => {
  const { create, db, owner, request, list } = fixture();
  const { entry, path } = await create("一", "a\r\n乙");
  const versions = path + "/revisions";
  const save = await json<Entry>(
    request(versions, { type: "save", label: "首版", version: entry.version }),
  );
  expect(save).toMatchObject({ version: entry.version, bytes: entry.bytes + 5 + 6 });
  const first = (await json<DocData>(request(path))).revisions[0]!;
  expect(first).toMatchObject({ bytes: 5, by: owner.name, label: "首版" });
  const current = db.updateDocument(db.load(entry.id), owner, append(db.snapshot(entry.id), "!"));
  const restore = { type: "restore", id: first.id, version: entry.version };
  await rejected(request(versions, restore), 409, "conflict");
  expect(db.load(entry.id)).toEqual(current);
  await json(request(versions, { ...restore, version: current.version }));
  const restored = await json<DocData>(request(path));
  expect(restored.epoch).toBe(current.epoch + 1);
  expect(restored.version).toBe(current.version + 1);
  expect(await (await request(path + "/export")).text()).toBe("a\n乙");
  expect(restored.revisions).toEqual([
    expect.objectContaining({ label: "恢复前的版本", bytes: 6 }),
    first,
  ]);
  const backup = restored.revisions[0]!;
  expect(await json(request(versions + "/" + backup.id))).toEqual({ markdown: "a\n乙!" });
  await json(request(versions, { type: "delete", id: first.id }));
  await rejected(request(versions + "/" + first.id), 404, "not_found");
  expect((await list()).used).toBe(restored.bytes - 11);
  expect(db.load(entry.id).revisions).toEqual([backup]);
});

it("keeps trash charged until a version-checked permanent deletion removes all document data", async () => {
  const { create, db, request, upload, list } = fixture();
  const keep = await create("保留");
  const { entry, path } = await create("清理");
  await json(upload(path, new Uint8Array(1_000_001), "图片"), 201);
  await json(request(path + "/star", { starred: true }));
  await json(
    request(path + "/revisions", {
      type: "save",
      label: "检查点",
      version: db.load(entry.id).version,
    }),
  );
  await json(request(path + "/notes", { type: "post", message: "评论" }));
  const used = db.used;
  const remove = path + "/delete";
  await rejected(request(remove, { version: db.load(entry.id).version }), 403, "forbidden");
  const trash = await json<Entry>(request(path + "/trash", { trashed: true }));
  expect(trash).toMatchObject({ trashed: true, starred: true });
  expect((await list()).used).toBe(used);
  await rejected(request(path), 404, "not_found");
  await rejected(request(remove, { version: trash.version - 1 }), 409, "conflict");
  expect(db.used).toBe(used);
  expect(await json(request(remove, { version: trash.version }))).toBeNull();
  expect([...db.kv.list()].map(([key]) => key).filter((key) => key.includes(entry.id))).toEqual([]);
  expect(db.kv.get("count")).toBe(1);
  expect(await list()).toMatchObject({ used: keep.entry.bytes, documents: [keep.entry] });
});
