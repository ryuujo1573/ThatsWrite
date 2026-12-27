// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DurableObjectTransaction } from "@cloudflare/workers-types";
import type { ShareResult } from "../shared/model.js";
import { deliveryFixture, json, rejected } from "./library-fixtures.js";
import { Rooms } from "./sockets.js";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function failedGrant() {
  const client = await deliveryFixture();
  const { send, request, share, grant, storage } = client;
  send.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await json(request(share, grant));
  expect(await storage.getAlarm()).toBe(Date.now() + 5_000);
  return client;
}

it("arms before the first /remember and cancels the last alarm on acknowledgement", async () => {
  const { send, request, share, grant, storage, fireAlarm, list, pending } =
    await deliveryFixture();
  const set = vi.spyOn(storage, "setAlarm");
  await list();
  expect(set).not.toHaveBeenCalled();
  let scheduled: number | null = null;
  send.mockImplementationOnce(async (_to, _address, forward) => {
    scheduled = await storage.getAlarm();
    return forward();
  });
  await json(request(share, grant));
  expect(scheduled).toBe(Date.now() + 5_000);
  expect(pending()).toEqual([]);
  expect(await storage.getAlarm()).toBeNull();
  await fireAlarm();
  expect(send).toHaveBeenCalledOnce();
  expect(set).toHaveBeenCalledOnce();
});

it("rolls back the SQLite ACL, both queue keys and the alarm together on a scheduling failure", async () => {
  const { db, guest, entry, storage, send, request, share, grant, pending } =
    await deliveryFixture();
  const set = storage.setAlarm;
  vi.spyOn(storage, "setAlarm").mockImplementationOnce(async (at) => {
    await set(at);
    throw new Error("interrupted before commit");
  });
  await rejected(request(share, grant), 500, "unavailable");
  expect(db.can(db.load(entry.id), guest.id).read).toBe(false);
  expect(pending()).toEqual([]);
  expect([...db.kv.list({ prefix: "delivery:" })]).toEqual([]);
  expect(await storage.getAlarm()).toBeNull();
  expect(send).not.toHaveBeenCalled();
});

it("wakes a fresh Library after interruption between the ACL commit and the first send", async () => {
  const { send, request, grant, share, storage, fireAlarm, guest, list, entry } =
    await deliveryFixture();
  vi.spyOn(Rooms.prototype, "changed").mockImplementationOnce(() => {
    throw new Error("interrupted");
  });
  await rejected(request(share, grant), 500, "unavailable");
  expect(send).not.toHaveBeenCalled();
  expect(await storage.getAlarm()).toBe(Date.now() + 5_000);
  vi.advanceTimersByTime(5_000);
  await fireAlarm();
  expect(send).toHaveBeenCalledOnce();
  expect((await list(guest)).documents).toEqual([{ ...entry, role: "viewer" }]);
  expect(await storage.getAlarm()).toBeNull();
});

it("persists bounded backoff before each attempt, including outages longer than platform retries", async () => {
  const { storage, send, fireAlarm, pending } = await failedGrant();
  const wakeups: (number | null)[] = [];
  send.mockImplementation(async () => {
    wakeups.push(await storage.getAlarm());
    throw new Error("offline");
  });
  for (const delay of [10, 20, 40, 80, 160, 300, 300]) {
    vi.setSystemTime((await storage.getAlarm())!);
    await fireAlarm();
    expect(wakeups.at(-1)).toBe(Date.now() + delay * 1000);
    expect(await storage.getAlarm()).toBe(wakeups.at(-1));
    expect(pending()).toHaveLength(1);
  }
  send.mockImplementation((_to, _address, forward) => forward());
  vi.advanceTimersByTime(300_000);
  await fireAlarm();
  expect(await storage.getAlarm()).toBeNull();
  expect(pending()).toEqual([]);
});

it("preserves an earlier wake-up and advances a later one when a new recipient arrives", async () => {
  const { send, request, share, grant, other, register, storage, fireAlarm, pending } =
    await failedGrant();
  const first = Date.now() + 5_000;
  await register(other);
  send.mockRejectedValue(new Error("offline"));
  vi.advanceTimersByTime(1_000);
  await json(request(share, { ...grant, userId: other.id }));
  expect(await storage.getAlarm()).toBe(first);
  vi.setSystemTime(first);
  await fireAlarm();
  expect(await storage.getAlarm()).toBe(first + 1_000);
  vi.advanceTimersByTime(1_000);
  await fireAlarm();
  expect(await storage.getAlarm()).toBe(first + 10_000);
  await json(request(share, { ...grant, role: "editor" }));
  expect(await storage.getAlarm()).toBe(Date.now() + 5_000);
  expect(pending()).toHaveLength(2);
});

it("drains at most four due addresses per wake-up and schedules the rest without traffic", async () => {
  const { storage, request, create, send, fireAlarm, pending, grant } = await failedGrant();
  for (let i = 0; i < 5; i++) {
    send.mockRejectedValueOnce(new Error("offline"));
    await json(request((await create()).path + "/access", grant));
  }
  send.mockClear();
  vi.advanceTimersByTime(5_000);
  await fireAlarm();
  expect(send).toHaveBeenCalledTimes(4);
  expect(pending()).toHaveLength(2);
  const next = await storage.getAlarm();
  expect(next).not.toBeNull();
  expect(next).toBeLessThanOrEqual(Date.now() + 1_000);
  vi.setSystemTime(next!);
  await fireAlarm();
  expect(send).toHaveBeenCalledTimes(6);
  expect(new Set(send.mock.calls.map(([, address]) => address.id)).size).toBe(6);
  expect(pending()).toEqual([]);
  expect(await storage.getAlarm()).toBeNull();
});

it("claims a due address only once across a simultaneous listing and alarm, then tolerates duplicate wake-ups", async () => {
  const { storage, send, fireAlarm, list, guest } = await failedGrant();
  vi.advanceTimersByTime(5_000);
  await Promise.all([fireAlarm(), list()]);
  await fireAlarm();
  expect(send).toHaveBeenCalledTimes(2);
  expect((await list(guest)).documents).toHaveLength(1);
  expect(await storage.getAlarm()).toBeNull();
});

it("keeps a replacement address and its earlier alarm when an old acknowledgement arrives late", async () => {
  const { storage, send, fireAlarm, request, grant, share, list, guest, pending } =
    await failedGrant();
  send.mockImplementationOnce(async (_to, _address, forward) => {
    const response = await forward();
    await json(request(share, { type: "remove", userId: guest.id }));
    await list(guest);
    send.mockRejectedValueOnce(new Error("offline again"));
    await json(request(share, { ...grant, role: "editor" }));
    return response;
  });
  vi.advanceTimersByTime(5_000);
  await fireAlarm();
  expect(send).toHaveBeenCalledTimes(3);
  expect(pending()).toHaveLength(1);
  expect(await storage.getAlarm()).toBe(Date.now() + 5_000);
  expect((await list(guest)).documents).toEqual([]);
  vi.advanceTimersByTime(5_000);
  await fireAlarm();
  expect((await list(guest)).documents).toMatchObject([{ role: "editor" }]);
  expect(await storage.getAlarm()).toBeNull();
});

it("removes expired and revoked grants without contacting the recipients", async () => {
  const { guest, other, storage, send, fireAlarm, request, share, pending } = await failedGrant();
  const { token } = await json<ShareResult>(
    request(share, { type: "createLink", role: "viewer", expiresAt: Date.now() + 5_000 }),
  );
  send.mockRejectedValueOnce(new Error("offline"));
  await json(request(share, { type: "redeemLink", token }, other));
  await json(request(share, { type: "remove", userId: guest.id }));
  expect(pending()).toHaveLength(2);
  vi.advanceTimersByTime(5_000);
  await fireAlarm();
  expect(send).toHaveBeenCalledTimes(2);
  expect(pending()).toEqual([]);
  expect(await storage.getAlarm()).toBeNull();
});

it("checks the ACL again if revocation lands between claiming a retry and dispatch", async () => {
  const { db, entry, storage, send, fireAlarm, pending } = await failedGrant();
  const runTransaction = storage.transaction.bind(storage);
  vi.spyOn(storage, "transaction").mockImplementationOnce(
    async <T>(run: (txn: DurableObjectTransaction) => Promise<T>) => {
      const result = await runTransaction(run);
      db.modify(
        entry.id,
        (doc) => {
          doc.access.members = [];
        },
        false,
      );
      return result;
    },
  );
  vi.advanceTimersByTime(5_000);
  await fireAlarm();
  expect(send).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(10_000);
  await fireAlarm();
  expect(send).toHaveBeenCalledOnce();
  expect(pending()).toEqual([]);
  expect(await storage.getAlarm()).toBeNull();
});

it("retains both the task and wake-up when cancelling the last alarm fails after delivery", async () => {
  const { storage, request, share, grant, guest, list, entry, fireAlarm, send, pending } =
    await deliveryFixture();
  vi.spyOn(storage, "deleteAlarm").mockRejectedValueOnce(new Error("unable to cancel"));
  await json(request(share, grant));
  expect(pending()).toHaveLength(1);
  expect(await storage.getAlarm()).toBe(Date.now() + 5_000);
  vi.advanceTimersByTime(5_000);
  await fireAlarm();
  expect(send).toHaveBeenCalledTimes(2);
  expect((await list(guest)).documents).toEqual([{ ...entry, role: "viewer" }]);
  expect(await storage.getAlarm()).toBeNull();
  expect(pending()).toEqual([]);
});

it("re-arms after a failed claim and propagates a persistent alarm failure for platform retry", async () => {
  const { storage, fireAlarm, send, pending } = await failedGrant();
  const original = pending();
  vi.advanceTimersByTime(5_000);
  const failure = new Error("alarm unavailable");
  const set = vi.spyOn(storage, "setAlarm").mockRejectedValueOnce(failure);
  await fireAlarm();
  expect(await storage.getAlarm()).toBe(Date.now() + 5_000);
  expect(pending()).toEqual(original);
  vi.advanceTimersByTime(5_000);
  set.mockRejectedValue(failure);
  await expect(fireAlarm()).rejects.toThrow("alarm unavailable");
  expect(pending()).toEqual(original);
  expect(send).toHaveBeenCalledOnce();
  set.mockRestore();
  await fireAlarm();
  expect(send).toHaveBeenCalledTimes(2);
  expect(await storage.getAlarm()).toBeNull();
});
