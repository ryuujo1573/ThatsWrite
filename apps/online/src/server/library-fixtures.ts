import type {
  DurableObjectState,
  DurableObjectStorage,
  DurableObjectTransaction,
  SyncKvListOptions,
} from "@cloudflare/workers-types";
import { expect, vi } from "vitest";
import * as Y from "yjs";
import { toBase64 } from "../shared/encoding.js";
import type { DocRef, Entry, Library as Listing } from "../shared/model.js";
import { internal, type Env, type Principal } from "./common.js";
import { Library } from "./library.js";
import { Documents, type Storage } from "./storage.js";

type MemoryStorage = Storage &
  Pick<DurableObjectStorage, "transaction" | "getAlarm" | "setAlarm" | "deleteAlarm">;

function memoryStorage(): MemoryStorage {
  let values = new Map<string, unknown>();
  let alarm: number | null = null;
  let transactions = Promise.resolve();
  const storage: MemoryStorage = {
    async getAlarm() {
      return alarm;
    },
    async setAlarm(time) {
      alarm = Number(time);
    },
    async deleteAlarm() {
      alarm = null;
    },
    transaction<T>(run: (txn: DurableObjectTransaction) => Promise<T>) {
      // A SQLite DO transaction serializes other transactions and rolls back both
      // its alarm and any synchronous KV writes, including nested savepoints.
      const next = transactions.then(async () => {
        const before = values,
          scheduled = alarm;
        values = new Map(before);
        try {
          return await run(storage as unknown as DurableObjectTransaction);
        } catch (error) {
          values = before;
          alarm = scheduled;
          throw error;
        }
      });
      transactions = next.then(
        () => {},
        () => {},
      );
      return next;
    },
    kv: {
      get<T>(key: string) {
        return structuredClone(values.get(key)) as T | undefined;
      },
      put(key, value) {
        values.set(key, structuredClone(value));
      },
      delete: (key) => values.delete(key),
      *list<T>({
        prefix = "",
        startAfter,
        limit = Infinity,
      }: SyncKvListOptions = {}): IterableIterator<[string, T]> {
        for (const key of [...values.keys()].toSorted()) {
          if (!key.startsWith(prefix) || (startAfter !== undefined && key <= startAfter)) continue;
          if (limit-- <= 0) break;
          yield [key, structuredClone(values.get(key)) as T];
        }
      },
    },
    transactionSync(run) {
      // Cloned reads and writes let the transaction share untouched blobs safely.
      const before = values;
      values = new Map(before);
      try {
        return run();
      } catch (error) {
        values = before;
        throw error;
      }
    },
  };
  return storage;
}

export function append(snapshot: Uint8Array, suffix: string) {
  const client = new Y.Doc();
  try {
    Y.applyUpdate(client, snapshot);
    const vector = Y.encodeStateVector(client);
    const text = client.getText("markdown");
    text.insert(text.length, suffix);
    return toBase64(Y.encodeStateAsUpdate(client, vector));
  } finally {
    client.destroy();
  }
}

function principal(hex: string, name: string): Principal {
  return { id: hex.repeat(64), name, sid: crypto.randomUUID(), expiresAt: Date.now() + 3_600_000 };
}

export async function json<T>(pending: Promise<Response>, status = 200): Promise<T> {
  const response = await pending;
  const data = await response.json();
  expect(
    response.status,
    response.status === status ? undefined : JSON.stringify(data).slice(0, 200),
  ).toBe(status);
  return data as T;
}

export async function rejected(pending: Promise<Response>, status: number, code: string) {
  expect(await json(pending, status)).toMatchObject({ code });
}

export function fixture() {
  const owner = principal("a", "作者");
  const guest = principal("b", "小林");
  const other = principal("c", "小周");
  const stores = new Map<string, MemoryStorage>();
  const unavailable = new Set<string>();
  function library(id: string) {
    if (unavailable.has(id)) throw new Error("Library unavailable");
    const storage = stores.get(id) ?? memoryStorage();
    stores.set(id, storage);
    // Recreate the DO for each request so only committed storage survives.
    const ctx = { storage, getWebSockets: () => [] } as unknown as DurableObjectState;
    return new Library(ctx, env);
  }
  const env: Env = {
    ORIGIN: "https://editor.example",
    LIBRARY: { idFromName: (name) => name, get: (id) => library(String(id)) },
    IDENTITY: {
      idFromName: () => {
        throw new Error("Unexpected identity lookup");
      },
      get: () => {
        throw new Error("Unexpected identity lookup");
      },
    },
    ASSETS: {
      fetch: () => {
        throw new Error("Unexpected static asset request");
      },
    },
  };
  function request(
    path: string,
    body?: unknown,
    actor = owner,
    headers?: Record<string, string>,
    documentOwner = owner,
  ) {
    const target = path.split("?")[0] === "/library" ? actor : documentOwner;
    const binary = body instanceof Uint8Array || body instanceof ReadableStream;
    return library(target.id).fetch(
      new Request("https://private" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "X-Owner": target.id,
          "X-Actor": encodeURIComponent(JSON.stringify(actor)),
          "Content-Type": binary ? "application/octet-stream" : "application/json",
          ...headers,
        },
        body: binary ? (body as BodyInit) : JSON.stringify(body),
        ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
      }),
    );
  }
  function upload(
    path: string,
    data: Uint8Array | ReadableStream<Uint8Array>,
    name: string,
    actor = owner,
    type = "application/octet-stream",
  ) {
    return request(path + "/assets", data, actor, {
      "X-Name": encodeURIComponent(name),
      "Content-Type": type,
    });
  }
  async function create(title = "文档", markdown = "# 初稿") {
    const entry = await json<Entry>(request("/documents", { title, markdown }), 201);
    return { entry, path: "/documents/" + entry.id };
  }
  async function register({ id, name }: Principal) {
    expect(await json(internal(env.LIBRARY, id, "/profile", { id, name }))).toBe(true);
  }
  const list = (actor = owner, query = "") =>
    json<Listing>(request("/library" + query, undefined, actor));
  const storage = memoryStorage();
  stores.set(owner.id, storage);
  return {
    owner,
    guest,
    other,
    env,
    unavailable,
    storage,
    async fireAlarm() {
      // While the handler runs, getAlarm() reports null until another alarm is set.
      await storage.deleteAlarm();
      await library(owner.id).alarm();
    },
    db: new Documents(storage),
    request,
    upload,
    create,
    list,
    register,
  };
}

export async function deliveryFixture() {
  const client = fixture();
  const { env, guest, create, register, db } = client;
  const { entry, path } = await create();
  await register(guest);
  const get = env.LIBRARY.get;
  const send = vi.fn((_to: string, _address: DocRef, forward: () => Promise<Response>) =>
    forward(),
  );
  vi.spyOn(env.LIBRARY, "get").mockImplementation((target) => ({
    async fetch(request) {
      const forward = () => get(target).fetch(request);
      if (new URL(request.url).pathname !== "/remember") return forward();
      return send(String(target), (await request.clone().json()) as DocRef, forward);
    },
  }));
  const grant = { type: "grant", userId: guest.id, role: "viewer" };
  const pending = () => Array.from(db.kv.list({ prefix: "delivery-due:" }));
  return { ...client, entry, path, share: path + "/access", grant, send, pending };
}
