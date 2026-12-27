import {
  inspectVaultBackup,
  MAX_LOCAL_ENVELOPE,
  MAX_LOCAL_FILE,
  type BackupSource,
} from "./vault-backup";
import { api, ApiError } from "../client/api";
import { fromBase64, textBytes, toBase64 } from "../shared/encoding";
import {
  MAX_ARCHIVE,
  MAX_ATTACHMENT,
  MAX_MARKDOWN,
  type ArchiveData,
  type DocRef,
  type Entry,
} from "../shared/model";
import { beginVault, hasPasskey, openVault, VaultError, type VaultSession } from "./crypto";

type Attachment = { name: string; dataBase64: string };
type Draft = { title: string; markdown: string; assets: Attachment[] };
type Limit = "ok" | "markdown" | "archive" | "blocked";

function capacity(markdown: string, envelopeBytes: number): Limit {
  if (envelopeBytes > MAX_LOCAL_ENVELOPE) return "blocked";
  if (envelopeBytes > MAX_ARCHIVE) return "archive";
  return textBytes(markdown) > MAX_MARKDOWN ? "markdown" : "ok";
}

function draftLimit(draft: Draft, session: VaultSession): Limit {
  if (draft.markdown.length + draft.title.length > (MAX_LOCAL_ENVELOPE * 3) / 4) return "blocked";
  // Count already-validated Base64 without serializing every attachment on each edit.
  let bytes = textBytes(JSON.stringify({ ...draft, assets: [] }));
  for (const [index, { name, dataBase64 }] of draft.assets.entries()) {
    bytes +=
      (index ? 1 : 0) + textBytes(JSON.stringify({ name, dataBase64: "" })) + dataBase64.length;
  }
  return capacity(draft.markdown, session.envelopeBytes(bytes));
}

type View = {
  phase: "start" | "backup" | "confirm" | "locked" | "open" | "locking" | "invalid";
  code: string;
  draft: Draft | null;
  hasKey: boolean;
  restoring: boolean;
  limit: Limit;
  backupStatus: "idle" | "requested" | "checking" | "verified" | "mismatch";
  backingUp: boolean;
  busy: boolean;
  saving: boolean;
  attaching: boolean;
  dirty: boolean;
  version: number;
  error: string;
  saveError: string;
};

function safeName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    !!name.trim() &&
    name.length <= 255 &&
    !/[\\/\p{Cc}\p{Bidi_Control}]/u.test(name) &&
    name !== "." &&
    name !== ".."
  );
}

// Fail closed on unknown fields. Saving a partial projection could destroy newer archive data.
function readDraft(data: Record<string, unknown>): Draft {
  const { title, markdown, assets } = data;
  if (
    Object.keys(data).length !== 3 ||
    typeof title !== "string" ||
    /[\r\n]/.test(title) ||
    typeof markdown !== "string" ||
    !Array.isArray(assets) ||
    assets.length > 100
  ) {
    throw new VaultError("INVALID_ARCHIVE");
  }
  for (const asset of assets) {
    if (
      !asset ||
      Object.keys(asset).length !== 2 ||
      !safeName(asset.name) ||
      typeof asset.dataBase64 !== "string" ||
      asset.dataBase64.length > Math.ceil(MAX_ATTACHMENT / 3) * 4
    )
      throw new VaultError("INVALID_ARCHIVE");
    const bytes = fromBase64(asset.dataBase64);
    if (bytes.length > MAX_ATTACHMENT || toBase64(bytes) !== asset.dataBase64)
      throw new VaultError("INVALID_ARCHIVE");
  }
  return { title, markdown, assets };
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.download = name;
    link.href = url;
    link.rel = "noopener";
    link.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function matches(entry: Entry, ref: DocRef) {
  return (
    entry.owner === ref.owner &&
    entry.id === ref.id &&
    entry.kind === "vault" &&
    entry.role === "owner" &&
    entry.trashed === false &&
    Number.isSafeInteger(entry.version) &&
    entry.version > 0
  );
}

function saveMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === "count_limit") return "文档数量已达上限。请先下载密文备份，再整理文档库。";
    if (error.status === 409 || error.status === 412)
      return "文档库已有其他版本。请下载并核对密文备份，再返回文档库打开最新版本。";
    if (error.status === 413 || error.status === 507)
      return "归档过大或空间不足。请先备份，再减少附件或清理空间。";
    if (error.status === 401 || error.status === 403)
      return "当前账号无法保存。请先备份，再检查登录状态。";
  }
  return "未能确认保存结果。更改仍在本页，请检查网络后重试或下载密文备份。";
}

function unlockMessage(error: unknown) {
  if (error instanceof VaultError) {
    if (error.code === "PASSKEY_UNAVAILABLE")
      return "通行密钥验证取消或设备不支持 PRF。请重试，或改用离线恢复码。";
    if (error.code === "BACKUP_REQUIRED") return "恢复码与刚才显示的不一致，请检查离线备份。";
    if (error.code === "AUTH_FAILED") return "无法解锁。请检查恢复码、账号及文档是否匹配。";
    if (error.code === "INVALID_ARCHIVE") return "归档内容格式异常或超出大小限制。请保留原件。";
  }
  return "无法读取归档，请检查浏览器加密支持或归档格式。原件未修改。";
}

// All changes publish synchronously. Async jobs must check their generation before exposing data.
export class VaultWorkspace {
  private view: View;
  private listeners = new Set<() => void>();
  private setup?: ReturnType<typeof beginVault>;
  private imported?: Draft;
  private session?: VaultSession;
  private envelope = "";
  private generation = 0;
  private revision = 0;
  private sealedRevision = 0;
  private sealing?: { revision: number; result: Promise<string> };
  // Locked, in-memory fallback if sealing fails or exceeds the in-memory budget.
  private rescue?: Draft;
  private active = false;
  private stored?: (entry: Entry) => void;

  constructor(
    private readonly ref: DocRef,
    initial: ArchiveData | null,
    private source?: BackupSource,
  ) {
    this.view = {
      phase: initial || source ? "locked" : "start",
      draft: null,
      code: "",
      hasKey: source?.hasKey ?? false,
      restoring: !!source,
      limit: "ok",
      backupStatus: "idle",
      backingUp: false,
      busy: false,
      saving: false,
      attaching: false,
      dirty: false,
      version: initial?.version ?? 0,
      error: "",
      saveError: "",
    };
    if (
      source &&
      (initial || source.documentId === ref.id || source.envelope.length > MAX_LOCAL_ENVELOPE)
    ) {
      this.view.phase = "invalid";
      this.view.error = "恢复副本必须使用新的文档标识。";
      return;
    }
    if (initial) {
      try {
        if (
          !matches(initial, ref) ||
          typeof initial.envelope !== "string" ||
          initial.envelope.length > MAX_ARCHIVE
        )
          throw new Error();
        this.view.hasKey = hasPasskey(initial.envelope);
        this.envelope = initial.envelope;
      } catch {
        this.view.phase = "invalid";
        this.view.error = "归档身份、版本或格式异常。请返回文档库重新打开，原件未修改。";
      }
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = () => this.view;

  mount(stored: (entry: Entry) => void) {
    this.active = true;
    this.stored = stored;
    return () => {
      this.active = false;
      this.generation++;
      this.session?.lock();
      this.stored = undefined;
      this.rescue = undefined;
      this.imported = undefined;
      this.setup = undefined;
    };
  }

  private update(patch: Partial<View>) {
    if (!this.active) return;
    this.view = { ...this.view, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  private get context() {
    return { accountId: this.ref.owner, documentId: this.ref.id };
  }

  start() {
    if (this.view.busy || (this.view.phase !== "start" && this.view.phase !== "confirm")) return;
    try {
      this.setup = beginVault();
      this.update({ phase: "backup", code: this.setup.recoveryCode, error: "" });
    } catch {
      this.update({ error: "当前环境不支持安全加密。请在安全连接下使用现代浏览器。" });
    }
  }

  confirmBackup() {
    this.update({ phase: "confirm", code: "", error: "" });
  }

  async unlock(code: string, passkey: boolean) {
    const { phase, busy } = this.view;
    if (busy || (phase !== "confirm" && phase !== "locked")) return;
    const generation = ++this.generation;
    const restoring = !!this.source;
    const localOnly = restoring && this.view.limit !== "ok";
    this.update({ busy: true, error: "" });
    let candidate: VaultSession | undefined;
    try {
      let draft: Draft;
      if (phase === "confirm") {
        if (restoring && !this.imported) throw new VaultError("LOCKED");
        draft = this.imported ?? { title: "", markdown: "", assets: [] };
        const created = await this.setup!.create(this.context, code, draft, passkey);
        candidate = created.session;
        if (this.generation !== generation) return;
        this.envelope = created.envelope;
        this.setup = undefined;
        this.imported = undefined;
        this.source = undefined;
      } else {
        const opened = await openVault(
          this.source
            ? { accountId: this.ref.owner, documentId: this.source.documentId }
            : this.context,
          this.source?.envelope ?? this.envelope,
          passkey ? { passkey: true } : { recoveryCode: code },
        );
        candidate = opened.session;
        if (this.generation !== generation) return;
        draft = this.rescue ?? readDraft(opened.archive);
        this.rescue = undefined;
        if (this.source) {
          // Never adopt the source session or its envelope as the writable document.
          const limit = capacity(draft.markdown, this.source.envelope.length);
          this.setup = beginVault();
          this.imported = draft;
          this.update({ phase: "backup", busy: false, code: this.setup.recoveryCode, limit });
          return;
        }
      }
      const limit = draftLimit(draft, candidate);
      this.session = candidate;
      candidate = undefined;
      this.update({
        phase: "open",
        draft,
        busy: false,
        restoring: false,
        limit,
        dirty: phase === "confirm" || this.view.dirty,
        hasKey: hasPasskey(this.envelope),
      });
      if (restoring && !localOnly && limit === "ok") void this.save();
    } catch (error) {
      if (generation === this.generation) this.update({ busy: false, error: unlockMessage(error) });
    } finally {
      candidate?.lock();
    }
  }

  change(patch: Partial<Draft>) {
    if (!this.view.draft || !this.session) return;
    const draft = { ...this.view.draft, ...patch };
    const limit = draftLimit(draft, this.session);
    this.revision++;
    this.update({ draft, limit, dirty: true, error: "", backupStatus: "idle" });
  }

  async attach(file: File) {
    if (!this.view.draft || this.view.attaching) return;
    if (
      !safeName(file.name) ||
      file.size > MAX_ATTACHMENT ||
      this.view.draft.assets.length >= 100
    ) {
      this.update({ error: "请检查文件名。单个附件最多 8 MB，每篇最多 100 个。" });
      return;
    }
    const generation = this.generation;
    this.update({ attaching: true, error: "" });
    try {
      const data = new Uint8Array(await file.arrayBuffer());
      if (generation !== this.generation || !this.view.draft) return;
      if (data.length !== file.size) throw new Error();
      const assets = [...this.view.draft.assets, { name: file.name, dataBase64: toBase64(data) }];
      if (
        (textBytes(JSON.stringify({ ...this.view.draft, assets })) * 4) / 3 + 4096 >
        MAX_ARCHIVE
      ) {
        this.update({ error: "添加后密文将接近或超过 16 MB，请选择更小的文件。" });
        return;
      }
      this.change({ assets });
    } catch {
      if (generation === this.generation) this.update({ error: "无法读取文件，未添加附件。" });
    } finally {
      if (generation === this.generation) this.update({ attaching: false });
    }
  }

  extract(index: number) {
    const asset = this.view.draft?.assets[index];
    if (!asset || !window.confirm("将下载未加密的文件。请确认保存位置安全。")) return;
    try {
      download(
        new Blob([fromBase64(asset.dataBase64)], { type: "application/octet-stream" }),
        asset.name,
      );
    } catch {
      this.update({ error: "无法下载附件，请检查浏览器下载权限。" });
    }
  }

  private sealCurrent(): Promise<string> {
    if (this.view.limit === "blocked") return Promise.reject(new VaultError("INVALID_ARCHIVE"));
    const revision = this.revision;
    if (this.sealedRevision === revision) return Promise.resolve(this.envelope);
    if (this.sealing?.revision === revision) return this.sealing.result;
    if (!this.session || !this.view.draft) return Promise.reject(new VaultError("LOCKED"));
    const result = this.session
      .seal(this.view.draft)
      .then((envelope) => {
        if (this.revision === revision) {
          this.envelope = envelope;
          this.sealedRevision = revision;
        }
        return envelope;
      })
      .finally(() => {
        if (this.sealing?.revision === revision) this.sealing = undefined;
      });
    this.sealing = { revision, result };
    return result;
  }

  async lock() {
    const { phase, draft, attaching } = this.view;
    if (phase === "locking" || phase === "invalid") return;
    const generation = ++this.generation;
    this.setup = undefined;
    this.imported = undefined;
    const cleared = { draft: null, code: "", busy: false, attaching: false, error: "" };
    if (!draft || !this.session) {
      this.update({
        ...cleared,
        phase: this.envelope || this.source ? "locked" : "start",
        error: this.view.error,
      });
      return;
    }
    const session = this.session;
    const result = this.sealCurrent();
    this.session = undefined;
    this.update({ ...cleared, phase: "locking" });
    let error = attaching ? "锁定已中止读取，请解锁后重新添加附件。" : "";
    try {
      await result;
    } catch {
      if (generation !== this.generation) return;
      this.rescue = draft;
      error =
        this.view.limit === "blocked"
          ? "超限草稿仅保留在内存中。请解锁并精简，切勿关闭。"
          : "本次加密失败，未保存内容只留在本页内存。请立即解锁重试，切勿关闭。";
    } finally {
      session.lock();
    }
    if (generation === this.generation) this.update({ phase: "locked", error });
  }

  async backup() {
    if (
      this.source ||
      !this.envelope ||
      this.view.attaching ||
      this.view.limit === "blocked" ||
      this.view.backupStatus === "checking" ||
      this.view.backingUp
    )
      return;
    this.update({ backingUp: true, backupStatus: "idle" });
    const revision = this.revision;
    const generation = this.generation;
    try {
      const envelope = await this.sealCurrent();
      if (!this.active || revision !== this.revision || generation !== this.generation) {
        if (this.active && generation === this.generation)
          this.update({ error: "内容已更改，请重新下载备份。" });
        return;
      }
      if (envelope.length > MAX_LOCAL_ENVELOPE) throw new Error();
      const file = new Blob([JSON.stringify({ ...this.context, envelope })], {
        type: "application/json",
      });
      if (file.size > MAX_LOCAL_FILE) throw new Error();
      download(file, this.ref.id + ".twvault");
      this.update({ error: "", backupStatus: "requested" });
    } catch {
      if (generation === this.generation)
        this.update({ error: "备份失败，请解锁后重试，切勿关闭本页。" });
    } finally {
      this.update({ backingUp: false });
    }
  }

  async verifyBackup(file: File) {
    if (this.view.backupStatus === "idle" || this.view.backupStatus === "checking") return;
    const revision = this.revision;
    this.update({ backupStatus: "checking" });
    const inspected = await inspectVaultBackup(file, this.ref.owner);
    if (revision !== this.revision) return;
    const verified =
      "source" in inspected &&
      inspected.source.documentId === this.ref.id &&
      inspected.source.envelope === this.envelope;
    this.update({ backupStatus: verified ? "verified" : "mismatch" });
  }

  async save() {
    const { saving, dirty, version, attaching } = this.view;
    if (saving || !dirty || !this.view.draft || attaching) return;
    if (this.view.limit !== "ok") return;
    const revision = this.revision;
    this.update({ saving: true, saveError: "" });
    let entry: Entry;
    let timer: number | undefined;
    try {
      const envelope = await this.sealCurrent();
      if (!this.active) return;
      if (envelope.length > MAX_ARCHIVE) {
        this.update({
          saveError: "密文超过云端 16 MB 限制，请保留本页，精简正文或移除附件后重试。",
        });
        return;
      }
      const pending = api.saveVault(this.ref, envelope, version);
      const timeout = new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error()), 30000);
      });
      entry = await Promise.race([pending, timeout]);
      if (!matches(entry, this.ref) || entry.version <= version) throw new Error();
    } catch (error) {
      this.update({ saveError: saveMessage(error) });
      return;
    } finally {
      window.clearTimeout(timer);
      this.update({ saving: false });
    }
    if (!this.active) return;
    this.update({ version: entry.version, dirty: this.revision !== revision });
    this.stored?.(entry);
  }
}
