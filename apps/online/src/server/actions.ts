import { MAX_ARCHIVE, type Asset, type Entry } from "../shared/model.js";
import { textBytes } from "../shared/encoding.js";
import { hasPasskey } from "../vault/crypto.js";
import { allowed, check, cleanLabel, Fault, found, type Principal } from "./common.js";
import { readMarkdown } from "./crdt.js";
import type { Documents, RecordData } from "./storage.js";

export function verifyArchive(body: Record<string, unknown>) {
  const { envelope, version } = body;
  check(typeof version === "number" && Number.isSafeInteger(version) && version >= 0);
  check(typeof envelope === "string" && Object.keys(body).length === 2);
  check(textBytes(envelope) <= MAX_ARCHIVE, 413, "archive_limit", "单个高密归档不能超过 16 MB");
  try {
    hasPasskey(envelope);
    const value = JSON.parse(envelope);
    const payload: string = value.payload.ciphertext;
    check(!/[^A-Za-z0-9_-]/.test(payload));
    // Only the trailing group can have an impossible length or non-zero padding bits.
    // Do not materialize another entire archive on a memory-constrained Worker.
    const tail = payload
      .slice(payload.length - (payload.length % 4))
      .replaceAll("-", "+")
      .replaceAll("_", "/");
    check(tail.length !== 1 && btoa(atob(tail)).replace(/=+$/, "") === tail);
  } catch {
    throw new Fault(400, "invalid_archive", "无法识别高密归档格式");
  }
  return { envelope, version };
}
export function attachment(req: Request, data: Uint8Array): Asset {
  check(data.length > 0);
  let name: string;
  try {
    name = cleanLabel(decodeURIComponent(req.headers.get("X-Name") ?? ""));
  } catch {
    throw new Fault(400, "filename", "请使用 128 字符以内的文件名");
  }
  check(!/[/\\]/.test(name) && name !== "." && name !== "..");
  // Only inert bitmap formats may be viewed in place, and only after a matching signature.
  const starts = (signature: number[]) => signature.every((v, i) => data[i] === v);
  const image = starts([137, 80, 78, 71, 13, 10, 26, 10])
    ? "image/png"
    : starts([255, 216, 255])
      ? "image/jpeg"
      : starts([71, 73, 70, 56])
        ? "image/gif"
        : starts([82, 73, 70, 70]) &&
            data[8] === 87 &&
            data[9] === 69 &&
            data[10] === 66 &&
            data[11] === 80
          ? "image/webp"
          : null;
  const mediaType =
    image && image === req.headers.get("Content-Type") ? image : "application/octet-stream";
  return { id: crypto.randomUUID(), name, mediaType, bytes: data.length };
}
function download(
  data: Uint8Array<ArrayBuffer> | string,
  name: string,
  mediaType: string,
  inline = false,
) {
  return new Response(data, {
    headers: {
      "Content-Type": mediaType,
      "Content-Disposition":
        (inline ? "inline" : "attachment") +
        "; filename*=UTF-8''" +
        encodeURIComponent(name).replaceAll("'", "%27"),
      "X-Content-Type-Options": "nosniff",
    },
  });
}
export function retrieve(
  db: Documents,
  doc: RecordData,
  user: string,
  route: string,
  part?: string,
  inline = false,
) {
  const can = db.can(doc, user);
  allowed(can.read);
  found(!doc.trashed);
  if (route === "summary") {
    return Response.json({ ...db.entry(doc, user), assets: doc.assets });
  }
  if (doc.kind === "vault") {
    allowed(user === doc.owner);
    found(route === "vault");
    return Response.json({ ...db.entry(doc, user), envelope: db.archive(doc) });
  }
  if (!route || route === "metadata") return Response.json(db.read(doc, user, !!route));
  if (route === "export") {
    allowed(can.export);
    return download(
      readMarkdown(db.snapshot(doc.id)),
      doc.title + ".md",
      "text/markdown; charset=utf-8",
    );
  }
  if (route === "revisions" && part) {
    allowed(can.history);
    return Response.json({ markdown: db.revision(doc.id, part) });
  }
  found(route === "assets" && part);
  const asset = doc.assets.find((a) => a.id === part);
  found(asset);
  if (inline) allowed(asset.mediaType.startsWith("image/"));
  else allowed(can.download);
  return download(db.readBlob(doc.id, asset.id, asset.bytes), asset.name, asset.mediaType, inline);
}

function comment(
  doc: RecordData,
  actor: Principal,
  body: Record<string, unknown>,
  manage: boolean,
) {
  if (body.type === "post") {
    check(doc.notes.length < 300, 409, "comments", "单篇最多保留 300 条评论");
    const { message, parent, quote } = body;
    check(typeof message === "string" && !!message.trim() && message.length <= 2000);
    check(quote == null || (typeof quote === "string" && quote.length <= 500));
    check(
      parent == null ||
        (typeof parent === "string" &&
          doc.notes.some((n) => n.id === parent && !n.parent && !n.resolved)),
    );
    doc.notes.push({
      id: crypto.randomUUID(),
      parent: parent ?? null,
      author: { id: actor.id, name: actor.name },
      created: Date.now(),
      message: message.trim(),
      quote: parent ? "" : (quote ?? ""),
      resolved: false,
    });
  } else {
    const note = doc.notes.find((n) => n.id === body.id);
    found(note);
    allowed(note.author.id === actor.id || manage);
    if (body.type === "resolve") {
      check(!note.parent && typeof body.resolved === "boolean");
      note.resolved = body.resolved;
    } else {
      check(body.type === "delete");
      check(
        manage || !doc.notes.some((n) => n.parent === note.id && n.author.id !== actor.id),
        403,
        "replies",
        "此讨论已有他人回复，请改为标记已解决",
      );
      doc.notes = doc.notes.filter((n) => n !== note && n.parent !== note.id);
    }
  }
}
export function mutate(
  db: Documents,
  record: RecordData,
  actor: Principal,
  route: string,
  body: Record<string, unknown>,
): Entry | null {
  const { id, owner } = record;
  const can = db.can(record, actor.id);
  allowed(can.read);
  if (route === "trash") {
    allowed(actor.id === owner);
    check(typeof body.trashed === "boolean" && body.trashed !== record.trashed);
    const updated = db.modify(id, (doc) => {
      doc.trashed = !doc.trashed;
      doc.epoch++;
      if (doc.trashed) {
        // Restoring a document must not reactivate old invitations or members.
        doc.access.members = [];
        doc.access.requests = [];
        doc.access.links = [];
      }
    });
    return db.entry(updated, owner);
  }
  if (route === "delete") {
    allowed(actor.id === owner && record.trashed);
    check(body.version === record.version, 409, "conflict", "文档已更新，请刷新再试");
    db.erase(record);
    return null;
  }
  found(!record.trashed);
  if (route === "star") {
    allowed(actor.id === owner);
    check(typeof body.starred === "boolean");
    db.star(id, body.starred);
    return db.entry(record, owner);
  }
  found(record.kind === "markdown");
  switch (route) {
    case "rename": {
      allowed(can.edit);
      check(record.title === body.previous, 409, "conflict", "标题已被修改，请刷新再试");
      db.modify(id, (doc) => {
        doc.title = cleanLabel(body.title);
      });
      break;
    }
    case "notes":
      allowed(can.comment);
      db.modify(
        id,
        (doc) => comment(doc, actor, body, can.manageMembers || actor.id === owner),
        false,
      );
      break;
    case "revisions":
      allowed(can.history && can.edit);
      if (body.type === "save") {
        db.modify(
          id,
          (doc) => {
            check(
              body.version === doc.version,
              409,
              "conflict",
              "正文已更新，请确认当前内容后重新保存版本",
            );
            db.checkpoint(doc, actor.name, cleanLabel(body.label, 64));
          },
          false,
        );
      } else {
        allowed(actor.id === owner);
        check(typeof body.id === "string");
        const revision = body.id;
        if (body.type === "restore") {
          check(
            body.version === record.version,
            409,
            "conflict",
            "此版本之后有人继续编辑，请刷新后确认恢复",
          );
          db.restore(id, revision, actor.name);
        } else {
          check(body.type === "delete");
          db.modify(id, (doc) => db.dropRevision(doc, revision), false);
        }
      }
      break;
    case "remove-asset":
      allowed(actor.id === owner);
      check(typeof body.id === "string");
      db.dropAsset(id, body.id);
      break;
    default:
      throw new Fault(404, "not_found", "未知操作");
  }
  return db.entry(db.load(id), actor.id);
}
