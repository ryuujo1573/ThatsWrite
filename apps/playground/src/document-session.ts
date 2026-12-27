import { t } from "@thatswrite/core";
import {
  connectDocuments,
  newId,
  type DocumentStore,
  type Draft,
  type RecentFile,
} from "./document-store.js";
import { describeProblem, markdownOf, readMarkdown, type LocalFile } from "./local-files.js";
import type { LinkedHandle } from "./file-links.js";
import { SAMPLE_DOCS, type SampleDoc } from "./sample-docs.js";
import { notesText, sampleText } from "./localized-samples.js";

export interface WorkDocument {
  id: string;
  title: string;
  text: string;
  saved: string;
  sample?: SampleDoc;
  file?: LocalFile;
  recentId?: string;
  edited?: boolean;
}

export interface PaneState {
  layout: "edit" | "split" | "dual";
  secondary: boolean;
  readOnly: boolean;
}

export const notesId = "side-notes";
export const dirty = (doc: WorkDocument) => doc.text !== doc.saved;

export function sampleDoc(sample: SampleDoc, id = sample.id): WorkDocument {
  const text = sampleText(sample);
  return { id, sample, title: t(sample.title), text, saved: text };
}

function notesDoc(): WorkDocument {
  const text = notesText();
  return { id: notesId, title: t("侧边速记"), text, saved: text };
}

export function localizeSample(doc: WorkDocument): WorkDocument {
  if (doc.file || (!doc.sample && doc.id !== notesId)) return doc;
  const pristine = doc.sample ? sampleDoc(doc.sample, doc.id) : notesDoc();
  // A clean-looking buffer after Undo may still have a live redo stack.
  return doc.edited || dirty(doc) ? { ...doc, title: pristine.title } : pristine;
}

export interface Workspace {
  docs: WorkDocument[];
  activeId: string;
  panes: PaneState;
}

export interface Startup extends Workspace {
  recovery?: Recovery;
  recent: RecentFile[];
  otherDrafts: Draft[];
  notice?: { text: string; error?: boolean };
  grant?: { handle: LinkedHandle; id?: string };
}

export function freshWorkspace(): Startup {
  const doc = new URLSearchParams(location.search).get("doc");
  const active = SAMPLE_DOCS.find((sample) => sample.id === doc) ?? SAMPLE_DOCS[0]!;
  return {
    docs: [...SAMPLE_DOCS.map((sample) => sampleDoc(sample)), notesDoc()],
    activeId: /^#(?:open(?:=|$)|protocol=)/.test(location.hash) ? "blank" : active.id,
    panes: { layout: "edit", secondary: false, readOnly: false },
    recent: [],
    otherDrafts: [],
  };
}

type TabEntry = Pick<WorkDocument, "id" | "title" | "recentId"> & {
  sampleId?: string;
  untitled?: boolean;
  linkId?: string;
  draftId?: string;
};

interface Tab {
  activeId: string;
  panes: PaneState;
  entries: TabEntry[];
  // Only populated on page exit if IndexedDB has not yet acknowledged the last edit.
  pending?: Draft[];
  obsolete?: string[];
}

export type BackupState = "pending" | "ready" | "failed";
type Backups = Map<string, Draft>;

const tabPrefix = "thatswrite:tab:v1:";

function parseTab(raw: string): Tab {
  const tab: Tab = JSON.parse(raw);
  // A partial exit checkpoint must never be replayed as an empty workspace
  // or used to retire the last readable drafts in IndexedDB.
  if (
    typeof tab?.activeId !== "string" ||
    !["edit", "split", "dual"].includes(tab.panes?.layout) ||
    typeof tab.panes.secondary !== "boolean" ||
    typeof tab.panes.readOnly !== "boolean" ||
    !Array.isArray(tab.entries) ||
    !tab.entries.every((item) => typeof item?.id === "string" && typeof item.title === "string") ||
    !tab.entries.some((item) => item.id === tab.activeId) ||
    (tab.pending !== undefined &&
      (!Array.isArray(tab.pending) ||
        !tab.pending.every(
          (row) =>
            typeof row?.id === "string" &&
            typeof row.title === "string" &&
            typeof row.text === "string" &&
            typeof row.saved === "string" &&
            (!row.file ||
              (typeof row.file.name === "string" && typeof row.file.raw === "string")) &&
            tab.entries.some((item) => item.draftId === row.id),
        ))) ||
    (tab.obsolete !== undefined &&
      (!Array.isArray(tab.pending) ||
        !Array.isArray(tab.obsolete) ||
        !tab.obsolete.every((id) => typeof id === "string")))
  ) {
    throw new Error("Invalid tab");
  }
  return tab;
}

// A duplicated tab can inherit both history.state and sessionStorage. Give
// it its own drafts rather than having it retire the original window's backup.
async function ownTab(key: string) {
  if (!navigator.locks) return true;
  return new Promise<boolean>((resolve) => {
    void navigator.locks
      .request(key, { ifAvailable: true }, (lock) => {
        resolve(!!lock);
        if (lock)
          return new Promise<void>((release) => {
            window.addEventListener("pagehide", () => release(), { once: true });
          });
      })
      .catch(() => resolve(true));
  });
}

async function activeTabs() {
  const snapshot = await navigator.locks?.query().catch(() => undefined);
  return new Set(snapshot?.held?.map((lock) => lock.name));
}

function changes(previous: Backups, next: Backups) {
  const removed: string[] = [];
  const added: Draft[] = [];
  for (const [docId, row] of previous) if (row !== next.get(docId)) removed.push(row.id);
  for (const [docId, row] of next) if (row !== previous.get(docId)) added.push(row);
  return { removed, added };
}

export class Recovery {
  private planned: Backups;
  private tab?: Tab;
  private running = false;
  private writing?: Backups;
  private report?: (status: BackupState) => void;
  status: BackupState = "ready";

  constructor(
    readonly store: DocumentStore,
    private readonly key: string,
    private committed: Backups,
    planned = committed,
  ) {
    this.planned = new Map(planned);
  }

  // A resumed draft replaces the exact version selected in the file menu.
  resume(docId: string, row: Draft) {
    this.committed.set(docId, row);
    this.planned.set(docId, row);
    this.writing?.set(docId, row);
  }

  async available(rows: Draft[]) {
    const owned = new Set(
      [...this.committed.values(), ...this.planned.values(), ...(this.writing?.values() ?? [])].map(
        (item) => item.id,
      ),
    );
    const active = await activeTabs();
    return rows.filter(
      (row) =>
        !owned.has(row.id) && !(row.owner && row.owner !== this.key && active.has(row.owner)),
    );
  }

  retry() {
    void this.commit();
  }

  restoreHistoryState() {
    const token = this.key.slice(tabPrefix.length);
    if (history.state?.thatsWriteTab !== token) {
      history.replaceState({ ...history.state, thatsWriteTab: token }, "");
    }
  }

  update({ docs, activeId, panes }: Workspace, report: (status: BackupState) => void) {
    this.report = report;
    const next: Backups = new Map();
    const entries = docs.map((doc) => {
      const { id, title, file, text, saved, recentId } = doc;
      if (dirty(doc)) {
        const row = this.planned.get(id);
        next.set(
          id,
          row &&
            row.owner === this.key &&
            row.text === text &&
            row.saved === saved &&
            row.file === file &&
            row.recentId === recentId
            ? row
            : {
                id: newId(),
                owner: this.key,
                updated: Date.now(),
                title,
                text,
                saved,
                file,
                recentId,
              },
        );
      }
      return {
        id,
        title,
        recentId,
        untitled: !file && !doc.sample && id !== notesId,
        sampleId: doc.sample?.id,
        linkId: file?.linkId,
        draftId: next.get(id)?.id,
      };
    });
    this.tab = { activeId, panes, entries };
    this.planned = next;
    void this.commit();
  }

  private setStatus(status: BackupState) {
    if (this.status === status) return;
    this.status = status;
    this.report?.(status);
  }

  // Only one transaction at a time. Edits arriving during a write coalesce into
  // the next version, including edits made while a system Save prompt is open.
  private async commit() {
    if (this.running || !this.tab) return;
    this.running = true;
    try {
      for (;;) {
        const next = this.planned;
        const { removed, added } = changes(this.committed, next);
        if (!removed.length && !added.length) break;
        this.setStatus("pending");
        this.writing = next;
        await this.store.replaceDrafts(removed, added);
        this.committed = next;
        this.writing = undefined;
      }
      this.restoreHistoryState();
      sessionStorage.setItem(this.key, JSON.stringify(this.tab));
      this.setStatus("ready");
    } catch {
      this.setStatus("failed");
    } finally {
      this.writing = undefined;
      this.running = false;
    }
  }

  // The browser may abandon asynchronous work on refresh. Only serialize
  // uncommitted text here, never file handles or the whole document library.
  checkpoint() {
    if (this.status === "ready" || !this.tab) return true;
    try {
      const { removed, added } = changes(this.committed, this.planned);
      if (this.writing) removed.push(...changes(this.writing, this.planned).removed);
      const tab = { ...this.tab, pending: added, obsolete: removed };
      sessionStorage.setItem(
        this.key,
        JSON.stringify(tab, (key, value) => (key === "handle" ? undefined : value)),
      );
      return true;
    } catch {
      return false;
    }
  }
}

export async function readRecent(item: RecentFile): Promise<LocalFile> {
  if (item.handle) return readMarkdown(item.handle);
  if (typeof item.raw !== "string") throw new Error("Missing local copy");
  return { name: item.name, raw: item.raw };
}

export async function hasReadAccess(handle: LinkedHandle) {
  return !handle.queryPermission || (await handle.queryPermission({ mode: "read" })) === "granted";
}

export function draftDocument(row: Draft, id: string): WorkDocument {
  return {
    id,
    edited: true,
    title: row.title,
    text: row.text,
    saved: row.saved,
    file: row.file,
    recentId: row.recentId,
  };
}

// Recover the exact pending batch after a reload, even if the previous
// transaction finished after pagehide. Existing committed handles win.
function withPending(tab: Tab, rows: Draft[], recent: RecentFile[]) {
  if (!tab.pending) return rows;
  const pending = tab.pending.filter((row) => !rows.some((existing) => existing.id === row.id));
  for (const row of pending) {
    const item = recent.find((entry) => entry.id === row.recentId);
    if (row.file && item?.handle) row.file.handle = item.handle;
  }
  const removed = tab.obsolete ?? [];
  return [...pending, ...rows.filter((row) => !removed.includes(row.id))];
}

async function restore(tab: Tab, startup: Startup, drafts: Draft[], current: Backups) {
  const docs: WorkDocument[] = [];
  const issues: string[] = [];
  for (const item of tab.entries) {
    const sample = SAMPLE_DOCS.find((s) => s.id === item.sampleId);
    const draft = drafts.find((row) => row.id === item.draftId);
    const recent = startup.recent.find((row) => row.id === item.recentId);
    const isActive =
      item.id === tab.activeId || (item.id === notesId && tab.panes.layout === "dual");
    if (draft) {
      current.set(item.id, draft);
      docs.push(localizeSample({ ...draftDocument(draft, item.id), sample }));
      // Never replace the original disk snapshot when resuming a dirty file.
      // The Save check must still compare against what the user actually edited.
      const handle = draft.file?.handle;
      if (isActive && handle) {
        try {
          if (!(await hasReadAccess(handle))) {
            issues.push(t("已恢复草稿，原文件需重新授权。"));
          } else if ((await readMarkdown(handle)).raw !== draft.file?.raw) {
            issues.push(t("磁盘文件已变化，保留了未保存的草稿。请另存为或下载副本。"));
          }
        } catch {
          issues.push(t("无法读取原文件，已保留草稿。请另存为或下载副本。"));
        }
      }
    } else if (recent) {
      try {
        if (recent.handle && !(await hasReadAccess(recent.handle))) {
          if (isActive) startup.grant = { handle: recent.handle, id: item.linkId };
          continue;
        }
        const file = await readRecent(recent);
        const text = markdownOf(file.raw);
        docs.push({
          id: item.id,
          title: file.name,
          file: { ...file, linkId: item.linkId },
          text,
          saved: text,
          recentId: recent.id,
        });
      } catch (error) {
        issues.push(describeProblem(error, t("无法恢复部分文件，请从「最近打开」重试。")));
      }
    } else if (sample) {
      docs.push(sampleDoc(sample, item.id));
    } else if (item.untitled && !item.draftId) {
      docs.push({ id: item.id, title: item.title, text: "", saved: "" });
    }
    if (item.draftId && !draft)
      issues.push(t("有草稿已在其他窗口更新或移除，请查看「文件」中的本机草稿。"));
  }
  for (const sample of SAMPLE_DOCS) {
    if (!docs.some((doc) => doc.sample === sample)) {
      docs.push(sampleDoc(sample, docs.some((doc) => doc.id === sample.id) ? newId() : sample.id));
    }
  }
  if (!docs.some((doc) => doc.id === notesId)) docs.push(notesDoc());
  startup.docs = docs;
  startup.activeId =
    docs.find((doc) => doc.id === tab.activeId && doc.id !== notesId)?.id ??
    docs.find((doc) => doc.sample?.id === "blank")!.id;
  startup.panes = tab.panes;
  if (issues.length) startup.notice = { text: [...new Set(issues)].join(" "), error: true };
  else if (current.size)
    startup.notice = { text: t("已恢复 {n} 份未保存的草稿，原文件未更改。", { n: current.size }) };
}

// Complete startup before mounting CodeMirror. Late reads can never overwrite
// typing or steal focus from an explicit URL or a file delivered by launchQueue.
export async function loadWorkspace(): Promise<Startup> {
  const startup = freshWorkspace();
  let tab: Tab | undefined;
  try {
    const launch = /^#(?:open(?:=|$)|protocol=)/.test(location.hash);
    const token = (!launch && history.state?.thatsWriteTab) || newId();
    let key = tabPrefix + token;
    const saved = sessionStorage.getItem(key);
    if (saved !== null) tab = parseTab(saved);
    const store = await connectDocuments();
    const [recent, drafts] = await Promise.all([store.recents(), store.drafts()]);
    startup.recent = recent;
    const duplicate = !(await ownTab(key));
    if (duplicate) {
      key = tabPrefix + newId();
      await ownTab(key);
    }
    const planned: Backups = new Map();
    if (tab) await restore(tab, startup, withPending(tab, drafts, recent), planned);
    // Replay an interrupted write through the normal queue only after restoring
    // the UI. A quota failure cannot hide the newest recoverable text.
    const committed: Backups = new Map();
    if (!duplicate) {
      for (const [id, row] of planned) {
        if (drafts.includes(row)) committed.set(id, row);
      }
      for (const row of drafts) {
        if (tab?.obsolete?.includes(row.id)) committed.set("obsolete:" + row.id, row);
      }
    }
    const recovery = new Recovery(store, key, committed, planned);
    recovery.restoreHistoryState();
    startup.recovery = recovery;
    startup.otherDrafts = await recovery.available(drafts);
  } catch {
    // Never replace a session we could not read with a blank workspace.
    if (tab?.pending?.length && !startup.recovery) {
      await restore(tab, startup, tab.pending, new Map());
    }
    startup.notice = {
      text: t("无法读取本机记录，旧数据未清除。请先保存文件或下载副本。"),
      error: true,
    };
  }
  return startup;
}
