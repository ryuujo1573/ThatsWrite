import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { EditorView } from "@codemirror/view";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  CloudCheck,
  CloudOff,
  History,
  ListTree,
  LoaderCircle,
  MessageSquare,
  Paperclip,
  Share2,
  Star,
  UserRound,
  Users,
  X,
} from "lucide-react";
import {
  calloutPlugin,
  codeBlockPlugin,
  focusPlugin,
  insertImage,
  insertLink,
  mathBlockPlugin,
  outlinePlugin,
  recommendedPlugins,
  tableEditingPlugin,
  taskListPlugin,
  writingStatsPlugin,
  type EditorMode,
  type ThatsWriteEditorInstance,
  type ThatsWritePlugin,
} from "@thatswrite/core";
import { SuspendEditorPopovers, ThatsWriteEditor, ThatsWriteView } from "@thatswrite/react";
import { api, ApiError, explain, get, post, request } from "../client/api.js";
import { safeName } from "../client/export.js";
import { createCollaborationPlugin } from "../collab/binding.js";
import { createRoom, type Room } from "../collab/room.js";
import {
  bytesLabel,
  docLink,
  docPath,
  MAX_ATTACHMENT,
  type Asset,
  type DocData,
  type Entry,
  type User,
} from "../shared/model.js";
import {
  Avatar,
  Loading,
  Mark,
  Notice,
  Options,
  Privacy,
  Sheet,
  ThemeSwitch,
  Warning,
} from "./chrome.js";
import { Attachments, downloadBlob, NewLink, Outline, Shortcuts } from "./Details.js";
import { DocumentMenu, type DialogName, type Panel } from "./DocumentMenu.js";
import { hasReviewDrafts, LocalComments, LocalVersionName, ReviewPanels } from "./ReviewPanels.js";
import { SharingPanel } from "./SharingPanel.js";
import "./document.css";

const Editor = memo(ThatsWriteEditor);
const panels = { outline: "文档大纲", notes: "评论", assets: "文档附件", history: "版本历史" };
const dialogs = { keys: "快捷键", link: "插入链接", info: "文档与隐私", share: "分享与权限" };
const roles = {
  owner: "所有者",
  manager: "管理员",
  editor: "可编辑",
  viewer: "可查看",
  commenter: "可评论",
};
const syncNames = {
  synced: "已同步",
  saving: "保存中",
  offline: "离线",
  blocked: "同步暂停",
  connecting: "连接中",
};
const basePlugins = [
  ...recommendedPlugins,
  outlinePlugin(),
  taskListPlugin(),
  mathBlockPlugin(),
  tableEditingPlugin(),
  calloutPlugin(),
];
const copyPlugin = codeBlockPlugin();
const focus = focusPlugin();
const stats = writingStatsPlugin();
const narrow = () => window.matchMedia("(max-width: 899px)").matches;
interface Props {
  initial: DocData;
  user: User;
  onClose: () => void;
}

type TitleDraft = { previous: string; title: string; saving?: boolean };
function hasTitle(draft: TitleDraft | null) {
  return !!draft && !!draft.title.trim() && draft.title.trim() !== draft.previous;
}

function Title({
  doc,
  save,
  editable,
  draft,
  set,
}: {
  doc: DocData;
  save: () => void;
  editable: boolean;
  draft: TitleDraft | null;
  set: (draft: TitleDraft | null) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const returnOnCancel = useRef(false);
  const editing = !!draft;
  useEffect(() => {
    if (editing) {
      field.current?.focus();
      field.current?.select();
    } else if (returnOnCancel.current) {
      returnOnCancel.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [editing]);
  if (!editable)
    return (
      <span className="od-doc-title" title={doc.title}>
        {doc.title}
      </span>
    );
  if (!draft)
    return (
      <button
        ref={trigger}
        className="od-doc-title"
        title="重命名文档"
        onClick={() => set({ title: doc.title, previous: doc.title })}
      >
        {doc.title}
      </button>
    );
  return (
    <input
      className="od-doc-title"
      aria-label="文档标题"
      maxLength={128}
      ref={field}
      value={draft.title}
      disabled={draft.saving}
      onChange={(e) => set({ ...draft, title: e.target.value })}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
        if (e.key === "Escape") {
          e.preventDefault();
          returnOnCancel.current = true;
          set(null);
        }
      }}
    />
  );
}

export function DocumentPage(props: Props) {
  return (
    <RoomHost
      key={JSON.stringify([props.user.id, docLink(props.initial), props.initial.epoch])}
      {...props}
    />
  );
}

// Awareness allocates a timer. Construct it only in a committed effect, with
// a fresh instance for every setup, including StrictMode's second setup.
function RoomHost({ initial, user, onClose }: Props) {
  const [seed] = useState(initial);
  const [room, setRoom] = useState<Room | null>(null);
  const changed = useRef<(() => void) | null>(null);
  useEffect(() => {
    const next = createRoom(seed, () => changed.current?.(), user.id);
    setRoom(next);
    return next.destroy;
  }, [seed, user.id]);
  return room ? (
    <DocumentSession initial={seed} user={user} onClose={onClose} room={room} changed={changed} />
  ) : (
    <Loading label="正在准备编辑器" />
  );
}

function DocumentSession({
  initial,
  user,
  onClose,
  room,
  changed,
}: Props & { room: Room; changed: RefObject<(() => void) | null> }) {
  const [doc, update] = useState(initial);
  const [dialog, show] = useState<DialogName | null>(null);
  const [panel, setPanel] = useState<Panel | null>(() =>
    window.innerWidth >= 1180 ? "outline" : null,
  );
  const [mobile, setMobile] = useState(narrow);
  const [mode, setMode] = useState<EditorMode>("pure");
  const [focusOn, focusMode] = useState(false);
  const [message, say] = useState("");
  const [error, warn] = useState("");
  const [quote, setQuote] = useState("");
  const [busy, pending] = useState(false);
  const [position, setPosition] = useState(0);
  const [sourceVersion, touched] = useReducer((n) => n + 1, 0);
  const [printable, print] = useState<string | null>(null);
  const [invalid, invalidate] = useState(false);
  const [verified, verify] = useState(-1);
  const [drafts] = useState(() => new Map<string | null, string>());
  const [titleDraft, setTitleDraft] = useState<TitleDraft | null>(null);
  const titleRef = useRef<TitleDraft | null>(null);
  function setTitle(value: TitleDraft | null) {
    titleRef.current = value;
    setTitleDraft(value);
  }
  const [restoring, setRestoring] = useState(false);
  const [backupFailed, setBackupFailed] = useState(false);
  const [route] = useState(() => location.hash);
  const mounted = useRef(false);
  const here = () => mounted.current && !room.doc.isDestroyed && location.hash === route;
  // Keep leave and asynchronous restore checks in sync with the latest input,
  // including changes made before React commits the next render.
  const uncommitted = () => room.dirty || hasTitle(titleRef.current) || hasReviewDrafts(drafts);
  const [activeMenu, menu] = useState<string | null>(null);
  const clear = useCallback(() => say(""), []);
  const toolbar = useRef<HTMLInputElement>(null);
  const editor = useRef<ThatsWriteEditorInstance | null>(null);
  const latest = useRef(0);
  const path = docPath(initial);
  const [, redraw] = useReducer((n) => n + 1, 0);
  const blocked = room.status === "blocked";
  const current =
    verified === room.metadataGeneration &&
    !invalid &&
    (room.status === "synced" || room.status === "saving");
  const rights = doc.access.permissions;
  const can = current
    ? rights
    : { ...rights, copy: false, print: false, export: false, download: false };
  const edit = can.edit && !blocked && !invalid && !restoring;
  const synced = room.status === "synced";
  const syncIssue = room.status === "offline" || blocked;
  const pendingNotes = doc.notes.filter((n) => !n.parent && !n.resolved).length;
  const permissionsChanged = initial.access.permissions.edit !== can.edit;
  const stopped = invalid || blocked || permissionsChanged || !rights.read;
  const endpoint = path + "/assets/";
  const plugins = useMemo(() => {
    const policy: ThatsWritePlugin = {
      name: "document-assets",
      allowImagePreview: (src) =>
        src.startsWith(endpoint) && /^[a-f0-9-]{36}\/inline$/.test(src.slice(endpoint.length)),
    };
    const collaboration = createCollaborationPlugin(room.doc, room.awareness);
    const selection: ThatsWritePlugin = {
      name: "selection",
      cmExtensions: [
        EditorView.updateListener.of((tr) => {
          if (tr.selectionSet || tr.docChanged) setPosition(tr.state.selection.main.head);
          if (tr.docChanged) touched();
        }),
      ],
    };
    return [...basePlugins, policy, selection, collaboration, stats];
  }, [room, endpoint]);
  const extensions = useMemo(
    () => [...plugins, ...(can.copy ? [copyPlugin] : []), ...(focusOn ? [focus] : [])],
    [plugins, can.copy, focusOn],
  );

  async function refresh() {
    if (!here() || room.status === "blocked" || invalid) return;
    const ticket = ++latest.current;
    const generation = room.metadataGeneration;
    try {
      const meta = await get<DocData>(path + "/metadata");
      if (!here() || ticket !== latest.current) return;
      if (meta.epoch !== initial.epoch || meta.trashed || !meta.access.permissions.read) {
        invalidate(true);
        return;
      }
      update((old) => ({
        ...meta,
        snapshot: initial.snapshot,
        ...(meta.version < old.version ? { title: old.title, version: old.version } : {}),
      }));
      verify(generation);
    } catch (e) {
      if (!here() || ticket !== latest.current) return;
      if (e instanceof ApiError && [401, 403, 404, 409].includes(e.status)) invalidate(true);
      else warn(explain(e));
    }
  }
  useLayoutEffect(() => {
    mounted.current = true;
    changed.current = () => void refresh();
    return () => {
      mounted.current = false;
      changed.current = null;
      ++latest.current;
    };
  }, [room, changed]);
  useEffect(() => {
    const abort = room.subscribe(redraw);
    room.connect();
    const onVisible = () => {
      if (!document.hidden) {
        room.retry();
        void refresh();
      }
    };
    let wasNarrow = narrow();
    const resize = () => {
      const small = narrow();
      if (wasNarrow !== small) {
        wasNarrow = small;
        setPanel(null);
        setMobile(small);
      }
    };
    const beforeLeaving = (event: BeforeUnloadEvent) => {
      if (uncommitted()) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    const changing = (event: HashChangeEvent) => {
      if (
        !uncommitted() ||
        !event.oldURL ||
        window.confirm("还有未保存的标题、正文、版本名或评论。离开后将无法找回，确认离开？")
      )
        return;
      event.stopImmediatePropagation();
      history.replaceState(null, "", event.oldURL);
    };
    window.addEventListener("beforeunload", beforeLeaving);
    window.addEventListener("hashchange", changing, true);
    window.addEventListener("online", onVisible);
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      abort();
      window.removeEventListener("beforeunload", beforeLeaving);
      window.removeEventListener("hashchange", changing, true);
      window.removeEventListener("online", onVisible);
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [room]);
  useEffect(() => {
    if (room.status !== "synced" || room.version <= doc.version) return;
    const timer = window.setTimeout(() => void refresh(), 800);
    return () => window.clearTimeout(timer);
  }, [room.status, room.version, doc.version]);
  useEffect(() => {
    document.title = (stopped ? "同步已停止" : doc.title) + " · ThatsWrite";
  }, [doc.title, stopped]);
  useEffect(() => {
    if (panel === "history" && !can.history) setPanel(null);
  }, [panel, can.history]);
  useEffect(() => {
    if (here() && !uncommitted() && permissionsChanged && !invalid && !blocked && !restoring)
      location.reload();
  }, [permissionsChanged, room.dirty, invalid, blocked, restoring]);
  const initialText = useMemo(
    () => (stopped ? "" : room.doc.getText("markdown").toString()),
    [room, stopped],
  );
  const viewText = () => room.doc.getText("markdown").toString();
  function preparePrint() {
    if (can.print && !stopped) flushSync(() => print(viewText()));
  }
  useEffect(() => {
    if (stopped) return;
    function keyboard(e: KeyboardEvent) {
      if (e.isComposing) return;
      if (!e.metaKey && !e.ctrlKey) return;
      const key = e.key.toLowerCase();
      if (key === "s" && !e.shiftKey) {
        e.preventDefault();
        if (edit) void save();
      }
      if (key === "p") {
        e.preventDefault();
        if (can.print) window.print();
        else say("所有者已限制打印");
      }
    }
    function after() {
      print(null);
    }
    window.addEventListener("keydown", keyboard);
    window.addEventListener("beforeprint", preparePrint);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("keydown", keyboard);
      window.removeEventListener("beforeprint", preparePrint);
      window.removeEventListener("afterprint", after);
    };
  }, [can.print, edit, stopped, room]);
  async function save() {
    try {
      await room.flush();
      if (room.status === "synced") say("正文已同步");
      else warn("正在重新连接，请保留本页");
    } catch {
      warn(room.error || "同步失败，请检查网络后再试");
    }
  }
  async function leave() {
    if (room.dirty && !blocked && room.status !== "offline") {
      try {
        await room.flush();
      } catch {
        /* The hash guard will ask before discarding. */
      }
    }
    if (here()) onClose();
  }
  function openPanel(name: Panel) {
    if (name === "notes") {
      const state = editor.current?.view.state;
      setQuote(
        state
          ? state.sliceDoc(
              state.selection.main.from,
              Math.min(state.selection.main.to, state.selection.main.from + 500),
            )
          : "",
      );
    }
    if (name === "history" || name === "notes") void refresh();
    setPanel(panel === name ? null : name);
  }
  async function rename(confirmed = false) {
    const draft = titleRef.current;
    if (!here() || !edit || !draft || draft.saving) return;
    const title = draft.title.trim();
    if (!hasTitle(draft) || title === doc.title) {
      setTitle(null);
      return;
    }
    if (draft.previous !== doc.title && !confirmed) return;
    warn("");
    setTitle({ ...draft, saving: true });
    try {
      const result = await post<Entry>(path + "/rename", { title, previous: doc.title });
      if (!here()) return;
      update((current) =>
        result.version < current.version
          ? current
          : { ...current, title: result.title, version: result.version, updated: result.updated },
      );
      setTitle(null);
    } catch (e) {
      if (!here()) return;
      setTitle(draft);
      if (e instanceof ApiError && (e.status === 401 || e.code === "account_changed")) {
        invalidate(true);
        return;
      }
      warn(explain(e));
      void refresh();
    }
  }
  async function star() {
    try {
      const changed = await post<Entry>(path + "/star", { starred: !doc.starred });
      update((current) => ({ ...current, starred: changed.starred }));
    } catch (e) {
      warn(explain(e));
    }
  }
  function insert(file: Asset) {
    const view = editor.current?.view;
    if (!view || view.state.readOnly) return;
    const label = file.name.replace(/[\\[\]]/g, "\\$&");
    const href = endpoint + file.id;
    const ok = file.mediaType.startsWith("image/")
      ? insertImage(view, href + "/inline", label)
      : insertLink(view, href, label);
    if (!ok) say("当前位置无法插入，请在附件面板中重试");
    if (mobile) setPanel(null);
    requestAnimationFrame(() => view.focus());
  }
  async function upload(file: File) {
    if (file.size > MAX_ATTACHMENT || !file.size) {
      warn("请选择非空且不超过 8 MB 的文件");
      return;
    }
    const state = editor.current?.view.state;
    pending(true);
    try {
      const result = await api.upload(initial, file);
      if (!here()) return;
      if (
        state &&
        state.doc === editor.current?.view.state.doc &&
        state.selection.eq(editor.current.view.state.selection)
      ) {
        insert(result);
      } else say("已上传，请在附件面板中插入");
      void refresh();
    } catch (e) {
      warn(explain(e));
    } finally {
      pending(false);
    }
  }
  async function download() {
    if (!can.export) return;
    const snapshot = viewText();
    try {
      const res = await request(path + "/export");
      // The HTTP read enforces the current ACL. Its contents can predate a pending ACK.
      await res.body?.cancel();
      if (!here() || room.status === "blocked") return;
      if (verified !== room.metadataGeneration) return warn("权限已变化，请重新导出");
      const data = new Blob([snapshot], { type: "text/markdown;charset=utf-8" });
      downloadBlob(data, safeName(doc.title) + ".md");
      if (doc.assets.length) say("已导出正文，附件链接仍需登录才能打开");
    } catch (e) {
      warn(explain(e));
    }
  }
  async function duplicate() {
    if (!can.copy || busy) return;
    pending(true);
    try {
      await room.flush();
      if (!here() || verified !== room.metadataGeneration) return;
      const copy = await api.create(
        Array.from(doc.title).slice(0, 56).join("") + " · 副本",
        viewText(),
      );
      if (here()) location.hash = docLink(copy);
    } catch (e) {
      warn(explain(e));
    } finally {
      pending(false);
    }
  }

  function beginRestore() {
    if (
      !here() ||
      restoring ||
      uncommitted() ||
      room.status !== "synced" ||
      verified !== room.metadataGeneration
    )
      return false;
    setRestoring(true);
    return true;
  }
  function restored() {
    if (!here()) return;
    if (uncommitted()) {
      invalidate(true);
      setRestoring(false);
      return;
    }
    location.reload();
  }
  function discardTitle() {
    if (window.confirm("丢弃未保存的标题？此操作无法撤销。")) {
      setTitle(null);
      warn("");
    }
  }
  async function backup() {
    // A stopped room no longer vouches for this account's access.
    try {
      setBackupFailed(false);
      const res = await request(path + "/export");
      await res.body?.cancel();
      if (here()) downloadBlob(new Blob([viewText()], { type: "text/markdown" }), "未同步.md");
    } catch {
      if (here()) setBackupFailed(true);
    }
  }
  if (stopped)
    return (
      <main className="od-recovery">
        <section>
          <h1>此页已停止同步</h1>
          <p role="alert">
            文档权限、版本或连接已变更，请重新打开文档。未保存的内容仅保留在本页，离开后将无法找回。
          </p>
          {titleDraft && hasTitle(titleDraft) && (
            <div className="od-review-stack">
              <label>
                未保存的标题
                <input
                  className="od-input"
                  aria-label="未保存的标题"
                  readOnly
                  value={titleDraft.title}
                />
              </label>
              <button className="od-link" disabled={titleDraft.saving} onClick={discardTitle}>
                丢弃未保存的标题
              </button>
            </div>
          )}
          <LocalVersionName drafts={drafts} />
          <LocalComments drafts={drafts} />
          {room.dirty && <p>正文仍有未同步的修改。</p>}
          {room.dirty && user.id === doc.owner && (
            <button className="od-btn" onClick={() => void backup()}>
              验证权限并备份草稿
            </button>
          )}
          {backupFailed && <Warning>无法确认导出权限，请稍后重试。</Warning>}
          <button className="od-btn od-primary" onClick={onClose}>
            返回文档库
          </button>
        </section>
      </main>
    );
  const sidebar =
    panel === "outline" ? (
      <Outline
        editor={editor}
        position={position}
        sourceVersion={sourceVersion}
        clicked={() => {
          if (mobile) setPanel(null);
        }}
      />
    ) : panel === "assets" ? (
      <Attachments
        doc={doc}
        busy={busy}
        upload={() => toolbar.current?.click()}
        changed={() => void refresh()}
        insert={insert}
      />
    ) : panel === "notes" || (panel === "history" && can.history) ? (
      <ReviewPanels
        key={panel}
        section={panel}
        doc={doc}
        user={user}
        drafts={drafts}
        quote={quote}
        version={synced && current ? room.version : 0}
        flush={room.flush}
        changed={() => void refresh()}
        beginRestore={beginRestore}
        restoreFailed={() => {
          if (here()) setRestoring(false);
        }}
        restored={restored}
      />
    ) : null;
  const closeDialog = () => show(null);
  const titlePending = hasTitle(titleDraft);
  const syncLabel =
    synced && titlePending
      ? titleDraft?.saving
        ? "标题保存中"
        : "标题未保存"
      : syncNames[room.status];
  const status = syncIssue ? (
    <CloudOff />
  ) : !synced || titleDraft?.saving ? (
    <LoaderCircle className="od-spin" />
  ) : titlePending ? null : (
    <CloudCheck />
  );
  return (
    <>
      {restoring && (
        <div className="od-restoring" role="status">
          正在恢复版本，请稍候…
        </div>
      )}
      <div
        className={"od-workspace" + (panel && !mobile ? " od-with-panel" : "")}
        inert={restoring}
      >
        <input
          type="file"
          hidden
          ref={toolbar}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void upload(file);
          }}
        />
        <header className="od-document-top">
          <button
            className="od-back"
            title="返回文档库"
            aria-label="返回文档库"
            onClick={() => void leave()}
          >
            <Mark small />
            <ArrowLeft size={19} />
          </button>
          <div className="od-title-block">
            <div className="od-name-line">
              <Title
                doc={doc}
                editable={edit}
                draft={titleDraft}
                set={setTitle}
                save={() => void rename()}
              />
              {can.role === "owner" && (
                <button
                  className="od-icon od-toggle-star"
                  aria-label={doc.starred ? "取消星标" : "添加星标"}
                  title={doc.starred ? "取消星标" : "添加星标"}
                  onClick={() => void star()}
                  aria-pressed={doc.starred}
                >
                  <Star fill={doc.starred ? "currentColor" : "none"} />
                </button>
              )}
              <span
                className={"od-state" + (syncIssue ? " od-danger" : "")}
                role="status"
                title={syncLabel}
              >
                {status}
                <span>{syncLabel}</span>
              </span>
            </div>
            <DocumentMenu
              activeMenu={activeMenu}
              menu={menu}
              editor={editor}
              can={{ ...can, edit }}
              busy={busy}
              mode={mode}
              setMode={setMode}
              focus={focusOn}
              toggleFocus={() => focusMode(!focusOn)}
              switchPanel={openPanel}
              leave={() => void leave()}
              upload={() => toolbar.current?.click()}
              show={show}
              save={() => void save()}
              duplicate={() => void duplicate()}
              download={() => void download()}
              print={() => window.print()}
              say={say}
            />
          </div>
          <div className="od-doc-actions">
            <div className="od-peers" aria-label={room.peers.length + " 位协作者在线"}>
              {room.peers.length > 3 && <span>+{room.peers.length - 3}</span>}
              {room.peers.slice(0, 3).map((peer) => (
                <Avatar key={peer.peer} name={peer.name} color={peer.color} />
              ))}
            </div>
            <button
              className="od-icon od-quick-history"
              aria-label="版本历史"
              title="版本历史"
              aria-pressed={panel === "history"}
              disabled={!can.history}
              onClick={() => openPanel("history")}
            >
              <History />
            </button>
            <button
              className="od-icon od-comment-button"
              aria-label="评论"
              title="评论"
              aria-pressed={panel === "notes"}
              onClick={() => openPanel("notes")}
            >
              <MessageSquare />
              {pendingNotes > 0 && <small>{pendingNotes}</small>}
            </button>
            <ThemeSwitch />
            <button
              className="od-btn od-primary od-share-button"
              onClick={() => {
                show("share");
                void refresh();
              }}
            >
              <Share2 />
              分享{doc.requests > 0 && <span>{doc.requests}</span>}
            </button>
            <Avatar name={user.name} />
          </div>
        </header>
        {!can.history && <LocalVersionName drafts={drafts} banner />}
        {titleDraft &&
          !titleDraft.saving &&
          titlePending &&
          titleDraft.title.trim() !== doc.title &&
          titleDraft.previous !== doc.title && (
            <div className="od-rename-conflict" role="alert">
              <span>标题已改为「{doc.title}」。要用你的标题替换它吗？</span>
              <button className="od-btn" onClick={discardTitle}>
                放弃修改
              </button>
              <button className="od-btn od-primary" onClick={() => void rename(true)}>
                使用我的标题
              </button>
            </div>
          )}
        {syncIssue ? (
          <div className="od-sync-problem" role="alert">
            <span>
              {room.error || "文档已更改，当前草稿未同步。"}
              {room.dirty && " 修改仅在本页，请保留此窗口。"}
            </span>
            {room.status === "offline" && (
              <button className="od-link" onClick={room.retry}>
                重新连接
              </button>
            )}
            {room.dirty && (can.export || rights.role === "owner") && (
              <button
                className="od-link"
                onClick={() =>
                  downloadBlob(
                    new Blob([viewText()], { type: "text/markdown" }),
                    safeName(doc.title) + "-未同步.md",
                  )
                }
              >
                备份草稿
              </button>
            )}
          </div>
        ) : null}
        {error && (
          <div className="od-action-error">
            <Warning>{error}</Warning>
            <button className="od-icon" onClick={() => warn("")} aria-label="关闭错误提示">
              <X />
            </button>
          </div>
        )}
        <section className="od-studio">
          {!mobile && (
            <div className="od-rail" aria-label="文档工具">
              <button
                className="od-icon"
                aria-label="文档大纲"
                title="文档大纲"
                aria-pressed={panel === "outline"}
                onClick={() => openPanel("outline")}
              >
                <ListTree />
              </button>
              <button
                className="od-icon"
                aria-label="文档附件"
                title="文档附件"
                aria-pressed={panel === "assets"}
                onClick={() => openPanel("assets")}
              >
                <Paperclip />
              </button>
            </div>
          )}
          {panel && !mobile && (
            <aside className={"od-inspector od-" + panel + "-box"}>
              <header>
                <h2>{panels[panel]}</h2>
                <button className="od-icon" aria-label="收起侧栏" onClick={() => setPanel(null)}>
                  <X />
                </button>
              </header>
              <div className="od-inspector-content">{sidebar}</div>
            </aside>
          )}
          <main
            className="od-paper"
            onCopyCapture={(e) => {
              if (!can.copy) {
                e.preventDefault();
                say("所有者已限制复制内容");
              }
            }}
            onCutCapture={(e) => {
              if (!can.copy) e.preventDefault();
            }}
          >
            <SuspendEditorPopovers.Provider value={!!dialog || !!(mobile && panel) || !!activeMenu}>
              <Editor
                ref={editor}
                showModeHint={false}
                defaultValue={initialText}
                readOnly={!edit}
                mode={mode}
                onModeChange={setMode}
                ariaLabel="文档正文"
                placeholder="开始写作…"
                plugins={extensions}
              />
            </SuspendEditorPopovers.Provider>
          </main>
        </section>
        <footer className="od-book-status">
          <button className="od-link" onClick={() => openPanel("outline")}>
            <ListTree />
            大纲
          </button>
          <button className="od-link" onClick={() => openPanel("assets")}>
            <Paperclip />
            附件{doc.assets.length ? " " + doc.assets.length : ""}
          </button>
          <span className="od-doc-size">{bytesLabel(doc.bytes)}</span>
          <span className="od-mobile-sync">{syncLabel}</span>
          <div className="od-status-end">
            {focusOn && (
              <button className="od-link" onClick={() => focusMode(false)}>
                <Check />
                退出专注
              </button>
            )}
            <Options
              isOpen={activeMenu === "people"}
              onOpenChange={(open) => menu(open ? "people" : null)}
              label="当前协作者与权限"
              className="od-people"
              placement="top start"
              trigger={
                <>
                  <Users size={15} />
                  {room.peers.length + 1} 人在线
                  <ChevronDown size={12} />
                </>
              }
              items={[
                {
                  label: user.name + "（我 · " + roles[can.role!] + "）",
                  icon: UserRound,
                  run: () => show("share"),
                },
                ...room.peers.map((p) => ({
                  label: p.name,
                  icon: UserRound,
                  run: () => show("share"),
                })),
                null,
                { label: "查看权限", icon: Share2, run: () => show("share") },
              ]}
            />
            <button className="od-link od-role" onClick={() => show("share")}>
              {roles[can.role!]}
            </button>
          </div>
        </footer>
      </div>
      {dialog && (
        <Sheet compact={dialog === "link"} title={dialogs[dialog]} close={closeDialog}>
          {dialog === "share" ? (
            <SharingPanel
              doc={doc}
              user={user}
              access={doc.access}
              onChange={(access) => {
                update((old) => ({ ...old, access }));
                void refresh();
              }}
            />
          ) : dialog === "keys" ? (
            <Shortcuts />
          ) : dialog === "info" ? (
            <Privacy />
          ) : (
            <NewLink
              editor={editor}
              done={() => {
                closeDialog();
                requestAnimationFrame(() => editor.current?.focus());
              }}
            />
          )}
        </Sheet>
      )}
      {mobile && panel && !dialog && (
        <Sheet
          title={restoring ? "正在恢复版本…" : panels[panel]}
          locked={restoring}
          close={() => setPanel(null)}
        >
          {sidebar}
        </Sheet>
      )}
      {printable !== null && can.print && (
        <div className="od-print">
          <h1>{doc.title}</h1>
          <ThatsWriteView
            value={printable}
            plugins={plugins.filter((p) => p.name !== "collaboration")}
          />
        </div>
      )}
      <Notice text={message} clear={clear} />
    </>
  );
}
