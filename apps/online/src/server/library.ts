import type { DurableObjectState, WebSocket as Socket } from "@cloudflare/workers-types";
import { MAX_ARCHIVE, MAX_ATTACHMENT, MAX_MARKDOWN, type DocRef } from "../shared/model.js";
import {
  accountId,
  allowed,
  bytes,
  check,
  errorResponse,
  found,
  json,
  uuid,
  type Env,
  type Principal,
} from "./common.js";
import { accessEpoch, changeAccess, listing, remember, scope, summaries } from "./directory.js";
import { Deliveries } from "./deliveries.js";
import { attachment, mutate, retrieve, verifyArchive } from "./actions.js";
import { Documents } from "./storage.js";
import { Rooms } from "./sockets.js";

export class Library {
  private db: Documents;
  private deliveries: Deliveries;
  private rooms: Rooms;
  constructor(
    ctx: DurableObjectState,
    private env: Env,
  ) {
    this.db = new Documents(ctx.storage);
    this.deliveries = new Deliveries(this.db, env, ctx.storage);
    this.rooms = new Rooms(ctx, this.db, env);
  }
  async alarm() {
    await this.deliveries.retry(true);
  }
  webSocketMessage(socket: Socket, data: string | ArrayBuffer) {
    return this.rooms.message(socket, data);
  }
  webSocketClose(socket: Socket, code: number, reason: string) {
    try {
      this.rooms.left(socket);
    } finally {
      // Hibernatable sockets require a reply even with automatic close enabled.
      // 1006 means there was no peer close frame to acknowledge.
      if (socket.readyState === 2 && code !== 1006) {
        if (code >= 1000 && code < 5000 && ![1004, 1005, 1015].includes(code)) {
          socket.close(code, reason);
        } else socket.close();
      }
    }
  }
  webSocketError(socket: Socket) {
    this.rooms.left(socket);
  }
  async fetch(req: Request) {
    try {
      return await this.route(req);
    } catch (err) {
      return errorResponse(err);
    }
  }
  private async route(req: Request) {
    const url = new URL(req.url);
    const path = url.pathname;
    const { db, rooms } = this;
    const post = req.method === "POST";
    // Private, binding-only service operations. The public worker only forwards
    // /library, /documents, and /documents/<uuid>/... with fresh identity headers.
    if (post) {
      switch (path) {
        case "/profile":
          db.kv.put("profile", await req.json());
          return Response.json(true);
        case "/lookup":
          return Response.json(db.kv.get("profile") ?? null);
        case "/remember":
          remember(db, (await req.json()) as DocRef);
          return Response.json(true);
        case "/summaries": {
          const { actorId, ids } = (await req.json()) as { actorId: string; ids: string[] };
          return Response.json(summaries(db, actorId, ids));
        }
        case "/revoke": {
          const { sid, expiresAt } = (await req.json()) as Principal;
          rooms.revoke(sid, expiresAt);
          return Response.json(true);
        }
      }
    }
    const actor = JSON.parse(decodeURIComponent(req.headers.get("X-Actor") ?? "null")) as Principal;
    const owner = req.headers.get("X-Owner");
    const verify = () =>
      allowed(actor && actor.expiresAt > Date.now() && !db.kv.get("revoked:" + actor.sid));
    verify();
    check(owner && accountId.test(owner));
    if (path === "/library" && !post) {
      allowed(actor.id === owner);
      return Response.json(await listing(db, this.env, actor, url.searchParams, this.deliveries));
    }
    if (path === "/documents" && post) {
      allowed(actor.id === owner);
      const { title, markdown } = await json(req, MAX_MARKDOWN * 6 + 2048);
      verify();
      check(typeof title === "string" && typeof markdown === "string");
      const created = db.create(actor, crypto.randomUUID(), title, markdown, "markdown");
      return Response.json(db.entry(created, owner), { status: 201 });
    }
    const [, prefix, id, route = "", part, inline, ...extra] = path.split("/");
    found(prefix === "documents" && id && uuid.test(id) && !extra.length);
    if (part !== undefined)
      found((route === "assets" || route === "revisions") && uuid.test(part) && !post);
    if (inline !== undefined) found(route === "assets" && inline === "inline");
    if (!post) {
      if (route === "access") return Response.json({ access: scope(db, id, actor.id) });
      const record = db.load(id);
      if (route === "socket") {
        check(req.headers.get("Upgrade")?.toLowerCase() === "websocket", 426);
        const watchUntil = Number(req.headers.get("X-Watch-Until"));
        check(
          Number.isSafeInteger(watchUntil) && watchUntil > Date.now(),
          401,
          "expired",
          "请重新连接文档",
        );
        return rooms.join(record, actor, Number(url.searchParams.get("epoch")), watchUntil);
      }
      return retrieve(db, record, actor.id, route, part, !!inline);
    }
    if (route === "vault") {
      allowed(owner === actor.id);
      const { envelope, version } = verifyArchive(await json(req, MAX_ARCHIVE + 1024));
      verify();
      if (!version)
        return Response.json(db.entry(db.create(actor, id, "", envelope, "vault"), owner), {
          status: 201,
        });
      const record = db.load(id);
      found(record.kind === "vault" && !record.trashed);
      return Response.json(db.entry(db.replaceVault(record, version, envelope), owner));
    }
    if (route === "assets") {
      const before = db.load(id);
      allowed(before.kind === "markdown" && !before.trashed && db.can(before, actor.id).edit);
      const data = await bytes(req, MAX_ATTACHMENT);
      verify();
      const record = db.load(id);
      allowed(record.kind === "markdown" && !record.trashed && db.can(record, actor.id).edit);
      check(before.epoch === record.epoch, 409, "conflict", "文档已恢复到其他版本，请重新上传");
      const file = attachment(req, data);
      rooms.changed(db.addAsset(id, file, data));
      return Response.json(file, { status: 201 });
    }
    if (route === "access") {
      const epoch = accessEpoch(db, id);
      const body = await json(req);
      verify();
      return Response.json(
        await changeAccess(db, this.env, id, epoch, actor, body, this.deliveries, (doc) =>
          rooms.changed(doc),
        ),
      );
    }
    const body = await json(req);
    verify();
    const result = mutate(db, db.load(id), actor, route, body);
    if (result && route !== "star") rooms.changed(db.load(id));
    return Response.json(result);
  }
}
