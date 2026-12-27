import type { DurableObjectState, WebSocket as WorkerSocket } from "@cloudflare/workers-types";
import { expect, onTestFinished, vi } from "vitest";
import { createRoom, type Room } from "../collab/room.js";
import { applyAccessAction, type AccessAction, type MemberRole } from "../shared/access.js";
import type { ClientMessage, ServerMessage } from "../shared/protocol.js";
import type { Env, Principal } from "./common.js";
import { fixture } from "./library-fixtures.js";
import { Rooms } from "./sockets.js";
import { Library } from "./library.js";

// Separate queues let a test disconnect after a commit but before its ACK arrives.
class ServerSocket {
  readyState = 1;
  frames: ServerMessage[] = [];
  closed?: number;
  private data: unknown;
  serializeAttachment(data: unknown) {
    this.data = structuredClone(data);
  }
  deserializeAttachment() {
    return structuredClone(this.data);
  }
  send(raw: string) {
    this.frames.push(JSON.parse(raw));
  }
  close(code?: number) {
    this.readyState = 3;
    this.closed = code;
  }
  worker() {
    return this as unknown as WorkerSocket;
  }
}

class BrowserSocket {
  static OPEN = 1;
  readyState = 1;
  frames: ClientMessage[] = [];
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  send(raw: string) {
    this.frames.push(JSON.parse(raw));
  }
  close(code = 1000) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

export function sockets() {
  const { db, owner, guest, other } = fixture();
  const { id, epoch } = db.create(owner, crypto.randomUUID(), "私有标题", "abc", "markdown");
  const live = new Map([owner, guest, other].map((actor) => [actor.sid, actor]));
  const read = vi.fn(async (sid: string, req: Request) => {
    const url = new URL(req.url);
    if (url.pathname !== "/read" || url.searchParams.get("watch") !== owner.id)
      throw new Error("Unexpected session operation");
    const actor = live.get(sid);
    return Response.json(actor ? { ...actor, watchUntil: Date.now() + 120_000 } : null);
  });
  const env = {
    IDENTITY: {
      idFromName: (name: string) => name,
      get: (key: unknown) => ({ fetch: (req: Request) => read(String(key), req) }),
    },
  } as Env;
  const accepted = new Map<ServerSocket, string[]>();
  const ctx = {
    storage: db.storage,
    acceptWebSocket: (ws: ServerSocket, tags: string[]) => accepted.set(ws, tags),
    getWebSockets: (tag: string) =>
      Array.from(accepted, ([ws, tags]) => ({ ws, tags }))
        .filter(({ ws, tags }) => ws.readyState === 1 && tags.includes(tag))
        .map(({ ws }) => ws),
  } as unknown as DurableObjectState;
  vi.stubGlobal(
    "WebSocketPair",
    class {
      0 = {};
      1 = new ServerSocket();
    },
  );
  // Node's Response constructor rejects the Workers-specific 101 response.
  vi.stubGlobal(
    "Response",
    new Proxy(Response, {
      construct(target, args) {
        if (args[1]?.status === 101 && args[1].webSocket) return args[1];
        return Reflect.construct(target, args);
      },
    }),
  );
  const rooms = new Rooms(ctx, db, env);
  function access(action: AccessAction, actor = owner) {
    const next = db.modify(
      id,
      (doc) => {
        doc.access = applyAccessAction(doc.access, actor, action, Date.now());
      },
      false,
    );
    rooms.changed(next);
  }
  function grant(role: MemberRole) {
    access({ type: "grant", role, userId: guest.id, name: guest.name });
  }
  function join(actor = owner, document = id, expected = epoch, watchUntil = Date.now() + 120_000) {
    const result = rooms.join(db.load(document), actor, expected, watchUntil);
    expect(result.status).toBe(101);
    const socket = Array.from(accepted.keys()).at(-1)!;
    const hello = socket.frames.shift();
    if (hello?.type !== "hello") throw new Error("Expected a hello frame");
    const send = (msg: ClientMessage) => rooms.message(socket.worker(), JSON.stringify(msg));
    return { socket, hello, send, frames: socket.frames };
  }

  const browsers: BrowserSocket[] = [];
  vi.stubGlobal("window", { location: { origin: "https://editor.example" } });
  vi.stubGlobal(
    "WebSocket",
    class extends BrowserSocket {
      constructor() {
        super();
        browsers.push(this);
      }
    },
  );
  function connect(actor: Principal, existing?: Room) {
    const room = existing ?? createRoom(db.read(db.load(id), actor.id), vi.fn(), actor.id);
    if (!existing) onTestFinished(() => room.destroy());
    room.connect();
    expect(room.status).toBe("connecting");
    const client = browsers.pop()!;
    const server = join(actor);
    const receive = (frame: ServerMessage) => client.onmessage!({ data: JSON.stringify(frame) });
    receive(server.hello);
    function deliver() {
      for (const frame of server.frames.splice(0)) receive(frame);
      if (server.socket.closed) client.close(server.socket.closed);
    }
    async function upload() {
      const frame = client.frames.shift();
      if (frame?.type !== "update") throw new Error("Expected a pending browser update");
      await server.send(frame);
      return frame;
    }
    function disconnect() {
      server.socket.close(1006);
      rooms.left(server.socket.worker());
      client.close(1006);
    }
    return {
      ...server,
      client,
      room,
      text: room.doc.getText("markdown"),
      deliver,
      upload,
      disconnect,
    };
  }
  return {
    wake: () => new Library(ctx, env),
    db,
    id,
    epoch,
    owner,
    guest,
    other,
    live,
    read,
    rooms,
    accepted,
    join,
    access,
    grant,
    connect,
  };
}
