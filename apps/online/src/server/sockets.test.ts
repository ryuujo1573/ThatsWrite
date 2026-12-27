// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fromBase64 } from "../shared/encoding.js";
import { QUOTA } from "../shared/model.js";
import { readMarkdown } from "./crdt.js";
import { append } from "./library-fixtures.js";
import { sockets } from "./sockets-fixtures.js";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", () => {
    throw new Error("Unexpected external request");
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Connection = ReturnType<ReturnType<typeof sockets>["join"]>;
function rejected(connection: Connection, code: string, close: number) {
  expect(connection.frames).toEqual([{ type: "error", code, message: expect.any(String) }]);
  expect(connection.socket.closed).toBe(close);
}

describe("Room and Rooms over an in-memory connection", () => {
  it("merges two concurrent edits, acknowledges retries without echoing them or charging twice", async () => {
    const { owner, guest, connect, grant, db, id } = sockets();
    grant("editor");
    const a = connect(owner);
    const b = connect(guest);
    a.deliver();
    expect(a.room.peers.map((p) => p.name)).toEqual([guest.name]);
    expect(b.room.peers.map((p) => p.name)).toEqual([owner.name]);
    a.text.insert(1, "甲");
    b.text.insert(1, "乙");
    vi.advanceTimersByTime(150);
    const frame = await a.upload();
    const used = db.used;
    const version = a.hello.version + 1;
    const ack = { type: "ack", seq: frame.seq, version };
    await a.send(frame);
    expect(a.frames).toEqual([ack, ack]);
    expect(b.frames).toEqual([{ type: "update", version, update: frame.update }]);
    expect(db.used).toBe(used);
    expect(db.load(id).version).toBe(version);
    await b.upload();
    a.deliver();
    b.deliver();
    const saved = readMarkdown(db.snapshot(id));
    expect(saved).toMatch(/^a(甲乙|乙甲)bc$/);
    vi.advanceTimersByTime(200);
    for (const peer of [a, b]) {
      expect(peer.text.toString()).toBe(saved);
      expect(peer.room).toMatchObject({ status: "synced", dirty: false, version: version + 1 });
      expect(peer.client.frames).toEqual([]);
    }
  });

  it("recovers a committed deletion after a lost ACK without creating a phantom version", async () => {
    const { owner, guest, connect, grant, db, id } = sockets();
    grant("editor");
    const b = connect(guest);
    const a = connect(owner);
    a.text.delete(1, 1);
    vi.advanceTimersByTime(150);
    await a.upload();
    expect(a.frames[0]?.type).toBe("ack");
    a.disconnect();
    expect(a.room).toMatchObject({ dirty: true, status: "offline" });
    b.deliver();
    expect(b.room.peers).toEqual([]);
    expect(b.text.toString()).toBe("ac");
    b.text.insert(2, "!");
    vi.advanceTimersByTime(1549);
    expect(b.client.frames).toEqual([]);
    expect(b.room).toMatchObject({ status: "saving", dirty: true });
    vi.advanceTimersByTime(1);
    await b.upload();
    b.deliver();
    const version = db.load(id).version;
    const retry = connect(owner, a.room);
    b.deliver();
    vi.advanceTimersByTime(150);
    const frame = await retry.upload();
    expect(retry.frames).toEqual([{ type: "ack", seq: frame.seq, version }]);
    expect(b.frames).toEqual([]);
    retry.deliver();
    expect(retry.room).toMatchObject({ dirty: false, status: "synced", version });
    expect(retry.text.toString()).toBe("ac!");
    expect(db.load(id).version).toBe(version);
  });

  it("merges an offline draft with a newer snapshot on reconnect", async () => {
    const { owner, guest, connect, grant, db, id } = sockets();
    grant("editor");
    const a = connect(owner);
    const b = connect(guest);
    b.disconnect();
    b.text.insert(0, "离线");
    a.text.insert(3, "在线");
    vi.advanceTimersByTime(1549);
    expect(a.client.frames).toEqual([]);
    expect(a.room.dirty).toBe(true);
    vi.advanceTimersByTime(1);
    await a.upload();
    a.deliver();
    const retry = connect(guest, b.room);
    vi.advanceTimersByTime(150);
    await retry.upload();
    retry.deliver();
    a.deliver();
    expect(a.text.toString()).toBe("离线abc在线");
    expect(retry.text.toString()).toBe(a.text.toString());
    expect(readMarkdown(db.snapshot(id))).toBe(a.text.toString());
    expect(retry.room.dirty).toBe(false);
  });

  it("keeps a draft locally if edit access is lost while a save is pending", async () => {
    const { owner, guest, connect, grant, db, id } = sockets();
    grant("editor");
    const a = connect(owner);
    const b = connect(guest);
    a.deliver();
    b.text.insert(0, "draft");
    grant("viewer");
    a.deliver();
    b.deliver();
    vi.advanceTimersByTime(150);
    await b.upload();
    rejected(b, "forbidden", 4003);
    b.deliver();
    expect(b.room).toMatchObject({ status: "blocked", dirty: true });
    expect(b.text.toString()).toBe("draftabc");
    expect(a.frames).toEqual([]);
    expect(readMarkdown(db.snapshot(id))).toBe("abc");
  });

  it("never forwards an accepted update in a form that blocks a healthy reader", async () => {
    const { owner, guest, connect, join, grant, db, id } = sockets();
    grant("viewer");
    const reader = connect(guest);
    const writer = join(owner);
    reader.deliver();
    // Whitespace is accepted by atob but not by the browser room's wire decoder.
    const update = append(db.snapshot(id), "!") + "\n";
    await writer.send({ type: "update", seq: 1, update });
    reader.deliver();
    if (writer.frames[0]?.type === "ack") {
      expect(readMarkdown(db.snapshot(id))).toBe("abc!");
    } else {
      rejected(writer, "bad_update", 4009);
      expect(readMarkdown(db.snapshot(id))).toBe("abc");
    }
    expect({ status: reader.room.status, text: reader.text.toString() }).toEqual({
      status: "synced",
      text: readMarkdown(db.snapshot(id)),
    });
  });
});

describe("document and presence boundaries", () => {
  it("exposes just room peers, sanitized cursor coordinates and the current Markdown snapshot", async () => {
    const { owner, guest, other, join, grant, db, id, rooms } = sockets();
    grant("viewer");
    const unrelated = db.create(owner, crypto.randomUUID(), "unrelated", "elsewhere", "markdown");
    const outside = join(owner, unrelated.id);
    const a = join(owner);
    const b = join(guest);
    expect(b.hello).toEqual({
      type: "hello",
      edit: false,
      version: db.load(id).version,
      epoch: db.load(id).epoch,
      self: expect.any(Number),
      snapshot: expect.any(String),
      peers: [owner, guest].map((p) => ({
        name: p.name,
        peer: expect.any(Number),
        color: expect.stringMatching(/^#[a-f0-9]{6}$/),
        cursor: null,
      })),
    });
    expect(readMarkdown(fromBase64(b.hello.snapshot))).toBe("abc");
    expect(a.frames).toEqual([{ type: "presence", value: b.hello.peers[1] }]);
    a.frames.length = 0;
    const point = { tname: "markdown", item: null, assoc: 0 };
    await rooms.message(
      a.socket.worker(),
      JSON.stringify({
        type: "cursor",
        name: other.name,
        peer: b.hello.self,
        cursor: { anchor: { ...point, private: "hidden" }, head: point, user: other },
      }),
    );
    expect(b.frames).toEqual([
      {
        type: "presence",
        value: {
          ...a.hello.peers[0],
          cursor: { anchor: point, head: point },
        },
      },
    ]);
    expect(a.frames).toEqual([]);
    a.socket.close(1000);
    rooms.left(a.socket.worker());
    expect(b.frames.at(-1)).toEqual({ type: "leave", peer: a.hello.self });
    expect(outside.frames).toEqual([]);
  });

  it("does not accept a socket for a vault, trashed document, unknown reader or stale epoch", () => {
    const { owner, other, join, db, id, epoch, accepted } = sockets();
    const vault = db.create(owner, crypto.randomUUID(), "", "sealed", "vault");
    const forbidden = expect.objectContaining({ status: 403, code: "forbidden" });
    expect(() => join(owner, vault.id)).toThrowError(forbidden);
    expect(() => join(other)).toThrowError(forbidden);
    expect(() => join(owner, id, epoch - 1)).toThrowError(
      expect.objectContaining({ status: 409, code: "new_epoch" }),
    );
    db.modify(id, (doc) => {
      doc.trashed = true;
    });
    expect(() => join(owner)).toThrowError(forbidden);
    expect(accepted.size).toBe(0);
  });

  it("reports capacity only to authorized readers and frees a slot after disconnect", () => {
    const { join, other, rooms } = sockets();
    const first = join();
    for (let i = 1; i < 50; i++) join();
    expect(() => join()).toThrowError(expect.objectContaining({ status: 429, code: "room_full" }));
    first.socket.close(1000);
    rooms.left(first.socket.worker());
    expect(join().hello.peers).toHaveLength(50);
    expect(() => join(other)).toThrowError(
      expect.objectContaining({ status: 403, code: "forbidden" }),
    );
  });

  it("closes old connections on restore and rejects late edits against the replacement snapshot", async () => {
    const { owner, join, rooms, db, id } = sockets();
    const saved = db.modify(id, (doc) => db.checkpoint(doc, owner.name, "saved"));
    const stale = join();
    const update = append(db.snapshot(id), "old");
    const current = db.restore(id, saved.revisions[0]!.id, owner.name);
    await stale.send({ type: "update", seq: 1, update });
    rejected(stale, "new_epoch", 4009);
    expect(db.load(id).version).toBe(current.version);
    const fresh = join(owner, id, current.epoch);
    rooms.changed(
      db.modify(id, (doc) => {
        doc.trashed = true;
      }),
    );
    rejected(fresh, "forbidden", 4003);
  });

  it("stops sending updates when a temporary grant expires without an ACL write", async () => {
    const { owner, guest, access, join, db, id } = sockets();
    const digest = "d".repeat(64);
    const expiresAt = Date.now() + 1000;
    access({ type: "createLink", id: "link", digest, role: "viewer", expiresAt });
    access({ type: "redeemLink", digest }, guest);
    const a = join(owner);
    const b = join(guest);
    vi.setSystemTime(expiresAt);
    await a.send({ type: "update", seq: 1, update: append(db.snapshot(id), "!") });
    expect(a.frames.at(-1)?.type).toBe("ack");
    rejected(b, "forbidden", 4003);
  });
});

describe("session expiry and renewal", () => {
  it("renews a live session at ping and closes it at the exact lease boundary", async () => {
    const { join, owner, read, rooms, db, id } = sockets();
    const a = join();
    vi.advanceTimersByTime(12_000);
    await a.send({ type: "ping" });
    expect(read.mock.calls[0]![0]).toBe(owner.sid);
    expect(a.frames.splice(0)).toEqual([{ type: "pong" }]);
    vi.advanceTimersByTime(35_999);
    rooms.changed(db.load(id));
    expect(a.frames.splice(0)).toEqual([{ type: "changed", version: db.load(id).version }]);
    vi.advanceTimersByTime(1);
    rooms.changed(db.load(id));
    rejected(a, "expired", 4001);
  });

  it("never extends a lease past the underlying session's expiry", async () => {
    const { owner, join, db, id } = sockets();
    owner.expiresAt = Date.now() + 15_000;
    const a = join();
    vi.advanceTimersByTime(12_000);
    await a.send({ type: "ping" });
    expect(a.frames.splice(0)).toEqual([{ type: "pong" }]);
    vi.setSystemTime(owner.expiresAt);
    await a.send({ type: "update", seq: 1, update: append(db.snapshot(id), "late") });
    rejected(a, "expired", 4001);
    expect(readMarkdown(db.snapshot(id))).toBe("abc");
  });

  it.each(["missing", "account", "sid"])(
    "rejects a %s session mismatch on heartbeat",
    async (reason) => {
      const { owner, other, live, join } = sockets();
      const a = join();
      if (reason === "missing") live.delete(owner.sid);
      if (reason === "account") live.set(owner.sid, { ...owner, id: other.id });
      if (reason === "sid") live.set(owner.sid, { ...owner, sid: other.sid });
      await a.send({ type: "ping" });
      rejected(a, "expired", 4001);
    },
  );

  it("rechecks document membership after an asynchronous session read", async () => {
    const { join, grant, db, id, guest, read } = sockets();
    grant("editor");
    const b = join(guest);
    let complete!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      complete = resolve;
    });
    read.mockReturnValueOnce(pending);
    const ping = b.send({ type: "ping" });
    // A persisted ACL change can precede delivery of its notification.
    db.modify(
      id,
      (doc) => {
        doc.access.members = [];
      },
      false,
    );
    complete(Response.json({ ...guest, watchUntil: Date.now() + 120_000 }));
    await ping;
    rejected(b, "forbidden", 4003);
  });

  it("revokes all documents of one session, including delayed joins, but leaves other sessions alone", async () => {
    const { join, owner, other, db, rooms } = sockets();
    const another = db.create(owner, crypto.randomUUID(), "other", "second", "markdown");
    const a = join();
    const b = join(owner, another.id);
    const independent = join({ ...owner, sid: other.sid });
    a.frames.length = 0;
    rooms.revoke(owner.sid, owner.expiresAt);
    rejected(a, "expired", 4001);
    rejected(b, "expired", 4001);
    expect(() => join(owner)).toThrowError(
      expect.objectContaining({ status: 401, code: "expired" }),
    );
    await independent.send({ type: "cursor", cursor: null });
    expect(independent.socket.readyState).toBe(1);
    expect(independent.frames).toEqual([]);
  });
});

describe("rejected writes", () => {
  it.each([
    ["malformed JSON", "{", "bad_message"],
    ["binary frame", new ArrayBuffer(1), "message_limit"],
    ["negative sequence", JSON.stringify({ type: "update", seq: -1, update: "AA==" }), "invalid"],
    ["invalid update", JSON.stringify({ type: "update", seq: 1, update: "AQ==" }), "bad_update"],
    ["unknown message", JSON.stringify({ type: "other" }), "bad_message"],
  ] as const)("does not commit, acknowledge or relay %s", async (_, raw, code) => {
    const { rooms, join, guest, grant, db, id } = sockets();
    grant("viewer");
    const a = join();
    const b = join(guest);
    a.frames.length = 0;
    await rooms.message(a.socket.worker(), raw);
    rejected(a, code, 4009);
    expect(b.frames).toEqual([]);
    expect(db.load(id).version).toBe(a.hello.version);
    expect(readMarkdown(db.snapshot(id))).toBe("abc");
  });

  it("preserves an unacknowledged local draft and the reader's view on quota rejection", async () => {
    const { owner, guest, grant, connect, db, id } = sockets();
    grant("viewer");
    const a = connect(owner);
    const b = connect(guest);
    a.deliver();
    db.kv.put("usage", QUOTA);
    a.text.insert(0, "draft");
    vi.advanceTimersByTime(150);
    await a.upload();
    rejected(a, "quota", 4009);
    a.deliver();
    expect(a.room).toMatchObject({ dirty: true, status: "blocked" });
    expect(a.text.toString()).toBe("draftabc");
    expect(b.frames).toEqual([]);
    expect(readMarkdown(db.snapshot(id))).toBe("abc");
    expect(db.load(id).version).toBe(b.hello.version);
  });

  it("resets the write counter after one second and rejects the 25th update in a window", async () => {
    const { join, db, id } = sockets();
    const a = join();
    const frame = { type: "update" as const, seq: 1, update: append(db.snapshot(id), "!") };
    for (let window = 0; window < 2; window++) {
      if (window) vi.advanceTimersByTime(1000);
      for (let i = 0; i < 24; i++) await a.send(frame);
      expect(a.frames.splice(0)).toEqual(
        Array.from({ length: 24 }, () => ({ type: "ack", seq: 1, version: a.hello.version + 1 })),
      );
    }
    await a.send({ type: "update", seq: 2, update: append(db.snapshot(id), "extra") });
    rejected(a, "rate_limit", 4009);
    expect(readMarkdown(db.snapshot(id))).toBe("abc!");
  });
});

describe("hibernatable close replies", () => {
  it.each([1000, 1001, 4003])(
    "replies to a peer close %i after wake and notifies its peers",
    (code) => {
      const { join, wake } = sockets();
      const a = join();
      const b = join();
      const close = vi.spyOn(a.socket, "close");
      a.socket.readyState = 2;
      wake().webSocketClose(a.socket.worker(), code, "离开");
      expect(close).toHaveBeenCalledExactlyOnceWith(code, "离开");
      expect(b.frames).toEqual([{ type: "leave", peer: a.hello.self }]);
    },
  );
  it.each([1004, 1005, 1015])("acknowledges %i without echoing the reserved code", (code) => {
    const { join, wake } = sockets();
    const a = join();
    a.socket.readyState = 2;
    const close = vi.spyOn(a.socket, "close");
    wake().webSocketClose(a.socket.worker(), code, "");
    expect(close).toHaveBeenCalledExactlyOnceWith();
  });
  it("does not send a close frame for a lost transport or after a completed close", () => {
    const { join, wake } = sockets();
    const a = join();
    const b = join();
    a.socket.readyState = 2;
    b.socket.close(4001);
    const lost = vi.spyOn(a.socket, "close");
    const alreadyClosed = vi.spyOn(b.socket, "close");
    wake().webSocketClose(a.socket.worker(), 1006, "");
    wake().webSocketClose(b.socket.worker(), 4001, "");
    expect(lost).not.toHaveBeenCalled();
    expect(alreadyClosed).not.toHaveBeenCalled();
  });
});

it("caps delayed joins and heartbeat replies at the authority's registered deadline", async () => {
  const { join, owner, db, id, epoch, read } = sockets();
  const a = join(owner, id, epoch, Date.now() + 1000);
  vi.advanceTimersByTime(1000);
  await a.send({ type: "update", seq: 1, update: append(db.snapshot(id), "a") });
  rejected(a, "expired", 4001);
  const b = join();
  read.mockResolvedValueOnce(Response.json({ ...owner, watchUntil: Date.now() + 500 }));
  await b.send({ type: "ping" });
  expect(b.frames.splice(0)).toEqual([{ type: "pong" }]);
  vi.advanceTimersByTime(500);
  await b.send({ type: "update", seq: 1, update: append(db.snapshot(id), "b") });
  rejected(b, "expired", 4001);
  expect(readMarkdown(db.snapshot(id))).toBe("abc");
});

it("reports a watch limit on renewal without calling it an expired login", async () => {
  const { join, read } = sockets();
  const a = join();
  read.mockResolvedValueOnce(new Response(null, { status: 429 }));
  await a.send({ type: "ping" });
  rejected(a, "library_limit", 4009);
});
