import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { initialAccess, publicAccess } from "../shared/access.js";
import { fromBase64, toBase64 } from "../shared/encoding.js";
import type { DocData } from "../shared/model.js";
import type { ClientMessage, Peer, ServerMessage } from "../shared/protocol.js";
import { createRoom, type Room } from "./room.js";

class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 1;
  sent: ClientMessage[] = [];
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  constructor(readonly url: string) {
    Socket.all.push(this);
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  emit(message: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  close(code = 1000) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  update(index = 0) {
    const frame = this.sent.filter((m) => m.type === "update")[index];
    if (!frame) throw new Error("Expected update");
    return frame;
  }
}

const peer: Peer = { peer: 9, name: "Alex", color: "#457788", cursor: null };
const other: Peer = { ...peer, peer: 7, name: "Casey" };
function cursorAt(clock: number) {
  const point = { tname: "markdown", item: { client: 1, clock }, assoc: 0 } as const;
  return { anchor: point, head: point };
}
const snapshot = (doc: Y.Doc) => toBase64(Y.encodeStateAsUpdate(doc));
let doc: Y.Doc;
let initial: DocData;
let room: Room;
const changed = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  Socket.all = [];
  changed.mockClear();
  doc = new Y.Doc();
  doc.getText("markdown").insert(0, "abc");
  initial = {
    id: "test",
    owner: "owner",
    kind: "markdown",
    title: "Page",
    trashed: false,
    version: 1,
    updated: 0,
    bytes: 3,
    role: "owner",
    requests: 0,
    starred: false,
    epoch: 2,
    snapshot: snapshot(doc),
    access: publicAccess(initialAccess("owner"), "owner", 1),
    assets: [],
    notes: [],
    revisions: [],
  };
  room = createRoom(initial, changed);
});

afterEach(() => {
  room.destroy();
  doc.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function hello(options: Partial<Extract<ServerMessage, { type: "hello" }>> = {}) {
  room.connect();
  const socket = Socket.all.at(-1)!;
  socket.emit({
    type: "hello",
    self: 9,
    version: 1,
    epoch: 2,
    snapshot: snapshot(doc),
    edit: true,
    peers: [peer],
    ...options,
  });
  return socket;
}

const local = () => room.doc.getText("markdown");
const server = () => doc.getText("markdown");

describe("Markdown room", () => {
  it("loads before connecting, observes metadata separately and never echoes server updates", () => {
    expect(Socket.all).toHaveLength(0);
    expect(local().toString()).toBe("abc");
    const listener = vi.fn();
    const unsubscribe = room.subscribe(listener);
    const ws = hello();
    room.connect();
    expect(Socket.all).toHaveLength(1);
    expect(ws.url).toBe(
      "ws://" + location.host + "/api/libraries/owner/documents/test/socket?epoch=2",
    );
    expect(room.status).toBe("synced");
    expect(room.peers).toEqual([]);
    expect(listener).toHaveBeenCalled();
    unsubscribe();
    listener.mockClear();
    server().insert(0, "!");
    ws.emit({ type: "update", version: 2, update: snapshot(doc) });
    ws.emit({ type: "update", version: 2, update: snapshot(doc) });
    expect(local().toString()).toBe("!abc");
    expect(room.version).toBe(2);
    expect(room.dirty).toBe(false);
    vi.advanceTimersByTime(500);
    expect(ws.sent).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
    expect(changed).toHaveBeenCalledOnce();
    expect(room.metadataGeneration).toBe(1);
    ws.emit({ type: "changed", version: 3 });
    expect(changed).toHaveBeenCalledTimes(2);
    expect(room.version).toBe(3);
    expect(room.metadataGeneration).toBe(2);
  });

  it.each([
    { participants: 1, delay: 1550, peers: [peer] },
    { participants: 2, delay: 150, peers: [peer, other] },
  ])(
    "batches for $delay ms with $participants participant(s) and flushes through the final ACK",
    async ({ delay, peers }) => {
      const ws = hello({ peers });
      local().insert(0, "1");
      expect(room).toMatchObject({ dirty: true, status: "saving" });
      vi.advanceTimersByTime(delay - 1);
      local().insert(1, "2");
      expect(ws.sent).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(ws.sent).toHaveLength(1);
      const first = ws.update();
      Y.applyUpdate(doc, fromBase64(first.update));
      expect(server().toString()).toBe("12abc");
      expect(room.status).toBe("saving");
      ws.emit({ type: "ack", version: 20, seq: 999 });
      expect(room.version).toBe(1);
      expect(room).toMatchObject({ dirty: true, status: "saving" });
      local().delete(2, 1);
      const saved = vi.fn();
      const done = room.flush().then(saved);
      ws.emit({ type: "ack", version: 2, seq: first.seq });
      vi.advanceTimersByTime(1);
      expect(saved).not.toHaveBeenCalled();
      expect(room.dirty).toBe(true);
      const second = ws.update(1);
      Y.applyUpdate(doc, fromBase64(second.update));
      expect(server().toString()).toBe("12bc");
      ws.emit({ type: "ack", version: 3, seq: second.seq });
      await done;
      expect(room.status).toBe("synced");
      expect(room.dirty).toBe(false);
      expect(room.version).toBe(3);
    },
  );

  it("accelerates a queued solo edit on join without delaying the deadline on leave", () => {
    const ws = hello();
    local().insert(0, "1");
    vi.advanceTimersByTime(300);
    ws.emit({ type: "presence", value: other });
    vi.advanceTimersByTime(100);
    ws.emit({ type: "presence", value: { ...other, cursor: cursorAt(1) } });
    ws.emit({ type: "leave", peer: other.peer });
    vi.advanceTimersByTime(49);
    expect(ws.sent).toEqual([]);
    vi.advanceTimersByTime(1);
    ws.emit({ type: "ack", version: 2, seq: ws.update().seq });
    local().insert(1, "2");
    vi.advanceTimersByTime(1549);
    expect(ws.sent).toHaveLength(1);
    ws.emit({ type: "presence", value: other });
    vi.advanceTimersByTime(1);
    expect(ws.sent).toHaveLength(2);
    expect(room.status).toBe("saving");
  });

  it("flushes a solo edit immediately and does not claim sync or duplicate the frame before ACK", async () => {
    const ws = hello();
    local().insert(0, "draft");
    const done = Promise.all([room.flush(), room.flush()]);
    expect(ws.sent).toHaveLength(1);
    expect(room).toMatchObject({ dirty: true, status: "saving" });
    vi.advanceTimersByTime(1550);
    expect(ws.sent).toHaveLength(1);
    ws.emit({ type: "ack", seq: ws.update().seq, version: 2 });
    await done;
    expect(room).toMatchObject({ dirty: false, status: "synced" });
  });

  it.each(["pagehide", "beforeunload", "visibilitychange"])(
    "best-effort flush on %s preserves the dirty guard and drains in-flight edits",
    (event) => {
      const ws = hello();
      local().insert(0, "first");
      const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(ws.sent).toEqual([]);
      hidden.mockReturnValue(true);
      const target = event === "visibilitychange" ? document : window;
      target.dispatchEvent(new Event(event));
      expect(ws.sent).toHaveLength(1);
      local().insert(0, "next");
      window.dispatchEvent(new Event("pagehide"));
      expect(ws.sent).toHaveLength(1);
      ws.emit({ type: "ack", seq: ws.update().seq, version: 2 });
      expect(ws.sent).toHaveLength(2);
      expect(room).toMatchObject({ dirty: true, status: "saving" });
      ws.emit({ type: "ack", seq: ws.update(1).seq, version: 3 });
      expect(room).toMatchObject({ dirty: false, status: "synced" });
    },
  );

  it("recomputes unsent solo changes after disconnect and restores the normal window after ACK", () => {
    const ws = hello();
    local().insert(3, "!");
    vi.advanceTimersByTime(600);
    ws.close(1006);
    expect(room.dirty).toBe(true);
    server().insert(0, "peer");
    local().insert(4, "?");
    const retry = hello({ version: 2 });
    vi.advanceTimersByTime(149);
    expect(retry.sent).toEqual([]);
    vi.advanceTimersByTime(1);
    const sent = retry.update();
    Y.applyUpdate(doc, fromBase64(sent.update));
    expect(server().toString()).toBe("peerabc!?");
    expect(room.status).toBe("saving");
    retry.emit({ type: "ack", seq: sent.seq, version: 3 });
    local().insert(0, "*");
    vi.advanceTimersByTime(1549);
    expect(retry.sent).toHaveLength(1);
    expect(ws.sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(retry.sent).toHaveLength(2);
  });

  it.each([
    [2, 30],
    [5, 36],
  ])("simulates one minute of solo typing at %i edits/sec with 80 ms ACKs", (hz, expected) => {
    const ws = hello();
    const send = ws.send.bind(ws);
    vi.spyOn(ws, "send").mockImplementation((raw) => {
      send(raw);
      const frame = ws.sent.at(-1)!;
      setTimeout(() => {
        if (frame.type === "ping") ws.emit({ type: "pong" });
        else if (frame.type === "update") {
          Y.applyUpdate(doc, fromBase64(frame.update));
          ws.emit({ type: "ack", seq: frame.seq, version: frame.seq + 1 });
        }
      }, 80);
    });
    for (let i = 0; i < 60 * hz; i++) {
      local().insert(local().length, "z");
      vi.advanceTimersByTime(1000 / hz);
    }
    vi.advanceTimersByTime(3000);
    expect(ws.sent.filter((frame) => frame.type === "update")).toHaveLength(expected);
    expect(server().toString()).toBe("abc" + "z".repeat(60 * hz));
    expect(snapshot(doc)).toBe(snapshot(room.doc));
    expect(room).toMatchObject({ dirty: false, status: "synced" });
  });

  it.each([true, false])(
    "reconciles lost ACK and concurrent offline changes (committed %s)",
    async (committed) => {
      const ws = hello();
      local().insert(3, "X");
      const done = room.flush();
      const lateMessage = ws.onmessage!;
      const lateClose = ws.onclose!;
      if (committed) Y.applyUpdate(doc, fromBase64(ws.update().update));
      ws.close(1006);
      await expect(done).rejects.toThrow();
      expect(room.status).toBe("offline");
      local().delete(0, 1);
      server().insert(1, "Y");
      vi.advanceTimersByTime(610);
      expect(Socket.all).toHaveLength(2);
      const retry = hello({ version: 3 });
      lateMessage({ data: JSON.stringify({ type: "ack", seq: ws.update().seq, version: 10 }) });
      lateClose({ code: 4003 });
      expect(room.status).toBe("saving");
      const pending = room.flush();
      const frame = retry.update();
      Y.applyUpdate(doc, fromBase64(frame.update));
      expect(server().toString()).toBe("YbcX");
      expect(local().toString()).toBe("YbcX");
      retry.emit({ type: "ack", seq: frame.seq, version: 4 });
      await pending;
      expect(room.dirty).toBe(false);
    },
  );

  it("sends offline deletions even with equal state vectors", () => {
    local().delete(1, 1);
    expect(Y.encodeStateVector(room.doc)).toEqual(Y.encodeStateVector(doc));
    const ws = hello();
    vi.advanceTimersByTime(150);
    Y.applyUpdate(doc, fromBase64(ws.update().update));
    expect(server().toString()).toBe("ac");
  });

  it("accepts remote changes as a viewer but never submits local text or cursor data", () => {
    room.destroy();
    initial.access.permissions.edit = false;
    room = createRoom(initial, changed);
    const ws = hello({ edit: false });
    server().insert(0, "remote");
    ws.emit({ type: "update", update: snapshot(doc), version: 2 });
    expect(local().toString()).toBe("remoteabc");
    room.awareness.setLocalStateField("cursor", null);
    vi.advanceTimersByTime(100);
    local().insert(0, "local");
    vi.advanceTimersByTime(150);
    expect(room.status).toBe("blocked");
    expect(ws.sent).toEqual([]);
  });

  it("flushes edits made while waiting for hello and detects an unresponsive connection", async () => {
    room.connect();
    local().insert(0, "draft");
    const done = room.flush();
    vi.advanceTimersByTime(10_000);
    expect(Socket.all[0]?.sent).toHaveLength(0);
    const ws = hello();
    vi.advanceTimersByTime(1);
    ws.emit({ type: "ack", seq: ws.update().seq, version: 2 });
    await done;
    vi.advanceTimersByTime(12_000);
    expect(ws.sent.at(-1)?.type).toBe("ping");
    ws.emit({ type: "pong" });
    vi.advanceTimersByTime(12_000);
    expect(room.status).toBe("synced");
    vi.advanceTimersByTime(12_000);
    expect(room.status).toBe("offline");
  });

  it("publishes validated peer presence and sends only cursor coordinates", () => {
    const ws = hello({ peers: [peer, other] });
    expect(room.peers).toEqual([other]);
    const point = { tname: "markdown", assoc: 0 } as const;
    const cursor = { anchor: point, head: point };
    ws.emit({ type: "presence", value: { ...other, cursor } });
    expect(room.awareness.getStates().get(7)?.cursor).toEqual(cursor);
    room.awareness.setLocalState({
      user: { name: "untrusted" },
      cursor: { ...cursor, head: { ...point, name: "ignored" } },
    });
    vi.advanceTimersByTime(40);
    expect(ws.sent).toEqual([{ type: "cursor", cursor }]);
    ws.emit({ type: "leave", peer: 7 });
    expect(room.peers).toEqual([]);
    expect(room.awareness.getStates().has(7)).toBe(false);
    ws.emit({ type: "presence", value: other });
    ws.close(1006);
    expect(room.awareness.getStates().has(7)).toBe(false);
    expect(room.peers).toEqual([]);
  });

  it("suppresses solo cursors, restores the latest for each new peer, and corrects a stale position after blur", () => {
    const ws = hello();
    const move = (clock: number) => room.awareness.setLocalStateField("cursor", cursorAt(clock));
    move(1);
    vi.advanceTimersByTime(100);
    move(2);
    vi.advanceTimersByTime(100);
    expect(ws.sent).toEqual([]);
    ws.emit({ type: "presence", value: other });
    vi.advanceTimersByTime(40);
    expect(ws.sent).toEqual([{ type: "cursor", cursor: cursorAt(2) }]);
    room.awareness.setLocalState({ cursor: cursorAt(2), unused: true });
    ws.emit({ type: "presence", value: { ...other, cursor: cursorAt(8) } });
    vi.advanceTimersByTime(100);
    expect(ws.sent).toHaveLength(1);
    ws.emit({ type: "presence", value: { ...other, peer: 3 } });
    vi.advanceTimersByTime(40);
    expect(ws.sent).toHaveLength(2);
    expect(ws.sent[1]).toEqual(ws.sent[0]);
    move(4);
    ws.emit({ type: "leave", peer: other.peer });
    ws.emit({ type: "leave", peer: 3 });
    vi.advanceTimersByTime(100);
    room.awareness.setLocalStateField("cursor", null);
    vi.advanceTimersByTime(100);
    expect(ws.sent).toHaveLength(2);
    ws.emit({ type: "presence", value: other });
    vi.advanceTimersByTime(40);
    expect(ws.sent[2]).toEqual({ type: "cursor", cursor: null });
  });

  it.each([
    [2, 40],
    [9, 40],
    [10, 100],
    [24, 100],
    [25, 200],
    [50, 200],
  ])("limits %i participants to the latest position per %i ms", (size, delay) => {
    const peers = [
      peer,
      ...Array.from({ length: size - 1 }, (_, i) => ({ ...other, peer: 100 + i })),
    ];
    const ws = hello({ peers });
    room.awareness.setLocalStateField("cursor", cursorAt(1));
    vi.advanceTimersByTime(delay - 1);
    room.awareness.setLocalStateField("cursor", cursorAt(2));
    expect(ws.sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(ws.sent).toEqual([{ type: "cursor", cursor: cursorAt(2) }]);
    room.awareness.setLocalStateField("cursor", cursorAt(3));
    room.awareness.setLocalStateField("cursor", cursorAt(2));
    vi.advanceTimersByTime(delay);
    expect(ws.sent).toHaveLength(1);
    room.awareness.setLocalStateField("cursor", null);
    vi.advanceTimersByTime(delay);
    expect(ws.sent.at(-1)).toEqual({ type: "cursor", cursor: null });
  });

  it("adapts pending cursor frames when membership crosses a rate threshold", () => {
    const ws = hello({
      peers: [peer, ...Array.from({ length: 8 }, (_, i) => ({ ...other, peer: 100 + i }))],
    });
    room.awareness.setLocalStateField("cursor", cursorAt(1));
    vi.advanceTimersByTime(20);
    ws.emit({ type: "presence", value: other });
    vi.advanceTimersByTime(99);
    expect(ws.sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(ws.sent).toEqual([{ type: "cursor", cursor: cursorAt(1) }]);
    room.awareness.setLocalStateField("cursor", cursorAt(2));
    ws.emit({ type: "leave", peer: other.peer });
    vi.advanceTimersByTime(40);
    expect(ws.sent[1]).toEqual({ type: "cursor", cursor: cursorAt(2) });
  });

  it("resends an unchanged cursor on a new connection and releases listeners and pending timers", () => {
    const added = vi.spyOn(document, "addEventListener");
    const removed = vi.spyOn(document, "removeEventListener");
    const addWindow = vi.spyOn(window, "addEventListener");
    const removeWindow = vi.spyOn(window, "removeEventListener");
    const ws = hello({ peers: [peer, other] });
    room.awareness.setLocalStateField("cursor", cursorAt(3));
    vi.advanceTimersByTime(40);
    expect(ws.sent).toHaveLength(1);
    ws.close(1006);
    const retry = hello({ peers: [peer, other] });
    vi.advanceTimersByTime(40);
    expect(retry.sent).toEqual(ws.sent);
    room.awareness.setLocalStateField("cursor", cursorAt(1));
    local().insert(0, "pending");
    room.destroy();
    for (const socket of [ws, retry]) {
      expect(socket.onclose).toBeNull();
      expect(socket.onmessage).toBeNull();
    }
    const visibility = added.mock.calls.filter(([name]) => name === "visibilitychange");
    expect(visibility).toHaveLength(2);
    expect(removed.mock.calls.filter(([name]) => name === "visibilitychange")).toEqual(visibility);
    for (const event of ["pagehide", "beforeunload"]) {
      const handlers = addWindow.mock.calls.filter(([name]) => name === event);
      expect(handlers).toHaveLength(2);
      expect(removeWindow.mock.calls.filter(([name]) => name === event)).toEqual(handlers);
    }
    window.dispatchEvent(new Event("pagehide"));
    vi.advanceTimersByTime(30000);
    expect(retry.sent).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([4001, 4003, 4009])(
    "blocks after close %i and retains unacknowledged text",
    async (code) => {
      const ws = hello();
      local().insert(0, "draft");
      const saved = room.flush();
      ws.close(code);
      await expect(saved).rejects.toThrow();
      room.retry();
      vi.advanceTimersByTime(60_000);
      expect(Socket.all).toHaveLength(1);
      expect(room.status).toBe("blocked");
      expect(room.dirty).toBe(true);
      expect(local().toString()).toBe("draftabc");
    },
  );

  it.each([{ epoch: 3 }, { edit: false }])(
    "does not merge a different epoch or send after revocation %j",
    (options) => {
      local().insert(0, "draft");
      server().delete(0, 3);
      const ws = hello(options);
      expect(local().toString()).toBe("draftabc");
      expect(room.status).toBe("blocked");
      expect(ws.sent).toHaveLength(0);
    },
  );

  it("keeps a rejected draft and refuses to retry", async () => {
    const ws = hello();
    local().insert(0, "draft");
    const done = room.flush();
    ws.emit({ type: "error", code: "quota", message: "空间不足" });
    await expect(done).rejects.toThrow("空间不足");
    expect(room.status).toBe("blocked");
    expect(room.dirty).toBe(true);
    expect(local().toString()).toBe("draftabc");
  });

  it("stops oversized sends before base64 transmission", async () => {
    const ws = hello();
    local().insert(0, "x".repeat(3_150_001));
    await expect(room.flush()).rejects.toThrow(/过大/);
    expect(ws.sent).toHaveLength(0);
    expect(room.dirty).toBe(true);
    expect(room.status).toBe("blocked");
  });

  it("fails closed on invalid initial data, malformed frames and unsupported roots", () => {
    expect(() => createRoom({ ...initial, snapshot: "!!!" }, changed)).toThrow();
    expect(() => createRoom({ ...initial, id: "../other" }, changed)).toThrow();
    const ws = hello();
    doc.getMap("other").set("x", 1);
    ws.emit({ type: "update", version: 3, update: snapshot(doc) });
    expect(room.status).toBe("blocked");
    expect(room.doc.share.has("other")).toBe(false);
    room.destroy();
    room = createRoom(initial, changed);
    hello().onmessage?.({ data: "{" });
    expect(room.status).toBe("blocked");
  });

  it("times out missing hello and ACK, fences late events and cancels retries on destroy", async () => {
    room.connect();
    const old = Socket.all[0]!;
    const lateMessage = old.onmessage!;
    vi.advanceTimersByTime(20_000);
    expect(room.status).toBe("offline");
    room.retry();
    hello();
    expect(changed).toHaveBeenCalledOnce();
    changed.mockClear();
    lateMessage({ data: JSON.stringify({ type: "changed", version: 5 }) });
    expect(room.version).toBe(initial.version);
    expect(changed).not.toHaveBeenCalled();
    local().insert(0, "draft");
    const saved = room.flush();
    vi.advanceTimersByTime(20_000);
    await expect(saved).rejects.toThrow();
    expect(room.status).toBe("offline");
    expect(room.dirty).toBe(true);
    room.destroy();
    vi.advanceTimersByTime(90_000);
    expect(Socket.all).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
