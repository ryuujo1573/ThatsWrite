import type {
  DurableObjectState,
  WebSocket as Socket,
  WebSocketPair as Pair,
} from "@cloudflare/workers-types";
import type { ClientMessage, ServerMessage, Peer } from "../shared/protocol.js";
import { toBase64 } from "../shared/encoding.js";
import { allowed, check, failure, Fault, type Env, type Principal } from "./common.js";
import { parseCursor } from "./crdt.js";
import type { Documents, RecordData } from "./storage.js";
import { readSession } from "./sessions.js";

type Connection = {
  actor: Principal;
  id: string;
  epoch: number;
  peer: Peer;
  window: number;
  messages: number;
  updates: number;
  lease: number;
};
function send(ws: Socket, value: ServerMessage) {
  if (ws.readyState === 1) ws.send(JSON.stringify(value));
}
function reject(ws: Socket, err: unknown) {
  const { code, message, status } = failure(err);
  send(ws, { type: "error", code, message });
  ws.close(status === 401 ? 4001 : status === 403 ? 4003 : 4009, code);
}
function info(ws: Socket) {
  return ws.deserializeAttachment() as Connection;
}
function revoked() {
  return new Fault(401, "expired", "登录已过期，请重新登录");
}
function peerFor(actor: Principal, existing: Peer[]): Peer {
  // The wire format uses RGB triplets. The browser treats validated values as a color token.
  const colors = ["12786e", "7250bf", "ab4539", "2b65b5", "97651b", "ae3978", "387429", "5854ab"];
  let peer: number;
  do {
    peer = crypto.getRandomValues(new Uint32Array(1))[0]!;
  } while (existing.some((p) => p.peer === peer));
  const color =
    colors.find((value) => !existing.some((p) => p.color === "#" + value)) ??
    colors[peer % colors.length]!;
  return { peer, name: actor.name, color: "#" + color, cursor: null };
}

export class Rooms {
  constructor(
    private ctx: DurableObjectState,
    private db: Documents,
    private env: Env,
  ) {}
  private authorize(doc: RecordData, c: Pick<Connection, "actor" | "id" | "epoch" | "lease">) {
    if (
      c.actor.expiresAt <= Date.now() ||
      c.lease <= Date.now() ||
      this.db.kv.get("revoked:" + c.actor.sid)
    )
      throw revoked();
    allowed(!doc.trashed && doc.kind === "markdown" && doc.id === c.id);
    const can = this.db.can(doc, c.actor.id);
    allowed(can.read);
    check(doc.epoch === c.epoch, 409, "new_epoch", "文档已恢复到其他版本，请重新打开");
    return can;
  }
  private peers(doc: RecordData, each: (socket: Socket, c: Connection) => void, except?: Socket) {
    for (const socket of this.ctx.getWebSockets(doc.id)) {
      if (socket === except || socket.readyState !== 1) continue;
      const c = info(socket);
      try {
        this.authorize(doc, c);
        each(socket, c);
      } catch (err) {
        reject(socket, err);
      }
    }
  }
  private broadcast(doc: RecordData, value: ServerMessage, except?: Socket) {
    // Check each recipient's lease, but encode even a large update only once.
    let payload: string | undefined;
    this.peers(
      doc,
      (ws) => {
        ws.send((payload ??= JSON.stringify(value)));
      },
      except,
    );
  }
  // The room orders these markers after all corresponding content deltas.
  // HTTP metadata alone must never advance the version shown to the editor.
  changed(doc: RecordData) {
    this.broadcast(doc, { type: "changed", version: doc.version });
  }
  revoke(sid: string, expiresAt: number) {
    const now = Date.now();
    for (const [key, expiry] of this.db.kv.list<number>({ prefix: "revoked:" })) {
      if (expiry <= now) this.db.kv.delete(key);
    }
    this.db.kv.put("revoked:" + sid, expiresAt);
    for (const socket of this.ctx.getWebSockets(sid)) reject(socket, revoked());
  }
  join(doc: RecordData, actor: Principal, epoch: number, watchUntil: number) {
    const lease = Math.min(Date.now() + 36_000, watchUntil);
    const rights = this.authorize(doc, { actor, id: doc.id, epoch, lease });
    const peers: Peer[] = [];
    this.peers(doc, (_, c) => peers.push(c.peer));
    check(peers.length < 50, 429, "room_full", "当前文档协作人数已达上限");
    const peer = peerFor(actor, peers);
    const data: Connection = {
      actor,
      id: doc.id,
      epoch,
      peer,
      window: Date.now(),
      messages: 0,
      updates: 0,
      lease,
    };
    const WebSocketPair = (globalThis as unknown as { WebSocketPair: typeof Pair }).WebSocketPair;
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [doc.id, actor.sid]);
    server.serializeAttachment(data);
    send(server, {
      type: "hello",
      self: peer.peer,
      peers: [...peers, peer],
      epoch: doc.epoch,
      version: doc.version,
      edit: rights.edit,
      snapshot: toBase64(this.db.snapshot(doc.id)),
    });
    this.broadcast(doc, { type: "presence", value: peer }, server);
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }
  async message(socket: Socket, raw: string | ArrayBuffer) {
    try {
      const c = info(socket);
      const doc = this.db.load(c.id);
      const can = this.authorize(doc, c);
      check(
        typeof raw === "string" && raw.length <= 4_200_000,
        413,
        "message_limit",
        "协作消息超出限制",
      );
      const now = Date.now();
      if (now - c.window >= 1000) {
        c.window = now;
        c.messages = 0;
        c.updates = 0;
      }
      check(++c.messages <= 60, 429, "rate_limit", "同步过于频繁，请稍后重试");
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw);
      } catch {
        throw new Fault(400, "bad_message", "无法读取同步消息");
      }
      check(msg && typeof msg === "object");
      switch (msg.type) {
        case "ping": {
          // A short lease also cuts off a session if the logout notification was lost.
          socket.serializeAttachment(c);
          const fresh = await readSession(this.env, c.actor.sid, doc.owner);
          if (fresh?.id !== c.actor.id || !fresh.watchUntil || fresh.watchUntil <= Date.now())
            throw revoked();
          const latest = info(socket);
          this.authorize(this.db.load(c.id), latest);
          latest.lease = Math.min(Date.now() + 36_000, fresh.watchUntil, fresh.expiresAt);
          socket.serializeAttachment(latest);
          send(socket, { type: "pong" });
          return;
        }
        case "cursor":
          check(raw.length < 2048);
          c.peer.cursor = parseCursor(msg.cursor);
          this.broadcast(doc, { type: "presence", value: c.peer }, socket);
          break;
        case "update": {
          allowed(can.edit);
          check(++c.updates <= 24, 429, "rate_limit", "写入过于频繁，请稍后重试");
          check(Number.isSafeInteger(msg.seq) && msg.seq >= 0);
          const updated = this.db.updateDocument(doc, c.actor, msg.update);
          if (doc.version !== updated.version) {
            this.broadcast(
              updated,
              { type: "update", update: msg.update, version: updated.version },
              socket,
            );
          }
          send(socket, { type: "ack", seq: msg.seq, version: updated.version });
          break;
        }
        default:
          throw new Fault(400, "bad_message", "不支持的同步消息");
      }
      socket.serializeAttachment(c);
    } catch (err) {
      reject(socket, err);
    }
  }
  left(socket: Socket) {
    const c = info(socket);
    const record = this.db.kv.get<RecordData>("record:" + c.id);
    if (record) this.broadcast(record, { type: "leave", peer: c.peer.peer }, socket);
  }
}
