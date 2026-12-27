import type { Cursor, Peer, Position, ServerMessage } from "../shared/protocol.js";
import { fromBase64 } from "../shared/encoding.js";

export const MAX_PACKET = 4_200_000;
export const invalid = "协作数据无效，已停止同步";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unsigned(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function identity(value: unknown): value is Pick<Peer, "name" | "color"> {
  return (
    record(value) &&
    typeof value.name === "string" &&
    value.name.length <= 128 &&
    !!value.name.trim() &&
    !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value.name) &&
    typeof value.color === "string" &&
    /^#[a-f0-9]{6}$/i.test(value.color)
  );
}

// Whitelist fields both ways. Never resolve an arbitrary root name with Y.Doc.get().
function readPosition(value: unknown): Position | null {
  if (!record(value) || value.type != null || value.tname !== "markdown") return null;
  const { item, assoc } = value;
  if (assoc !== undefined && assoc !== -1 && assoc !== 0 && assoc !== 1) return null;
  const position: Position = { tname: "markdown", assoc: assoc ?? 0 };
  if (item != null) {
    if (
      !record(item) ||
      !unsigned(item.client) ||
      item.client > 0xffffffff ||
      !unsigned(item.clock)
    )
      return null;
    position.item = { client: item.client, clock: item.clock };
  }
  return position;
}

export function readCursor(value: unknown): Cursor | null {
  if (!record(value)) return null;
  const anchor = readPosition(value.anchor);
  const head = readPosition(value.head);
  return anchor && head ? { anchor, head } : null;
}

function readPeer(value: unknown): Peer {
  if (!record(value)) throw new Error(invalid);
  const { peer, cursor } = value;
  if (!unsigned(peer) || !identity(value)) throw new Error(invalid);
  return { peer, name: value.name, color: value.color, cursor: readCursor(cursor) };
}

export function decodeUpdate(value: unknown): Uint8Array {
  if (
    typeof value !== "string" ||
    !value.length ||
    value.length > MAX_PACKET ||
    value.length % 4 !== 0 ||
    /[^a-zA-Z0-9+/=]/.test(value)
  )
    throw new Error(invalid);
  return fromBase64(value);
}

export function parseMessage(raw: unknown): ServerMessage {
  if (typeof raw !== "string" || raw.length > MAX_PACKET + 256_000) throw new Error(invalid);
  const m: unknown = JSON.parse(raw);
  if (!record(m)) throw new Error(invalid);
  switch (m.type) {
    case "changed":
      if (unsigned(m.version)) return { type: "changed", version: m.version };
      throw new Error(invalid);
    case "pong":
      return { type: m.type };
    case "hello":
      if (
        unsigned(m.self) &&
        unsigned(m.epoch) &&
        unsigned(m.version) &&
        typeof m.edit === "boolean" &&
        typeof m.snapshot === "string" &&
        Array.isArray(m.peers)
      ) {
        const peers = m.peers.map(readPeer);
        const ids = new Set(peers.map((p) => p.peer));
        if (ids.size === peers.length && ids.has(m.self)) {
          return {
            type: "hello",
            self: m.self,
            epoch: m.epoch,
            version: m.version,
            edit: m.edit,
            snapshot: m.snapshot,
            peers,
          };
        }
      }
      break;
    case "update":
      if (unsigned(m.version) && typeof m.update === "string")
        return { type: "update", version: m.version, update: m.update };
      break;
    case "ack":
      if (unsigned(m.seq) && unsigned(m.version))
        return { type: "ack", seq: m.seq, version: m.version };
      break;
    case "presence":
      return { type: "presence", value: readPeer(m.value) };
    case "leave":
      if (unsigned(m.peer)) return { type: "leave", peer: m.peer };
      break;
    case "error":
      if (typeof m.code === "string" && typeof m.message === "string" && m.message.length <= 512)
        return { type: "error", code: m.code, message: m.message };
  }
  throw new Error(invalid);
}
