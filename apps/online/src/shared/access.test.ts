// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  AccessError,
  applyAccessAction,
  capabilities,
  initialAccess,
  permissions,
  publicAccess,
  roles,
  type Access,
  type AccessAction,
  type MemberRole,
} from "./access";

const now = 1_810_000_000_000;
const digest = "a".repeat(64);
const second = "B".repeat(43);
const initial = initialAccess("owner");
const invitation = {
  type: "createLink",
  role: "editor",
  id: "invite",
  digest,
  expiresAt: now + 1000,
} as const;
const redeem = { type: "redeemLink", digest } as const;
const remove = { type: "remove", userId: "guest" } as const;
const review = { type: "review", userId: "guest", approve: true } as const;
const request = { type: "request", role: "editor", reason: " Please review " } as const;
const actor = (id: string) => ({ id, name: "Name " + id });
const act = (state: Access, id: string, action: AccessAction, time = now) =>
  applyAccessAction(state, actor(id), action, time);
const grant = (state: Access, userId: string, role: MemberRole, by = "owner") =>
  act(state, by, { type: "grant", userId, role, name: actor(userId).name });
const managed = grant(initial, "admin", "manager");
const linked = act(managed, "admin", invitation);
const joined = act(linked, "guest", redeem);

describe("per-document capabilities", () => {
  it("starts with only the owner and never treats an anonymous caller as a requester", () => {
    expect(publicAccess(initial, "owner", now)).toMatchObject({
      permissions: { role: "owner", edit: true, manageMembers: true, manageSettings: true },
      members: [],
      requests: [],
      links: [],
    });
    expect(permissions(initial, "guest", now)).toMatchObject({
      role: null,
      read: false,
      edit: false,
      requestAccess: true,
      requestEdit: true,
    });
    for (const id of ["", " ", "email@example.com", "bad\n", "a".repeat(129)]) {
      expect(() => initialAccess(id)).toThrow(AccessError);
      expect(Object.values(permissions(initial, id, now)).some(Boolean)).toBe(false);
      expect(() => act(initial, id, request)).toThrow("forbidden");
    }
  });

  it("binds grants by case-sensitive immutable ID, never by name or object key", () => {
    const acl = grant(initial, "__proto__", "viewer");
    expect(permissions(acl, "__proto__", now).role).toBe("viewer");
    expect(permissions(acl, "__PROTO__", now).role).toBeNull();
    expect(permissions(acl, "constructor", now).read).toBe(false);
    expect(() => applyAccessAction(acl, { id: "other", name: "Name owner" }, remove, now)).toThrow(
      "forbidden",
    );
  });

  it.each(roles)("computes the default %s role and each independent threshold", (role) => {
    const acl = role === "owner" ? initial : grant(initial, role, role);
    const result = permissions(acl, role, now);
    const edits = ["editor", "manager", "owner"].includes(role);
    expect(result).toMatchObject({
      role,
      read: true,
      edit: edits,
      comment: role !== "viewer",
      history: edits,
      share: role === "owner" || role === "manager",
      manageSettings: role === "owner",
    });
    for (const key of capabilities) {
      for (const minimum of roles) {
        const changed = act(acl, "owner", { type: "settings", patch: { [key]: minimum } });
        expect(permissions(changed, role, now)).toEqual({
          ...result,
          [key]: roles.indexOf(role) >= roles.indexOf(minimum),
        });
      }
    }
  });

  it("reserves manager appointments and changes for the owner", () => {
    const acl = grant(managed, "peer", "manager");
    expect(() => grant(acl, "owner", "viewer")).toThrow("forbidden");
    expect(() => act(acl, "owner", { type: "remove", userId: "owner" })).toThrow("forbidden");
    expect(() => grant(acl, "guest", "manager", "admin")).toThrow("forbidden");
    for (const userId of ["admin", "peer", "owner"]) {
      expect(() => act(acl, "admin", { type: "remove", userId })).toThrow("forbidden");
      expect(() => grant(acl, userId, "editor", "admin")).toThrow("forbidden");
    }
    expect(() => act(acl, "admin", { type: "settings", patch: { copy: "viewer" } })).toThrow(
      "forbidden",
    );
    expect(permissions(grant(acl, "guest", "editor", "admin"), "guest", now).edit).toBe(true);
  });

  it("does not turn forwarding a URL into delegation authority", () => {
    const acl = act(joined, "owner", { type: "settings", patch: { share: "viewer" } });
    expect(permissions(acl, "guest", now).share).toBe(true);
    expect(() => grant(acl, "another", "viewer", "guest")).toThrow("forbidden");
    expect(() => act(acl, "guest", invitation)).toThrow("forbidden");
    expect(() => act(acl, "guest", { type: "revokeLink", id: invitation.id })).toThrow("forbidden");
  });
});

describe("temporary invitations", () => {
  it("requires a match and checks expiry on redemption and subsequent reads", () => {
    expect(permissions(linked, "guest", now).read).toBe(false);
    expect(() => act(linked, "guest", { ...redeem, digest: second })).toThrow("forbidden");
    expect(() => act(linked, "guest", redeem, invitation.expiresAt)).toThrow("forbidden");
    expect(permissions(joined, "guest", invitation.expiresAt - 1).edit).toBe(true);
    expect(permissions(joined, "guest", invitation.expiresAt).read).toBe(false);
    expect(publicAccess(joined, "owner", invitation.expiresAt).links).toEqual([]);
    expect(act(joined, "guest", redeem)).toEqual(joined);
    expect(() => act(linked, "owner", { ...invitation, id: "another" })).toThrow("invalid_action");
    expect(() => act(linked, "owner", { ...invitation, digest: second })).toThrow("invalid_action");
  });

  it("revokes redeemed access immediately while retaining unrelated direct access", () => {
    const direct = grant(linked, "guest", "commenter");
    const upgraded = act(direct, "guest", redeem);
    expect(permissions(upgraded, "guest", now).role).toBe("editor");
    const revoked = act(upgraded, "owner", { type: "revokeLink", id: invitation.id });
    expect(permissions(revoked, "guest", now).role).toBe("commenter");
    expect(permissions(upgraded, "guest", invitation.expiresAt).role).toBe("commenter");
    expect(() => act(revoked, "guest", redeem)).toThrow("forbidden");
    expect(permissions(act(upgraded, "guest", redeem), "guest", now).role).toBe("editor");
  });

  it("blocks replay of every existing invite after removal, even at the same timestamp", () => {
    const other = { ...invitation, id: "other", digest: second };
    const removed = act(act(joined, "owner", other), "admin", remove);
    expect(permissions(removed, "guest", now).read).toBe(false);
    for (const value of [digest, second]) {
      expect(() => act(removed, "guest", { ...redeem, digest: value })).toThrow("forbidden");
    }
    const readded = grant(removed, "guest", "viewer");
    expect(() => act(readded, "guest", redeem)).toThrow("forbidden");
    expect(permissions(act(removed, "someone", redeem), "someone", now).edit).toBe(true);
    const fresh = act(removed, "owner", { ...invitation, id: "fresh", digest: "f".repeat(64) });
    expect(
      permissions(act(fresh, "guest", { ...redeem, digest: "f".repeat(64) }), "guest", now).edit,
    ).toBe(true);
  });

  it("does not resurrect rights after a downgrade or loss of issuer authority", () => {
    const downgraded = grant(joined, "guest", "viewer");
    expect(permissions(downgraded, "guest", now).role).toBe("viewer");
    expect(() => act(downgraded, "guest", redeem)).toThrow("forbidden");
    const demoted = grant(joined, "admin", "editor");
    expect(permissions(grant(demoted, "admin", "manager"), "guest", now).read).toBe(false);
    const restricted = act(joined, "owner", { type: "settings", patch: { share: "owner" } });
    expect(() => grant(restricted, "guest", "editor", "admin")).toThrow("forbidden");
    expect(() => act(restricted, "admin", invitation)).toThrow("forbidden");
    expect(restricted.links).toEqual([]);
  });
});

describe("requests, decisions and privacy", () => {
  it("grants only the pending role and consumes each request exactly once", () => {
    const pending = act(managed, "guest", { type: "request", role: "viewer" });
    expect(permissions(pending, "guest", now).read).toBe(false);
    expect(() => act(pending, "guest", request)).toThrow("forbidden");
    expect(() => act(pending, "guest", review)).toThrow("forbidden");
    expect(() => act(pending, "admin", { ...review, role: "editor" })).toThrow("forbidden");
    const viewed = act(pending, "admin", review);
    expect(permissions(viewed, "guest", now)).toMatchObject({
      role: "viewer",
      requestAccess: false,
      requestEdit: true,
    });
    expect(() => act(viewed, "admin", review)).toThrow("forbidden");
    const upgrade = act(viewed, "guest", request, now + 1);
    expect(() => act(upgrade, "admin", { ...review, createdAt: now })).toThrow("forbidden");
    expect(permissions(act(upgrade, "owner", review, now + 2), "guest", now + 3).edit).toBe(true);
    const rejected = act(upgrade, "admin", { ...review, approve: false }, now + 2);
    expect(permissions(rejected, "guest", now + 3).role).toBe("viewer");
    expect(rejected.requests).toEqual([]);
    expect(act(upgrade, "admin", remove).requests).toEqual([]);
  });

  it("disables pending and future requests without removing members", () => {
    const pending = act(joined, "other", request);
    const stopped = act(pending, "owner", { type: "settings", patch: { allowRequests: false } });
    expect(stopped.requests).toEqual([]);
    expect(() => act(stopped, "other", request)).toThrow("forbidden");
    expect(permissions(stopped, "guest", now).edit).toBe(true);
  });

  it("clears sharing on private-only transition without restoring grants on unlock", () => {
    const confidential = act(act(joined, "other", request), "owner", {
      type: "settings",
      patch: { privateOnly: true },
    });
    expect(confidential).toMatchObject({ requests: [], members: [], links: [] });
    expect(permissions(confidential, "owner", now)).toMatchObject({
      share: false,
      manageMembers: false,
      edit: true,
    });
    expect(() => grant(confidential, "guest", "viewer")).toThrow("forbidden");
    expect(() => act(confidential, "owner", invitation)).toThrow("forbidden");
    expect(() => act(confidential, "guest", redeem)).toThrow("forbidden");
    expect(() => act(confidential, "guest", request)).toThrow("forbidden");
    const reopened = act(confidential, "owner", {
      type: "settings",
      patch: { privateOnly: false },
    });
    expect(permissions(reopened, "admin", now).read).toBe(false);
  });

  it("keeps a personal vault permanently owner-only even for an owner settings action", () => {
    const vault = initialAccess("owner", { personalVault: true });
    expect(permissions(vault, "owner", now)).toMatchObject({
      edit: true,
      share: false,
      manageSettings: false,
      manageMembers: false,
    });
    expect(Object.values(permissions(vault, "guest", now)).some(Boolean)).toBe(false);
    expect(() => act(vault, "owner", { type: "settings", patch: { privateOnly: false } })).toThrow(
      "forbidden",
    );
    expect(() => act(vault, "owner", invitation)).toThrow("forbidden");
    expect(() => grant(vault, "admin", "manager")).toThrow("forbidden");
    expect(() => act(vault, "guest", request)).toThrow("forbidden");
    expect(() => permissions({ ...vault, settings: initial.settings }, "guest", now)).toThrow(
      "invalid_state",
    );
  });

  it("projects only the caller's request or manager metadata and never serializes digests", () => {
    const pending = act(act(joined, "other", request), "outsider", request);
    const self = publicAccess(pending, "other", now);
    expect(self).toMatchObject({
      members: [],
      links: [],
      settings: null,
      requests: [{ userId: "other", name: "Name other", reason: "Please review" }],
    });
    expect(publicAccess(pending, "guest", now)).toMatchObject({
      members: [],
      links: [],
      requests: [],
      settings: null,
    });
    const manager = publicAccess(pending, "admin", now);
    expect(manager.requests).toHaveLength(2);
    expect(manager.links).toEqual([
      { id: "invite", role: "editor", expiresAt: invitation.expiresAt },
    ]);
    expect(manager.members.map((member) => member.userId)).toEqual(["admin", "guest"]);
    expect(JSON.stringify(manager)).not.toContain(digest);
    expect(JSON.stringify(publicAccess(act(pending, "owner", remove), "owner", now))).not.toContain(
      "guest",
    );
    manager.members.length = 0;
    manager.requests.length = 0;
    expect(publicAccess(pending, "admin", now).members).toHaveLength(2);
    expect(pending.requests).toHaveLength(2);
  });
});

describe("runtime validation", () => {
  it("rejects malformed JSON and forged identity or policy fields with no state mutation", () => {
    const snapshot = structuredClone(joined);
    for (const value of [
      null,
      [],
      {},
      { type: "constructor" },
      { ...remove, ownerId: "guest" },
      { type: "grant", userId: "x", role: "owner", name: "X" },
      { type: "grant", userId: "x", role: "viewer", name: "\u202Eadmin" },
      { ...invitation, role: "manager" },
      { ...invitation, digest: "raw" },
      { ...invitation, id: "new", digest: second, expiresAt: now },
      { ...invitation, id: "new", digest: second, expiresAt: now + 31 * 86_400_000 },
      { ...redeem, token: "leak" },
      { ...request, userId: "forged" },
      { ...request, reason: "x".repeat(501) },
      { ...request, role: "manager" },
      { ...review, approve: "false" },
      { type: "settings", patch: { privateOnly: 0 } },
      { type: "settings", patch: { share: "everyone" } },
      { type: "settings", patch: JSON.parse('{"__proto__":{"share":"viewer"}}') },
    ]) {
      expect(() => applyAccessAction(joined, actor("owner"), value, now)).toThrow("invalid_action");
    }
    expect(joined).toEqual(snapshot);
  });

  it("fails closed on corrupt policy, duplicate identity or invalid time", () => {
    for (const value of [
      { ...joined, settings: { ...joined.settings, share: "invalid" } },
      { ...joined, members: [...joined.members, ...joined.members] },
      { ...joined, members: [{ userId: "owner", role: "manager", name: "Name" }] },
      { ...joined, links: [...joined.links, ...joined.links] },
    ]) {
      expect(() => permissions(value as Access, "guest", now)).toThrow("invalid_state");
    }
    expect(() => permissions(joined, "guest", NaN)).toThrow("invalid_state");
  });

  it("bounds pending requests and still permits rejection at capacity", () => {
    let acl = initial;
    for (let i = 0; i < 100; i++) acl = act(acl, "user_" + i, request);
    expect(() => act(acl, "guest", request)).toThrow("limit_reached");
    expect(
      act(acl, "owner", { ...review, userId: "user_0", approve: false }).requests,
    ).toHaveLength(99);
  });

  it("reserves space for downgrade and removal even when an invitation is at capacity", () => {
    const acl = {
      ...joined,
      links: joined.links.map((link) => ({
        ...link,
        blocked: Array.from({ length: 254 }, (_, index) => "former_" + index),
      })),
    };
    expect(() => act(acl, "new", redeem)).toThrow("limit_reached");
    const downgraded = grant(acl, "guest", "viewer");
    const removed = act(downgraded, "admin", remove);
    expect(permissions(removed, "guest", now).read).toBe(false);
    expect(() => act(removed, "guest", redeem)).toThrow("forbidden");
    const revoked = act(removed, "owner", { type: "revokeLink", id: invitation.id });
    expect(permissions(grant(revoked, "new", "viewer"), "new", now).read).toBe(true);
  });
});
