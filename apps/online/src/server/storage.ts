import type { DurableObjectStorage } from "@cloudflare/workers-types";
import {
  initialAccess,
  permissions,
  publicAccess,
  type Access,
  type AccessActor,
} from "../shared/access.js";
import { textBytes, toBase64 } from "../shared/encoding.js";
import {
  QUOTA,
  type Asset,
  type DocData,
  type DocRef,
  type Entry,
  type Note,
  type Revision,
} from "../shared/model.js";
import { allowed, check, cleanLabel, found, uuid } from "./common.js";
import { mergeDocument, readMarkdown, seed } from "./crdt.js";

export type Storage = Pick<DurableObjectStorage, "kv" | "transactionSync">;
export interface RecordData extends DocRef {
  kind: Entry["kind"];
  title: string;
  version: number;
  updated: number;
  epoch: number;
  bytes: number;
  trashed: boolean;
  access: Access;
  assets: Asset[];
  notes: Note[];
  revisions: Revision[];
  contentBytes: number;
  lastCheckpoint: number;
}
const key = (id: string) => "record:" + id;
const CHUNK = 1_000_000;
const MAX_RECORDS = 500;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
export function computedBytes(record: RecordData) {
  return (
    record.contentBytes +
    (record.kind === "vault" ? 0 : textBytes(record.title)) +
    record.assets.reduce((sum, a) => sum + a.bytes + textBytes(a.name), 0) +
    record.revisions.reduce((sum, r) => sum + r.bytes + textBytes(r.label), 0) +
    record.notes.reduce((sum, n) => sum + textBytes(n.message) + textBytes(n.quote), 0)
  );
}
export class Documents {
  constructor(readonly storage: Storage) {}
  get kv() {
    return this.storage.kv;
  }
  get used() {
    return this.kv.get<number>("usage") ?? 0;
  }
  load(id: string) {
    const record = this.kv.get<RecordData>(key(id));
    found(record);
    return record;
  }
  can(record: RecordData, userId: string) {
    return permissions(record.access, userId, Date.now());
  }
  /** The index never contains content or other users' memberships. */
  entry(record: RecordData, userId: string): Entry {
    const rights = this.can(record, userId);
    const { id, owner, title, kind, version, updated, bytes, trashed } = record;
    allowed(rights.role && (!trashed || owner === userId));
    return {
      id,
      owner,
      title,
      kind,
      version,
      updated,
      bytes,
      trashed,
      role: rights.role,
      requests: rights.manageMembers ? record.access.requests.length : 0,
      starred: owner === userId && !!this.kv.get("star:" + id),
    };
  }
  index() {
    return Array.from(this.kv.list<Entry>({ prefix: "index:" }), ([, value]) => value);
  }
  read(record: RecordData, userId: string, metadataOnly = false): DocData {
    const entry = this.entry(record, userId);
    found(!record.trashed && record.kind === "markdown");
    const access = publicAccess(record.access, userId, Date.now());
    return {
      ...entry,
      access,
      epoch: record.epoch,
      assets: record.assets,
      notes: record.notes,
      revisions: access.permissions.history ? record.revisions : [],
      snapshot: metadataOnly ? "" : toBase64(this.snapshot(record.id)),
    };
  }
  snapshot(id: string) {
    const data = this.kv.get<Uint8Array>("body:" + id);
    found(data);
    return data;
  }
  private save(doc: RecordData, previous: number, content = true) {
    doc.bytes = computedBytes(doc);
    const usage = this.used + doc.bytes - previous;
    check(usage >= 0, 500);
    check(usage <= QUOTA, 413, "quota", "文档库空间不足，请释放空间后重试");
    if (content) {
      doc.version++;
      doc.updated = Date.now();
    }
    this.kv.put("usage", usage);
    this.kv.put(key(doc.id), doc);
    this.kv.put("index:" + doc.id, this.entry(doc, doc.owner));
    return doc;
  }
  modify(id: string, action: (doc: RecordData) => void, content = true) {
    return this.storage.transactionSync(() => {
      const doc = this.load(id);
      const before = doc.bytes;
      action(doc);
      return this.save(doc, before, content);
    });
  }
  create(actor: AccessActor, id: string, title: string, body: string, kind: Entry["kind"]) {
    const content = kind === "markdown" ? seed(body) : encoder.encode(body);
    return this.storage.transactionSync(() => {
      check(uuid.test(id));
      check(!this.kv.get("index:" + id), 409, "conflict", "文档已存在，请重新打开");
      const count = this.kv.get<number>("count") ?? 0;
      check(count < MAX_RECORDS, 409, "count_limit", "文档数量已达 500 篇上限");
      this.kv.put("count", count + 1);
      const access = initialAccess(actor.id, { personalVault: kind === "vault" });
      if (kind === "vault") {
        this.writeBlob(id, "vault", content);
      } else {
        this.kv.put("body:" + id, content);
      }
      return this.save(
        {
          id,
          owner: actor.id,
          title: kind === "vault" ? "高密文档 · " + id.slice(0, 6) : cleanLabel(title),
          kind,
          version: 0,
          updated: 0,
          bytes: 0,
          trashed: false,
          epoch: 1,
          access,
          assets: [],
          notes: [],
          revisions: [],
          contentBytes: content.byteLength,
          lastCheckpoint: Date.now(),
        },
        0,
      );
    });
  }
  private writeBlob(id: string, part: string, data: Uint8Array) {
    for (let i = 0; i < data.byteLength; i += CHUNK) {
      this.kv.put("file:" + id + ":" + part + ":" + i, data.slice(i, i + CHUNK));
    }
  }
  readBlob(id: string, part: string, size: number) {
    const data = new Uint8Array(size);
    for (let offset = 0; offset < size; offset += CHUNK) {
      const chunk = this.kv.get<Uint8Array>("file:" + id + ":" + part + ":" + offset);
      found(chunk && chunk.byteLength === Math.min(CHUNK, size - offset));
      data.set(chunk, offset);
    }
    return data;
  }
  private removeBlob(id: string, part: string, size: number, keepBytes = 0) {
    // A partial last chunk was already overwritten and must be kept.
    const firstUnused = Math.ceil(keepBytes / CHUNK) * CHUNK;
    for (let offset = firstUnused; offset < size; offset += CHUNK)
      this.kv.delete("file:" + id + ":" + part + ":" + offset);
  }
  archive(doc: RecordData) {
    return decoder.decode(this.readBlob(doc.id, "vault", doc.contentBytes));
  }
  replaceVault(doc: RecordData, version: number, envelope: string) {
    const data = encoder.encode(envelope);
    return this.modify(doc.id, (current) => {
      check(
        current.version === version,
        409,
        "conflict",
        "其他窗口已更新此文档，请保留本地副本并重新打开",
      );
      this.writeBlob(doc.id, "vault", data);
      this.removeBlob(doc.id, "vault", current.contentBytes, data.byteLength);
      current.contentBytes = data.byteLength;
    });
  }
  addAsset(id: string, asset: Asset, data: Uint8Array) {
    return this.modify(id, (doc) => {
      check(doc.assets.length < 200, 409, "asset_limit", "单篇最多可添加 200 个附件");
      doc.assets.push(asset);
      this.writeBlob(id, asset.id, data);
    });
  }
  dropAsset(id: string, assetId: string) {
    return this.modify(id, (doc) => {
      const asset = doc.assets.find((a) => a.id === assetId);
      found(asset);
      this.removeBlob(id, assetId, asset.bytes);
      doc.assets = doc.assets.filter((a) => a !== asset);
    });
  }
  revision(id: string, rev: string) {
    const data = this.kv.get<string>("revision:" + id + ":" + rev);
    found(typeof data === "string");
    return data;
  }
  dropRevision(doc: RecordData, revision: string) {
    found(doc.revisions.some((r) => r.id === revision));
    this.kv.delete("revision:" + doc.id + ":" + revision);
    doc.revisions = doc.revisions.filter((r) => r.id !== revision);
  }
  checkpoint(
    doc: RecordData,
    by: string,
    label: string,
    markdown = readMarkdown(this.snapshot(doc.id)),
  ) {
    const bytes = textBytes(markdown);
    const revision = { id: crypto.randomUUID(), by, created: Date.now(), label, bytes };
    check(
      doc.revisions.length < 30,
      409,
      "version_limit",
      "请先清理部分版本，每篇最多保留 30 个版本",
    );
    this.kv.put("revision:" + doc.id + ":" + revision.id, markdown);
    doc.revisions.unshift(revision);
    doc.lastCheckpoint = revision.created;
  }
  restore(id: string, revision: string, by: string) {
    return this.modify(id, (doc) => {
      const markdown = this.revision(id, revision);
      this.checkpoint(doc, by, "恢复前的版本");
      const snapshot = seed(markdown);
      doc.contentBytes = snapshot.byteLength;
      doc.epoch++;
      this.kv.put("body:" + id, snapshot);
    });
  }
  updateDocument(record: RecordData, actor: AccessActor, encoded: string) {
    const due = (doc: RecordData) =>
      Date.now() - doc.lastCheckpoint > 600_000 && doc.revisions.length < 12;
    const merged = mergeDocument(this.snapshot(record.id), encoded, due(record));
    if (!merged) return record;
    const { next, previous } = merged;
    return this.modify(record.id, (doc) => {
      // Recheck against the transaction's record. If the interval elapsed during
      // the merge, checkpoint's default still reads the unmodified stored body.
      if (due(doc) && this.used + next.byteLength + 64 < QUOTA) {
        this.checkpoint(doc, actor.name, "自动保存", previous);
      }
      this.kv.put("body:" + doc.id, next);
      doc.contentBytes = next.byteLength;
    });
  }
  star(id: string, starred: boolean) {
    const record = this.load(id);
    if (starred) this.kv.put("star:" + id, true);
    else this.kv.delete("star:" + id);
    this.kv.put("index:" + id, this.entry(record, record.owner));
  }
  erase(doc: RecordData) {
    this.storage.transactionSync(() => {
      allowed(doc.trashed);
      if (doc.kind === "vault") this.removeBlob(doc.id, "vault", doc.contentBytes);
      for (const asset of doc.assets) this.removeBlob(doc.id, asset.id, asset.bytes);
      for (const revision of doc.revisions)
        this.kv.delete("revision:" + doc.id + ":" + revision.id);
      for (const prefix of ["body:", "star:", "record:", "index:"]) this.kv.delete(prefix + doc.id);
      this.kv.put("usage", this.used - doc.bytes);
      this.kv.put("count", (this.kv.get<number>("count") ?? 1) - 1);
    });
  }
}
