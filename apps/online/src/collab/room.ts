import { createEncoder, toUint8Array, writeVarString, writeVarUint } from "lib0/encoding";
import { Awareness, applyAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import * as Y from "yjs";
import { textBytes, toBase64 } from "../shared/encoding.js";
import { docPath, MAX_MARKDOWN, MAX_SNAPSHOT, type DocData } from "../shared/model.js";
import type { ClientMessage, Peer, ServerMessage } from "../shared/protocol.js";
import { decodeUpdate, invalid, MAX_PACKET, parseMessage, readCursor } from "./wire.js";

type Status = "connecting" | "synced" | "saving" | "offline" | "blocked";
type Timer = ReturnType<typeof setTimeout>;
const remote = Symbol("room");
const SOLO_WINDOW = 1_550;
const LIVE_WINDOW = 150;
const offline = "连接已中断，正在尝试重连";
const permanent = new Map([
  [4001, "登录已失效，请重新登录"],
  [4003, "文档访问权限已变更，请重新打开文档"],
  [4009, "文档已恢复到其他版本，请重新打开文档"],
]);

// Validate against an isolated server replica before a remote delta can
// reach the editor. Rich-text attributes and embeds have no Markdown offsets.
function applyChecked(doc: Y.Doc, update: Uint8Array) {
  if (update.byteLength > MAX_SNAPSHOT) throw new Error(invalid);
  for (const struct of Y.decodeUpdate(update).structs) {
    if (!(struct instanceof Y.Item)) continue;
    if (
      struct.parentSub !== null ||
      (typeof struct.parent === "string" && struct.parent !== "markdown") ||
      !(struct.content instanceof Y.ContentString || struct.content instanceof Y.ContentDeleted) ||
      (struct.content instanceof Y.ContentString && struct.content.str.includes("\r"))
    )
      throw new Error(invalid);
  }
  const text = doc.getText("markdown");
  Y.applyUpdate(doc, update, remote);
  if (
    doc.share.size !== 1 ||
    text.length > MAX_MARKDOWN ||
    textBytes(text.toString()) > MAX_MARKDOWN
  )
    throw new Error(invalid);
}

export function createRoom(initial: DocData, onChange: () => void, account?: string): Room {
  return new Room(initial, onChange, account);
}

export class Room {
  readonly doc = new Y.Doc();
  readonly awareness: Awareness;
  status: Status = "connecting";
  peers: Peer[] = [];
  version: number;
  /** Invalidate previously fetched permissions on each handshake or change. */
  metadataGeneration = 0;
  dirty = false;
  error = "";

  private readonly path: string;
  private readonly epoch: number;
  private readonly editable: boolean;
  private readonly listeners = new Set<() => void>();
  private readonly waiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>();
  private ws?: WebSocket;
  private server?: Y.Doc;
  private self?: number;
  private destroyed = false;
  private seq = 0;
  private flight?: { seq: number; bytes: Uint8Array };
  private queue: Uint8Array[] = [];
  private failures = 0;
  private retryTimer?: Timer;
  private watchdog?: Timer;
  private pingTimer?: Timer;
  private ackTimer?: Timer;
  private saveTimer?: Timer;
  private saveDue = 0;
  private cursorTimer?: Timer;
  // null means no visible cursor. undefined forces a replay for a new peer.
  private lastCursor: string | null | undefined = null;
  private clock = 0;

  constructor(
    initial: DocData,
    private readonly onChange: () => void,
    account?: string,
  ) {
    if (
      initial.kind !== "markdown" ||
      initial.trashed ||
      initial.access?.permissions?.read !== true ||
      ![initial.owner, initial.id].every(
        (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id),
      ) ||
      ![initial.epoch, initial.version].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      throw new Error(invalid);
    this.path = docPath(initial) + "/socket?epoch=" + initial.epoch;
    if (account) this.path += "&account=" + encodeURIComponent(account);
    this.epoch = initial.epoch;
    this.version = initial.version;
    this.editable = initial.access.permissions.edit === true;
    applyChecked(this.doc, decodeUpdate(initial.snapshot));
    this.awareness = new Awareness(this.doc);
    this.doc.on("update", this.localUpdate);
    this.awareness.on("change", this.localCursor);
  }

  subscribe = (listener: () => void) => {
    if (!this.destroyed) this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private notify() {
    for (const listener of this.listeners) listener();
  }

  private localUpdate = (bytes: Uint8Array, origin: unknown) => {
    if (origin === remote || this.destroyed) return;
    this.dirty = true;
    if (!this.editable) return this.block(permanent.get(4003)!);
    if (this.server) {
      this.queue.push(bytes);
      this.status = "saving";
      this.schedule();
    }
    this.notify();
  };

  private localCursor = (_change: unknown, origin: unknown) => {
    if (origin === "local") this.scheduleCursor();
  };

  private cursorDelay() {
    const participants = this.peers.length + 1;
    return participants >= 25 ? 200 : participants >= 10 ? 100 : 40;
  }

  private scheduleCursor() {
    if (!this.editable || !this.server || !this.peers.length || this.cursorTimer) return;
    if (this.lastCursor === null && !this.awareness.getLocalState()?.cursor) return;
    this.cursorTimer = setTimeout(() => {
      this.cursorTimer = undefined;
      // Compare the normalized wire payload, not awareness object identity.
      const cursor = readCursor(this.awareness.getLocalState()?.cursor);
      const key = cursor && JSON.stringify(cursor);
      if (key === this.lastCursor) return;
      this.lastCursor = key;
      this.send({ type: "cursor", cursor });
    }, this.cursorDelay());
  }

  private membershipChanged(previousDelay: number, joined: boolean) {
    if (!this.peers.length || previousDelay !== this.cursorDelay()) {
      clearTimeout(this.cursorTimer);
      this.cursorTimer = undefined;
    }
    if (joined) {
      // A late joiner may have seen our old position in hello. This also
      // corrects a stale cursor if we blurred while alone.
      if (this.lastCursor !== null) this.lastCursor = undefined;
      this.schedule(LIVE_WINDOW);
    }
    this.scheduleCursor();
  }

  private flushBeforeLeaving = () => {
    if (!this.ws || !this.dirty || this.waiters.size) return;
    // Sending is best effort. Only an ACK may clear the host's dirty guard.
    void this.flush().catch(() => {
      // disconnect/block already report failure and retain the draft.
    });
  };

  private visibilityChanged = () => {
    if (document.hidden || document.visibilityState === "hidden") this.flushBeforeLeaving();
  };

  connect = () => {
    if (this.destroyed || this.status === "blocked" || this.ws) return;
    clearTimeout(this.retryTimer);
    this.status = "connecting";
    this.error = "";
    let ws: WebSocket;
    try {
      const url = new URL(this.path, window.location.origin);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(url.href);
    } catch {
      this.disconnect();
      return;
    }
    this.ws = ws;
    if (this.editable && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.visibilityChanged);
      window.addEventListener("pagehide", this.flushBeforeLeaving);
      window.addEventListener("beforeunload", this.flushBeforeLeaving);
    }
    this.watchdog = setTimeout(() => this.disconnect(), 20_000);
    // This room owns both handler slots and detaches them together on close.
    Object.assign(ws, {
      // Browsers fire close after error. Keep the close code for permission failures.
      onclose: (event) => {
        if (ws !== this.ws) return;
        const reason = permanent.get(event.code);
        if (reason) this.block(reason);
        else this.disconnect();
      },
      onmessage: (event) => {
        if (ws !== this.ws) return;
        try {
          this.receive(parseMessage(event.data));
        } catch {
          this.block(invalid);
        }
      },
    } satisfies Pick<WebSocket, "onclose" | "onmessage">);
    this.notify();
  };

  retry = () => {
    this.connect();
  };

  private send(message: ClientMessage) {
    const ws = this.ws;
    if (!ws || !this.server) return;
    try {
      if (ws.readyState !== WebSocket.OPEN) return; // onclose owns retry policy
      ws.send(JSON.stringify(message));
    } catch {
      this.disconnect();
    }
  }

  private heartbeat() {
    clearTimeout(this.watchdog);
    clearTimeout(this.pingTimer);
    this.pingTimer = setTimeout(() => {
      this.watchdog = setTimeout(() => this.disconnect(), 12_000);
      this.send({ type: "ping" });
    }, 12_000);
  }

  private receive(message: ServerMessage) {
    if (message.type === "error") return this.block(message.message || "服务器拒绝了同步请求");
    if (message.type === "hello") {
      if (this.server) throw new Error(invalid);
      if (message.epoch !== this.epoch) return this.block(permanent.get(4009)!);
      if (!message.edit && this.editable) return this.block(permanent.get(4003)!);
      if (message.version < this.version) throw new Error(invalid);
      const bytes = decodeUpdate(message.snapshot);
      const server = (this.server = new Y.Doc());
      applyChecked(server, bytes);
      Y.applyUpdate(this.doc, bytes, remote);
      // Include the delete set even when all struct clocks already match.
      // The original frame may have committed just before its ACK was lost.
      if (this.dirty) this.queue = [Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(server))];
      this.version = message.version;
      this.self = message.self;
      this.peers = message.peers.filter((p) => p.peer !== this.self);
      for (const p of this.peers) this.publish(p);
      this.failures = 0;
      this.status = this.dirty ? "saving" : "synced";
      this.heartbeat();
      this.scheduleCursor();
      // Do not impose a solo batching window on an existing offline draft.
      this.schedule(LIVE_WINDOW);
      this.metadataGeneration++;
      this.onChange();
      this.notify();
      return;
    }
    if (!this.server) throw new Error(invalid);
    switch (message.type) {
      case "changed":
        this.version = Math.max(message.version, this.version);
        this.metadataGeneration++;
        this.onChange();
        this.notify();
        return;
      case "pong":
        this.heartbeat();
        // The server sends changes and leave events, not periodic Awareness snapshots.
        for (const p of this.peers) this.publish(p);
        return;
      case "presence": {
        const peer = message.value;
        if (peer.peer === this.self) return;
        const index = this.peers.findIndex((p) => p.peer === peer.peer);
        const previousDelay = this.cursorDelay();
        this.peers = index === -1 ? [...this.peers, peer] : this.peers.with(index, peer);
        this.publish(peer);
        if (index === -1) this.membershipChanged(previousDelay, true);
        break;
      }
      case "leave": {
        const previousDelay = this.cursorDelay();
        this.peers = this.peers.filter((p) => p.peer !== message.peer);
        removeAwarenessStates(this.awareness, [this.clientId(message.peer)], remote);
        this.membershipChanged(previousDelay, false);
        break;
      }
      case "update": {
        const bytes = decodeUpdate(message.update);
        applyChecked(this.server, bytes);
        Y.applyUpdate(this.doc, bytes, remote);
        this.version = Math.max(message.version, this.version);
        break;
      }
      case "ack":
        if (message.seq !== this.flight?.seq) return;
        clearTimeout(this.ackTimer);
        applyChecked(this.server, this.flight.bytes);
        this.flight = undefined;
        this.version = Math.max(message.version, this.version);
        this.dirty = this.queue.length !== 0;
        if (this.dirty) this.schedule();
        else {
          this.status = "synced";
          this.settle();
        }
    }
    this.notify();
  }

  private clientId(peer: number) {
    // Room peer numbers are independent of Y.Doc client IDs.
    return peer === this.awareness.clientID ? peer + 2 ** 32 : peer;
  }

  private publish({ peer, name, color, cursor }: Peer) {
    // One y-protocols Awareness record. Never accept remote clocks, identity
    // overrides or arbitrary state fields from a peer's cursor packet.
    const encoder = createEncoder();
    writeVarUint(encoder, 1);
    writeVarUint(encoder, this.clientId(peer));
    writeVarUint(encoder, ++this.clock);
    writeVarString(encoder, JSON.stringify({ user: { name, color }, cursor }));
    applyAwarenessUpdate(this.awareness, toUint8Array(encoder), remote);
  }

  private schedule(delay = this.peers.length ? LIVE_WINDOW : SOLO_WINDOW) {
    if (!this.server || !this.dirty || this.flight) return;
    if (this.waiters.size) return this.save();
    // Anchor the window to the first edit. A join can shorten it, but
    // subsequent edits and departures must never move the deadline out.
    const due = Date.now() + delay;
    if (this.saveTimer && this.saveDue <= due) return;
    clearTimeout(this.saveTimer);
    this.saveDue = due;
    this.saveTimer = setTimeout(() => this.save(), delay);
  }

  private save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.server || !this.queue.length || this.flight) return;
    const bytes = Y.mergeUpdates(this.queue);
    if (
      4 * Math.ceil(bytes.byteLength / 3) > MAX_PACKET ||
      bytes.byteLength > MAX_SNAPSHOT ||
      textBytes(this.doc.getText("markdown").toString()) > MAX_MARKDOWN
    ) {
      this.block("本次修改过大，无法同步，请先导出本地文档");
      return;
    }
    this.queue = [];
    const seq = ++this.seq;
    this.flight = { seq, bytes };
    this.ackTimer = setTimeout(() => this.disconnect(), 20_000);
    this.send({ type: "update", seq, update: toBase64(bytes) });
  }

  flush = async (): Promise<void> => {
    if (this.destroyed || this.status === "blocked") throw new Error(this.error || "文档已关闭");
    if (!this.dirty) return;
    if (!this.ws) throw new Error(this.error || "尚未连接文档");
    return new Promise<void>((resolve, reject) => {
      this.waiters.add({ resolve, reject });
      this.save();
    });
  };

  private settle(error?: string) {
    for (const waiter of this.waiters) {
      if (error) waiter.reject(new Error(error));
      else waiter.resolve();
    }
    this.waiters.clear();
  }

  private close() {
    if (this.editable && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.visibilityChanged);
      window.removeEventListener("pagehide", this.flushBeforeLeaving);
      window.removeEventListener("beforeunload", this.flushBeforeLeaving);
    }
    for (const timer of [
      this.retryTimer,
      this.watchdog,
      this.pingTimer,
      this.ackTimer,
      this.saveTimer,
      this.cursorTimer,
    ])
      clearTimeout(timer);
    this.saveTimer = this.cursorTimer = undefined;
    this.lastCursor = null;
    const ws = this.ws;
    this.ws = undefined;
    if (ws) {
      Object.assign(ws, { onclose: null, onmessage: null });
      ws.close();
    }
    this.server?.destroy();
    this.server = this.flight = this.self = undefined;
    this.queue = []; // dirty state lives in doc, including all unacknowledged operations
    removeAwarenessStates(
      this.awareness,
      this.peers.map((p) => this.clientId(p.peer)),
      remote,
    );
    this.peers = [];
    this.settle(this.error);
  }

  private disconnect() {
    this.status = "offline";
    this.error = offline;
    this.close();
    const delay = Math.min(30_000, 500 * 2 ** this.failures++) * (1 + Math.random() * 0.2);
    this.retryTimer = setTimeout(this.connect, delay);
    this.notify();
  }

  private block(reason: string) {
    this.status = "blocked";
    this.error = reason;
    this.close();
    this.notify();
  }

  destroy = () => {
    if (this.destroyed) return;
    this.destroyed = true;
    this.error = "文档已关闭";
    this.listeners.clear();
    this.doc.off("update", this.localUpdate);
    this.awareness.off("change", this.localCursor);
    this.close();
    this.doc.destroy();
  };
}
