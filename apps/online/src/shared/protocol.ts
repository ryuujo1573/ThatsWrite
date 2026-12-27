/** Only CRDT operations and small relative positions travel on the room socket. */
export interface Position {
  tname: "markdown";
  item?: { client: number; clock: number } | null;
  assoc?: -1 | 0 | 1;
}
export interface Cursor {
  anchor: Position;
  head: Position;
}
export interface Peer {
  peer: number;
  name: string;
  color: string;
  cursor: Cursor | null;
}
export type ClientMessage =
  | { type: "update"; seq: number; update: string }
  | { type: "cursor"; cursor: Cursor | null }
  | { type: "ping" };
export type ServerMessage =
  | {
      type: "hello";
      epoch: number;
      snapshot: string;
      self: number;
      peers: Peer[];
      version: number;
      edit: boolean;
    }
  | { type: "update"; update: string; version: number }
  | { type: "ack"; seq: number; version: number }
  | { type: "presence"; value: Peer }
  | { type: "leave"; peer: number }
  | { type: "changed"; version: number }
  | { type: "pong" }
  | { type: "error"; code: string; message: string };
