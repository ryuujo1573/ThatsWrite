/** Document-scoped policy. Identity, time and link digests come from the Worker. */
export const roles = ["viewer", "commenter", "editor", "manager", "owner"] as const;
export type Role = (typeof roles)[number];
export type MemberRole = Exclude<Role, "owner">;
export type LinkRole = Exclude<MemberRole, "manager">;
export type RequestRole = "viewer" | "editor";

export const capabilities = [
  "comment",
  "copy",
  "export",
  "print",
  "download",
  "share",
  "history",
] as const;
export type Capability = (typeof capabilities)[number];
export type AccessSettings = Record<Capability, Role> & {
  privateOnly: boolean;
  allowRequests: boolean;
};

export interface AccessActor {
  id: string;
  name: string;
}
interface Account {
  userId: string;
  name: string;
}
export interface AccessMember extends Account {
  role: Role;
}
export interface AccessRequest extends Account {
  role: RequestRole;
  reason: string;
  createdAt: number;
}
export interface PublicLink {
  id: string;
  role: LinkRole;
  expiresAt: number;
}
interface Invitation extends PublicLink {
  digest: string;
  createdBy: string;
  redeemed: Account[];
  blocked: string[];
}

/** Server storage only. Direct membership and temporary link grants are independent. */
export interface Access {
  readonly ownerId: string;
  /** Fixed at creation by the storage layer. Not part of the editable settings. */
  readonly personalVault?: true;
  members: (Account & { role: MemberRole })[];
  links: Invitation[];
  requests: AccessRequest[];
  settings: AccessSettings;
}

export type Permissions = Record<Capability, boolean> & {
  role: Role | null;
  read: boolean;
  edit: boolean;
  manageMembers: boolean;
  manageSettings: boolean;
  requestAccess: boolean;
  requestEdit: boolean;
};
export interface PublicAccess {
  permissions: Permissions;
  members: AccessMember[];
  requests: AccessRequest[];
  links: PublicLink[];
  settings: AccessSettings | null;
}

/** createLink and redeemLink are internal commands. Never accept digests from clients. */
export type AccessAction =
  | ({ type: "grant"; role: MemberRole } & Account)
  | { type: "remove"; userId: string }
  | ({ type: "createLink"; digest: string } & PublicLink)
  | { type: "revokeLink"; id: string }
  | { type: "redeemLink"; digest: string }
  | { type: "request"; role: RequestRole; reason?: string }
  | { type: "review"; userId: string; approve: boolean; createdAt?: number; role?: RequestRole }
  | { type: "settings"; patch: Partial<AccessSettings> };

export class AccessError extends Error {
  constructor(readonly code: "invalid_action" | "invalid_state" | "forbidden" | "limit_reached") {
    super(code);
    this.name = "AccessError";
  }
}

const defaults: AccessSettings = {
  privateOnly: false,
  allowRequests: true,
  comment: "commenter",
  copy: "editor",
  export: "editor",
  print: "editor",
  download: "editor",
  share: "manager",
  history: "editor",
};

function validId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function validDigest(value: unknown): value is string {
  return typeof value === "string" && /^(?:[0-9a-f]{64}|[A-Za-z0-9_-]{43})$/.test(value);
}

function validTime(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    value.trim().length > 0 &&
    !/[\p{Cc}\p{Bidi_Control}]/u.test(value)
  );
}

function validReason(value: unknown): value is string {
  return typeof value === "string" && value.length <= 500 && !/[\p{Bidi_Control}]/u.test(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype
  );
}

function validRole(value: unknown): value is Role {
  return roles.some((role) => value === role);
}

function memberRole(value: unknown): value is MemberRole {
  return validRole(value) && value !== "owner";
}

function linkRole(value: unknown): value is LinkRole {
  return memberRole(value) && value !== "manager";
}

function requestRole(value: unknown): value is RequestRole {
  return value === "viewer" || value === "editor";
}

function validPatch(value: unknown): value is Partial<AccessSettings> {
  return (
    record(value) &&
    Object.keys(value).length > 0 &&
    Object.entries(value).every(([key, setting]) =>
      key === "privateOnly" || key === "allowRequests"
        ? typeof setting === "boolean"
        : capabilities.some((capability) => key === capability) && validRole(setting),
    )
  );
}

function validAction(action: unknown): action is AccessAction {
  if (!record(action) || !Object.hasOwn(action, "type")) return false;
  const only = (...keys: string[]) =>
    Object.keys(action).every((key) => key === "type" || keys.includes(key));
  switch (action.type) {
    case "grant":
      return (
        only("userId", "name", "role") &&
        validId(action.userId) &&
        validName(action.name) &&
        memberRole(action.role)
      );
    case "remove":
      return only("userId") && validId(action.userId);
    case "createLink":
      return (
        only("id", "digest", "role", "expiresAt") &&
        validId(action.id) &&
        validDigest(action.digest) &&
        linkRole(action.role) &&
        validTime(action.expiresAt)
      );
    case "revokeLink":
      return only("id") && validId(action.id);
    case "redeemLink":
      return only("digest") && validDigest(action.digest);
    case "request":
      return (
        only("role", "reason") &&
        requestRole(action.role) &&
        (!Object.hasOwn(action, "reason") || validReason(action.reason))
      );
    case "review":
      return (
        only("userId", "approve", "createdAt", "role") &&
        validId(action.userId) &&
        typeof action.approve === "boolean" &&
        (!Object.hasOwn(action, "createdAt") || validTime(action.createdAt)) &&
        (!Object.hasOwn(action, "role") || requestRole(action.role))
      );
    case "settings":
      return only("patch") && validPatch(action.patch);
    default:
      return false;
  }
}

function unique(ids: string[]): boolean {
  return new Set(ids).size === ids.length;
}

/** Reject corrupt snapshots, including ambiguous ownership, before making a decision. */
function checkState(access: Access, now: number) {
  const account = (value: Account) =>
    value && validId(value.userId) && value.userId !== access.ownerId && validName(value.name);
  const accounts = (values: Account[]) =>
    Array.isArray(values) && values.every(account) && unique(values.map((value) => value.userId));
  if (
    !validTime(now) ||
    !access ||
    !validId(access.ownerId) ||
    !validPatch(access.settings) ||
    !Object.keys(defaults).every((key) => Object.hasOwn(access.settings, key)) ||
    (Object.hasOwn(access, "personalVault") &&
      (access.personalVault !== true || !access.settings.privateOnly)) ||
    !accounts(access.members) ||
    !access.members.every((member) => memberRole(member.role)) ||
    !accounts(access.requests) ||
    !access.requests.every(
      (request) =>
        requestRole(request.role) && validTime(request.createdAt) && validReason(request.reason),
    ) ||
    !Array.isArray(access.links) ||
    !access.links.every(
      (link) =>
        link &&
        validId(link.id) &&
        validDigest(link.digest) &&
        linkRole(link.role) &&
        validTime(link.expiresAt) &&
        validId(link.createdBy) &&
        accounts(link.redeemed) &&
        Array.isArray(link.blocked) &&
        link.blocked.every(validId) &&
        unique([...link.blocked, ...link.redeemed.map((user) => user.userId)]),
    ) ||
    !unique(access.links.map((link) => link.id)) ||
    !unique(access.links.map((link) => link.digest)) ||
    (access.settings.privateOnly &&
      (access.members.length > 0 || access.links.length > 0 || access.requests.length > 0)) ||
    (!access.settings.allowRequests && access.requests.length > 0)
  ) {
    throw new AccessError("invalid_state");
  }
}

export function initialAccess(ownerId: string, options: { personalVault?: boolean } = {}): Access {
  if (!validId(ownerId)) throw new AccessError("invalid_state");
  const access: Access = {
    ownerId,
    members: [],
    links: [],
    requests: [],
    settings: { ...defaults },
  };
  if (!options.personalVault) return access;
  return {
    ...access,
    personalVault: true,
    settings: { ...defaults, privateOnly: true, allowRequests: false },
  };
}

function meets(role: Role | null, minimum: Role): boolean {
  return role !== null && roles.indexOf(role) >= roles.indexOf(minimum);
}

/** A link cannot outlive its issuer's authority to invite. */
function activeLinks(access: Access, now: number): Invitation[] {
  if (access.settings.privateOnly) return [];
  const issuers = new Set([access.ownerId]);
  if (meets("manager", access.settings.share)) {
    for (const member of access.members) {
      if (member.role === "manager") issuers.add(member.userId);
    }
  }
  return access.links.filter((link) => link.expiresAt > now && issuers.has(link.createdBy));
}

function effectiveMembers(access: Access, links: Invitation[]) {
  const result = new Map<string, AccessMember>();
  if (!access.settings.privateOnly) {
    for (const { userId, name, role } of access.members) result.set(userId, { userId, name, role });
    for (const link of links) {
      for (const { userId, name } of link.redeemed) {
        if (!meets(result.get(userId)?.role ?? null, link.role)) {
          result.set(userId, { userId, name, role: link.role });
        }
      }
    }
  }
  return result;
}

function evaluate(access: Access, actorId: string, now: number) {
  checkState(access, now);
  const links = activeLinks(access, now);
  const members = effectiveMembers(access, links);
  const role = actorId === access.ownerId ? "owner" : (members.get(actorId)?.role ?? null);
  const allowed = (key: Capability) => meets(role, access.settings[key]);
  const canRequest =
    validId(actorId) &&
    !access.settings.privateOnly &&
    access.settings.allowRequests &&
    !access.requests.some((request) => request.userId === actorId);
  const decision: Permissions = {
    role,
    read: role !== null,
    edit: meets(role, "editor"),
    comment: allowed("comment"),
    copy: allowed("copy"),
    export: allowed("export"),
    print: allowed("print"),
    download: allowed("download"),
    history: allowed("history"),
    share: !access.settings.privateOnly && allowed("share"),
    manageMembers: !access.settings.privateOnly && meets(role, "manager"),
    manageSettings: role === "owner" && !access.personalVault,
    requestAccess: canRequest && role === null,
    requestEdit: canRequest && !meets(role, "editor"),
  };
  return { permissions: decision, members, links };
}

export function permissions(access: Access, actorId: string, now: number): Permissions {
  return evaluate(access, actorId, now).permissions;
}

/** The only ACL projection for clients. Never expose the owner ID, digests or denial lists. */
export function publicAccess(access: Access, actorId: string, now: number): PublicAccess {
  const { permissions: can, members, links } = evaluate(access, actorId, now);
  const manage = can.manageMembers;
  return {
    permissions: can,
    members: manage ? [...members.values()] : [],
    links: manage ? links.map(({ id, role, expiresAt }) => ({ id, role, expiresAt })) : [],
    requests: access.requests
      .filter((request) => manage || request.userId === actorId)
      .map(({ userId, name, role, reason, createdAt }) => ({
        userId,
        name,
        role,
        reason,
        createdAt,
      })),
    settings: manage || can.manageSettings ? { ...access.settings } : null,
  };
}

function requirePermission(condition: unknown): asserts condition {
  if (!condition) throw new AccessError("forbidden");
}

// Removing a member invalidates every outstanding invitation for that account,
// including invitations they have not presented yet. A new invitation is independent.
function blockLinks(links: Invitation[], userId: string): Invitation[] {
  return links.map((link) => ({
    ...link,
    redeemed: link.redeemed.filter((user) => user.userId !== userId),
    blocked: link.blocked.includes(userId) ? link.blocked : [...link.blocked, userId],
  }));
}

/** Validate an untrusted JSON command, authorize it against the latest state and return a new ACL. */
export function applyAccessAction(
  access: Access,
  actor: AccessActor,
  action: unknown,
  now: number,
): Access {
  requirePermission(actor && validId(actor.id) && validName(actor.name));
  if (!validAction(action)) throw new AccessError("invalid_action");
  const { permissions: can, members, links } = evaluate(access, actor.id, now);
  const next: Access = { ...access, links };
  const canInvite = can.manageMembers && can.share;
  function clearRequest(userId: string) {
    next.requests = next.requests.filter((request) => request.userId !== userId);
  }
  function changeMember(userId: string, grant?: { name: string; role: MemberRole }) {
    const current = members.get(userId);
    requirePermission(can.manageMembers && userId !== access.ownerId && userId !== actor.id);
    requirePermission(
      can.role === "owner" || (current?.role !== "manager" && grant?.role !== "manager"),
    );
    requirePermission(grant ? canInvite : current);
    next.members = next.members.filter((member) => member.userId !== userId);
    if (grant) next.members.push({ userId, name: grant.name, role: grant.role });
    if (!grant || (current && !meets(grant.role, current.role))) {
      next.links = blockLinks(next.links, userId);
    }
    clearRequest(userId);
  }

  switch (action.type) {
    case "settings":
      requirePermission(can.manageSettings);
      next.settings = { ...access.settings, ...action.patch };
      if (next.settings.privateOnly) {
        next.members = [];
        next.links = [];
      }
      if (next.settings.privateOnly || !next.settings.allowRequests) next.requests = [];
      break;
    case "grant":
      changeMember(action.userId, action);
      break;
    case "remove":
      changeMember(action.userId);
      break;
    case "createLink": {
      requirePermission(canInvite);
      const { id, role, digest, expiresAt } = action;
      if (
        expiresAt <= now ||
        expiresAt - now > 30 * 86_400_000 ||
        access.links.some((link) => link.id === id || link.digest === digest)
      ) {
        throw new AccessError("invalid_action");
      }
      next.links.push({
        id,
        role,
        digest,
        expiresAt,
        createdBy: actor.id,
        redeemed: [],
        blocked: [],
      });
      break;
    }
    case "revokeLink":
      requirePermission(can.manageMembers && links.some((link) => link.id === action.id));
      next.links = links.filter((link) => link.id !== action.id);
      break;
    case "redeemLink": {
      const link = links.find((candidate) => candidate.digest === action.digest);
      requirePermission(link && !link.blocked.includes(actor.id));
      if (!meets(can.role, link.role)) {
        const user = { userId: actor.id, name: actor.name };
        next.links = links.map((candidate) =>
          candidate === link ? { ...link, redeemed: [...link.redeemed, user] } : candidate,
        );
        const pending = access.requests.find((request) => request.userId === actor.id);
        if (pending && meets(link.role, pending.role)) clearRequest(actor.id);
      }
      break;
    }
    case "request":
      requirePermission(action.role === "viewer" ? can.requestAccess : can.requestEdit);
      next.requests = [
        ...access.requests,
        {
          userId: actor.id,
          name: actor.name,
          role: action.role,
          reason: action.reason?.trim() ?? "",
          createdAt: now,
        },
      ];
      break;
    case "review": {
      requirePermission(
        can.manageMembers && access.settings.allowRequests && actor.id !== action.userId,
      );
      const request = access.requests.find((candidate) => candidate.userId === action.userId);
      requirePermission(
        request &&
          (action.createdAt === undefined || action.createdAt === request.createdAt) &&
          (action.role === undefined || action.role === request.role),
      );
      if (action.approve) {
        requirePermission(!meets(members.get(request.userId)?.role ?? null, request.role));
        changeMember(request.userId, request);
      } else clearRequest(request.userId);
      break;
    }
  }
  // Persist revocation even if a manager is later reinstated or the policy relaxed.
  next.links = activeLinks(next, now);
  const remaining = effectiveMembers(next, next.links);
  // Count an account only once so revocation/downgrade always works at the limit.
  if (
    next.links.length > 16 ||
    next.requests.length > 100 ||
    remaining.size > 100 ||
    next.links.some((link) => new Set([...link.blocked, ...remaining.keys()]).size > 256)
  ) {
    throw new AccessError("limit_reached");
  }
  return next;
}
