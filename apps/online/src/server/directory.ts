import { applyAccessAction, publicAccess, type AccessActor } from "../shared/access.js";
import {
  QUOTA,
  type DocRef,
  type Entry,
  type Library as Listing,
  type ShareResult,
} from "../shared/model.js";
import {
  accountId,
  allowed,
  check,
  found,
  internal,
  randomToken,
  sha256,
  uuid,
  type Env,
  type Principal,
} from "./common.js";
import { type Deliveries, queueDelivery } from "./deliveries.js";
import type { Documents, RecordData } from "./storage.js";

function checkDocument(record: RecordData, epoch?: number) {
  check(
    epoch === undefined || record.epoch === epoch,
    409,
    "conflict",
    "文档已恢复，请重新打开后确认共享设置",
  );
  found(!record.trashed && record.kind === "markdown");
}

export function accessEpoch(db: Documents, id: string) {
  const record = db.load(id);
  checkDocument(record);
  return record.epoch;
}

export function scope(db: Documents, id: string, user: string, epoch?: number) {
  const record = db.load(id);
  checkDocument(record, epoch);
  return publicAccess(record.access, user, Date.now());
}

const inboxPrefix = "inbox:";
// Bound both the work on a single large library and the number of cross-library calls.
const maxAddresses = 100;
const maxOwners = 40;
const inboxKey = (owner: string, id: string) => inboxPrefix + owner + ":" + id;

/** A shared reference is an address, never a grant. Ask owners again when listing. */
export function remember(db: Documents, { owner, id }: DocRef) {
  check(accountId.test(owner) && uuid.test(id));
  // A new grant can arrive while an older summaries request is in flight.
  db.kv.put(inboxKey(owner, id), crypto.randomUUID());
}

function migrateInbox(db: Documents) {
  const legacy = db.kv.get<DocRef[]>("inbox");
  if (!legacy) return;
  db.storage.transactionSync(() => {
    for (const ref of legacy) remember(db, ref);
    db.kv.delete("inbox");
  });
}

export function summaries(db: Documents, actorId: string, ids: string[]) {
  const entries: Entry[] = [];
  for (const id of ids) {
    const record = db.kv.get<RecordData>("record:" + id);
    if (record && record.kind === "markdown" && !record.trashed && db.can(record, actorId).read) {
      entries.push(db.entry(record, actorId));
    }
  }
  return entries;
}

function sharedPage(db: Documents, cursor: string | null) {
  if (cursor !== null) {
    const [owner, id, ...rest] = cursor.split(":");
    check(owner && accountId.test(owner) && id && uuid.test(id) && !rest.length);
  }
  migrateInbox(db);
  const byOwner = new Map<string, Map<string, string>>();
  const rows = db.kv.list<string>({
    prefix: inboxPrefix,
    startAfter: cursor === null ? undefined : inboxPrefix + cursor,
    limit: maxAddresses + 1,
  });
  let last: string | undefined;
  let count = 0;
  for (const [key, stamp] of rows) {
    const address = key.slice(inboxPrefix.length);
    const [owner, id] = address.split(":");
    check(owner && id, 500);
    const group = byOwner.get(owner);
    // Look ahead one row. A cursor remains usable even when that key is pruned.
    if (count === maxAddresses || (!group && byOwner.size === maxOwners)) {
      return { byOwner, nextCursor: last };
    }
    const refs = group ?? new Map<string, string>();
    refs.set(id, stamp);
    byOwner.set(owner, refs);
    last = address;
    count++;
  }
  return { byOwner, nextCursor: undefined };
}

export async function listing(
  db: Documents,
  env: Env,
  actor: Principal,
  query: URLSearchParams,
  deliveries: Deliveries,
): Promise<Listing> {
  const owned = query.get("owned");
  const cursor = query.get("cursor");
  check(owned === null || (owned === "1" && cursor === null));
  const documents = cursor === null ? db.index() : [];
  const used = db.used;
  if (owned === "1") return { used, quota: QUOTA, documents, incomplete: false };
  const { byOwner, nextCursor } = sharedPage(db, cursor);
  const shared = Promise.all(
    Array.from(byOwner, async ([owner, refs]) => {
      if (owner === actor.id) return [];
      try {
        const res = await internal(env.LIBRARY, owner, "/summaries", {
          actorId: actor.id,
          ids: [...refs.keys()],
        });
        check(res.ok);
        const entries = (await res.json()) as Entry[];
        const visible = new Set(entries.map((entry) => entry.id));
        // Only a successful owner read can retire a revoked, expired or deleted address.
        for (const [id, stamp] of refs) {
          if (visible.has(id)) continue;
          const key = inboxKey(owner, id);
          if (db.kv.get(key) === stamp) db.kv.delete(key);
        }
        return entries;
      } catch {
        return null;
      }
    }),
  );
  // Only the first shared page retries deliveries (at most 40 owners + 4 deliveries).
  const [batches] = await Promise.all([shared, cursor === null && deliveries.retry()]);
  for (const entries of batches) {
    if (entries) documents.push(...entries);
  }
  return { used, quota: QUOTA, documents, incomplete: batches.includes(null), nextCursor };
}

export async function changeAccess(
  db: Documents,
  env: Env,
  id: string,
  epoch: number,
  actor: Principal,
  body: Record<string, unknown>,
  deliveries: Deliveries,
  notify: (doc: RecordData) => void,
): Promise<ShareResult> {
  const can = scope(db, id, actor.id, epoch).permissions;
  let action: unknown = body;
  let token: string | undefined;
  let recipient: string | undefined;
  switch (body.type) {
    case "grant": {
      allowed(can.manageMembers && can.share);
      check(typeof body.userId === "string" && accountId.test(body.userId));
      const profile = await internal(env.LIBRARY, body.userId, "/lookup");
      const account = (await profile.json()) as AccessActor | null;
      check(
        account?.id === body.userId,
        404,
        "unknown_user",
        "没有找到这个账号，请确认对方已登录并复制了完整账号 ID",
      );
      action = { type: "grant", name: account.name, userId: account.id, role: body.role };
      recipient = account.id;
      break;
    }
    case "createLink": {
      token = randomToken();
      action = {
        type: "createLink",
        id: crypto.randomUUID(),
        digest: await sha256(token),
        role: body.role,
        expiresAt: body.expiresAt,
      };
      break;
    }
    case "redeemLink": {
      check(typeof body.token === "string" && /^[\w-]{43}$/.test(body.token));
      action = { type: "redeemLink", digest: await sha256(body.token) };
      recipient = actor.id;
      break;
    }
    case "review": {
      check(typeof body.createdAt === "number" && typeof body.role === "string");
      if (body.approve === true && typeof body.userId === "string") recipient = body.userId;
      break;
    }
  }
  function apply() {
    const now = Date.now();
    let delivery: ReturnType<typeof queueDelivery> | undefined;
    db.modify(
      id,
      (doc) => {
        checkDocument(doc, epoch);
        allowed(actor.expiresAt > now && !db.kv.get("revoked:" + actor.sid));
        doc.access = applyAccessAction(doc.access, actor, action, now);
        if (recipient && recipient !== doc.owner && db.can(doc, recipient).read) {
          delivery = queueDelivery(db, doc, recipient);
        }
      },
      false,
    );
    return delivery;
  }
  // Revocations must not depend on the availability of the alarm API.
  const delivery = recipient ? await deliveries.commit(apply) : apply();
  notify(db.load(id));
  await Promise.all([delivery && deliveries.deliver(delivery), deliveries.retry()]);
  const access = scope(db, id, actor.id, epoch);
  return { access, token };
}
