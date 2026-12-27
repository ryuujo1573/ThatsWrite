import type { DurableObjectStorage } from "@cloudflare/workers-types";
import type { DocRef } from "../shared/model.js";
import { internal, type Env } from "./common.js";
import type { Documents, RecordData } from "./storage.js";

// The owner DO holds one pending address per (document, recipient). The due index
// keeps a persistently unavailable recipient from starving the rest of the queue.
const duePrefix = "delivery-due:";
const batchSize = 4;
const pointer = (task: Delivery) => "delivery:" + task.id + ":" + task.recipient;
interface Delivery extends DocRef {
  recipient: string;
  retryAt: number;
  delay: number;
}

// Run inside the ACL transaction, or inside the retry's claim transaction.
// Reserve the next attempt before I/O so that a restart cannot lose the job.
export function queueDelivery(
  db: Documents,
  { owner, id }: DocRef,
  recipient: string,
  delay = 5_000,
) {
  const task: Delivery = { owner, id, recipient, delay, retryAt: Date.now() + delay };
  const slot = pointer(task);
  const previous = db.kv.get<string>(slot);
  if (previous) db.kv.delete(previous);
  const key = duePrefix + String(task.retryAt).padStart(16, "0") + ":" + crypto.randomUUID();
  db.kv.put(slot, key);
  db.kv.put(key, task);
  return { key, task };
}

function retire(db: Documents, key: string, task: Delivery) {
  // A late reply must never clear a newer grant or retry for the same address.
  if (db.kv.get(pointer(task)) === key) db.kv.delete(pointer(task));
  db.kv.delete(key);
}

type Pending = ReturnType<typeof queueDelivery>;

function eligible(db: Documents, { key, task }: Pending) {
  if (db.kv.get(pointer(task)) !== key) return false;
  const record = db.kv.get<RecordData>("record:" + task.id);
  return (
    record &&
    record.owner === task.owner &&
    record.kind === "markdown" &&
    !record.trashed &&
    db.can(record, task.recipient).read
  );
}

async function remember(env: Env, { owner, id, recipient }: Delivery) {
  const response = await internal(env.LIBRARY, recipient, "/remember", { owner, id });
  if (!response.ok) {
    await response.body?.cancel();
    return false;
  }
  return (await response.json()) === true;
}

export class Deliveries {
  constructor(
    private db: Documents,
    private env: Env,
    private storage: Pick<DurableObjectStorage, "transaction">,
  ) {}

  private head() {
    for (const [, task] of this.db.kv.list<Delivery>({ prefix: duePrefix, limit: 1 })) return task;
    return undefined;
  }

  // SQLite DO storage.transaction includes synchronous KV writes (including
  // Documents.modify's savepoint). Never perform cross-object I/O in here.
  commit<T>(mutate: () => T, minDelay = 0) {
    return this.storage.transaction(async (txn) => {
      const result = mutate();
      const next = this.head();
      const alarm = await txn.getAlarm();
      if (!next) {
        if (alarm !== null) await txn.deleteAlarm();
      } else {
        const at = Math.max(next.retryAt, Date.now() + minDelay);
        if (alarm === null || at < alarm) await txn.setAlarm(at);
      }
      return result;
    });
  }

  async deliver(pending: Pending) {
    const { key, task } = pending;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A new grant, trash or revocation can cross the await of commit().
      if (!eligible(this.db, pending)) return;
      const timeout = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), 1_000);
      });
      if (await Promise.race([remember(this.env, task), timeout])) {
        await this.commit(() => retire(this.db, key, task));
        return;
      }
    } catch {
      // The next attempt is already durable, even if the acknowledgement was lost.
    } finally {
      clearTimeout(timer);
    }
    console.warn("Shared address delivery pending", { retryAt: task.retryAt });
  }

  private claimBatch() {
    const due = Array.from(this.db.kv.list<Delivery>({ prefix: duePrefix, limit: batchSize }));
    const batch: Pending[] = [];
    for (const [key, task] of due) {
      if (task.retryAt > Date.now()) break;
      if (!eligible(this.db, { key, task })) {
        retire(this.db, key, task);
        continue;
      }
      batch.push(queueDelivery(this.db, task, task.recipient, Math.min(task.delay * 2, 300_000)));
    }
    return batch;
  }

  async retry(fromAlarm = false) {
    try {
      if (!this.head()) return;
      // Claim the batch and arm the next wake-up before waiting for any recipient.
      const batch = await this.commit(() => this.claimBatch());
      await Promise.all(batch.map((pending) => this.deliver(pending)));
    } catch {
      console.warn("Could not process pending shared addresses");
      // If even rescheduling fails, let the platform retry the alarm. A normal
      // list request must still be able to serve the owner's own documents.
      if (fromAlarm) await this.commit(() => {}, 5_000);
    }
  }
}
