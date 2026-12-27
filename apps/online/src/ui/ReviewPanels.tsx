import {
  Check,
  ChevronDown,
  Clock3,
  FileClock,
  MessageSquare,
  Quote,
  Reply,
  RotateCcw,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, explain, get, post } from "../client/api.js";
import {
  bytesLabel,
  docLink,
  docPath,
  type DocData,
  type Note,
  type Revision,
  type User,
} from "../shared/model.js";
import "./review-panels.css";

export interface ReviewPanelsProps {
  section: "notes" | "history";
  doc: DocData;
  user: User;
  quote: string;
  /** Page-owned, scoped to one account, document and epoch. Null is the root composer. */
  drafts?: Map<string | null, string>;
  /** Last acknowledged room version. Pass zero while offline, connecting or dirty. */
  version: number;
  flush: () => Promise<void>;
  changed: () => void;
  beginRestore?: () => boolean;
  restoreFailed?: () => void;
  restored: () => void;
}

type Action =
  | { type: "post"; parent: string | null; message: string; quote: string }
  | { type: "resolve"; id: string; resolved: boolean }
  | { type: "delete"; id: string }
  | { type: "save"; label: string; version: number }
  | { type: "restore"; id: string; version: number };
type Send = (action: Action, success: string) => Promise<boolean>;
type Drafts = Map<string | null, string>;
const time = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });

// A write may finish while the inspector is closed, or after a new composer has
// mounted against the same map. Only remove the draft that was actually sent.
function createDraftStore(data: Drafts) {
  const listeners = new Set<() => void>();
  const pending = new Map<string | null, { edited: boolean }>();
  // The quoted selection belongs to this root draft, including an explicit
  // dismissal (""). An absent draft uses the current editor selection.
  let excerpt: string | undefined;
  let name = { label: "", startedAt: 0 };
  let savingName = false;
  let revision = 0;
  function notify() {
    revision++;
    for (const listener of listeners) listener();
  }
  return {
    data,
    pending,
    snapshot: () => revision,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get excerpt() {
      return excerpt;
    },
    get name() {
      return name;
    },
    get savingName() {
      return savingName;
    },
    setLabel(label: string, version: number) {
      name = { label, startedAt: name.label.trim() ? name.startedAt : version };
      notify();
    },
    beginName() {
      const submitted = name;
      savingName = true;
      notify();
      return (success: boolean) => {
        savingName = false;
        // A new draft can have the same label, even for the same version.
        if (success && submitted === name) name = { label: "", startedAt: 0 };
        notify();
      };
    },
    update(id: string | null, text?: string, quote?: string) {
      const submission = pending.get(id);
      if (submission) submission.edited = true;
      if (id === null) excerpt = text ? quote : undefined;
      if (text === undefined) data.delete(id);
      else data.set(id, text);
      notify();
    },
    begin(id: string | null) {
      const text = data.get(id);
      const submission = { edited: false };
      pending.set(id, submission);
      notify();
      return (success: boolean) => {
        pending.delete(id);
        if (success && !submission.edited && data.get(id) === text) {
          data.delete(id);
          if (id === null) excerpt = undefined;
        }
        notify();
      };
    },
  };
}

type DraftStore = ReturnType<typeof createDraftStore>;
const stores = new WeakMap<Drafts, DraftStore>();
export function hasReviewDrafts(data: Drafts) {
  return (
    !!stores.get(data)?.name.label.trim() || Array.from(data.values()).some((line) => line.trim())
  );
}

function useDrafts(external?: Drafts) {
  const [local] = useState<Drafts>(() => new Map());
  const data = external ?? local;
  let store = stores.get(data);
  if (!store) {
    store = createDraftStore(data);
    stores.set(data, store);
  }
  useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  return store;
}

function DiscardName({ store }: { store: DraftStore }) {
  return (
    <button
      type="button"
      className="od-link"
      disabled={store.savingName}
      onClick={() => {
        if (window.confirm("丢弃未保存的版本名？此操作无法撤销。")) store.setLabel("", 0);
      }}
    >
      丢弃版本名
    </button>
  );
}

export function LocalVersionName({ drafts, banner = false }: { drafts: Drafts; banner?: boolean }) {
  const store = useDrafts(drafts);
  if (!store.name.label.trim()) return null;
  return (
    <div className={banner ? "od-rename-conflict" : "od-review-stack"}>
      <label className="od-review-stack">
        未保存的版本名
        <input className="od-input" aria-label="未保存的版本名" readOnly value={store.name.label} />
      </label>
      <DiscardName store={store} />
    </div>
  );
}

export function LocalComments({ drafts }: { drafts: Drafts }) {
  const store = useDrafts(drafts);
  return (
    <>
      {[...drafts].map(([id, text]) => {
        if (!text.trim()) return null;
        const label = id === null ? "未发送的评论" : "未发送的回复";
        return (
          <div key={id ?? "root"} className="od-review-stack">
            <label>
              {label}
              <textarea className="od-input" aria-label={label} rows={3} readOnly value={text} />
            </label>
            <button
              className="od-link"
              type="button"
              disabled={store.pending.has(id)}
              onClick={() => {
                if (window.confirm("丢弃这条草稿？此操作无法撤销。")) store.update(id);
              }}
            >
              丢弃{label}
            </button>
          </div>
        );
      })}
    </>
  );
}

function synced({ version, doc }: ReviewPanelsProps) {
  return Number.isSafeInteger(version) && version > 0 && version >= doc.version;
}

function useMutation(props: ReviewPanelsProps, drafts: DraftStore) {
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  const [feedback, setFeedback] = useState({ text: "", error: false });
  const notice = useRef<HTMLDivElement>(null);
  const latest = useRef<ReviewPanelsProps | null>(props);
  const locked = useRef(false);
  useLayoutEffect(() => {
    latest.current = props;
    return () => {
      latest.current = null;
    };
  });
  useEffect(() => {
    if (feedback.error) notice.current?.scrollIntoView?.({ block: "nearest" });
  }, [feedback]);
  useEffect(() => {
    if (busy || feedback.error || !feedback.text) return;
    const timer = window.setTimeout(() => setFeedback({ text: "", error: false }), 3000);
    return () => window.clearTimeout(timer);
  }, [busy, feedback]);
  useEffect(() => {
    if (!busy) return;
    const timer = window.setTimeout(() => setSlow(true), 8000);
    return () => window.clearTimeout(timer);
  }, [busy]);

  const fail = (text: string) => {
    if (latest.current) setFeedback({ error: true, text });
    return false;
  };
  const send: Send = async (action, success) => {
    if (
      locked.current ||
      (action.type === "post" && drafts.pending.has(action.parent)) ||
      (action.type === "save" && drafts.savingName)
    )
      return false;
    const history = props.section === "history";
    const needsSync = action.type === "save" || action.type === "restore";
    const nameAtClick = drafts.name;
    locked.current = true;
    setBusy(true);
    try {
      if (needsSync) {
        if (!synced(props) || action.version !== props.version) return fail("请等待文档同步完成。");
        setFeedback({ text: "正在确认同步状态…", error: false });
        try {
          await props.flush();
        } catch {
          return fail("文档尚未同步，请检查连接后重试。");
        }
        // Never substitute the latest version for the one the owner confirmed.
        const current = latest.current;
        if (!current || current.section !== "history") return false;
        if (action.type === "save" && drafts.name !== nameAtClick)
          return fail("版本名已修改，请重新确认。");
        const can = current.doc.access.permissions;
        if (
          !synced(current) ||
          current.version !== action.version ||
          !can.history ||
          !can.edit ||
          current.doc.revisions.length >= 30 ||
          (action.type === "restore" &&
            (current.user.id !== current.doc.owner ||
              !current.doc.revisions.some((r) => r.id === action.id)))
        ) {
          return fail("文档或权限已更新，请重新确认。");
        }
        if (action.type === "restore" && current.beginRestore && !current.beginRestore()) {
          return fail("请先保存或放弃标题和版本名，并发送或清空未发送的评论和回复。");
        }
      }
      setFeedback({ text: "正在提交…", error: false });
      const path = docPath(props.doc) + (history ? "/revisions" : "/notes");
      const restoringHere =
        action.type === "restore" && window.location.hash === docLink(props.doc);
      const finishDraft =
        action.type === "post"
          ? drafts.begin(action.parent)
          : action.type === "save"
            ? drafts.beginName()
            : undefined;
      try {
        await post(path, action);
      } catch (error) {
        if (action.type === "restore") props.restoreFailed?.();
        finishDraft?.(false);
        if (error instanceof ApiError && [401, 403, 404].includes(error.status))
          latest.current?.changed();
        if (error instanceof ApiError && error.code === "conflict") {
          return fail("文档已更新，操作未完成。请刷新并重新确认。");
        }
        return fail(explain(error));
      }
      finishDraft?.(true);
      const current = latest.current;
      // A successful restore can close the old room (4009) and unmount its
      // inspector before HTTP completes. Only reload the same document route.
      if (!current) {
        if (restoringHere && window.location.hash === docLink(props.doc)) props.restored();
        return false;
      }
      if (restoringHere && window.location.hash !== docLink(props.doc)) return false;
      setFeedback({ text: success, error: false });
      current.changed();
      if (action.type === "restore") current.restored();
      return true;
    } finally {
      locked.current = false;
      if (latest.current) {
        setBusy(false);
        setSlow(false);
      }
    }
  };
  return {
    send,
    busy,
    status: (
      <div
        className={feedback.error ? "od-review-error" : "od-review-status"}
        ref={notice}
        role={feedback.error ? "alert" : "status"}
      >
        {slow ? "仍在等待响应，请勿重复提交。" : feedback.text}
        {feedback.error && (
          <button type="button" className="od-link" onClick={props.changed}>
            刷新列表
          </button>
        )}
      </div>
    ),
  };
}

function Confirm({
  warning,
  title,
  run,
  restore,
}: {
  warning: string;
  title: string;
  run: () => Promise<boolean> | void;
  restore?: { warning: string; run: () => Promise<boolean> };
}) {
  const [armed, setArmed] = useState<"restore" | "delete" | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (armed) cancel.current?.focus();
  }, [armed]);
  if (!armed)
    return (
      <>
        {restore && (
          <button
            type="button"
            className="od-btn"
            aria-label="恢复此版本"
            onClick={() => setArmed("restore")}
          >
            <RotateCcw />
            恢复
          </button>
        )}
        <button
          type="button"
          className="od-icon"
          aria-label={title}
          title={title}
          onClick={() => setArmed("delete")}
        >
          <Trash2 />
        </button>
      </>
    );
  const choice = armed === "restore" ? restore : { warning, run };
  if (!choice) return null;
  return (
    <div className="od-review-confirm" role="group" aria-label={choice.warning}>
      <p>{choice.warning}</p>
      <div className="od-review-row">
        <button type="button" className="od-btn" ref={cancel} onClick={() => setArmed(null)}>
          取消
        </button>
        <button
          type="button"
          className="od-btn od-destructive"
          onClick={async () => {
            setArmed(null);
            await choice.run();
          }}
        >
          {armed === "restore" ? "确认恢复" : "确认删除"}
        </button>
      </div>
    </div>
  );
}

function Composer({
  parent,
  text,
  update,
  send,
  excerpt,
  dismiss,
  disabled,
}: {
  parent: string | null;
  text: string;
  update: (text?: string) => void;
  send: Send;
  excerpt: string;
  dismiss?: () => void;
  disabled: boolean;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [fresh] = useState(!text);
  useEffect(() => {
    if (parent && fresh) input.current?.focus();
  }, [parent, fresh]);
  const quote = excerpt.slice(0, 500).replace(/[\uD800-\uDBFF]$/, "");
  return (
    <form
      className="od-review-compose"
      onSubmit={async (event) => {
        event.preventDefault();
        if (disabled || !text.trim() || text.length > 2000) return;
        if (
          await send(
            { type: "post", parent, message: text.trim(), quote },
            parent ? "回复已发送" : "评论已发布",
          )
        ) {
          dismiss?.();
        }
      }}
    >
      {quote && (
        <div className="od-review-row">
          <blockquote>
            <Quote aria-hidden />
            {quote}
            {quote.length < excerpt.length && "…"}
          </blockquote>
          <button type="button" className="od-icon" aria-label="取消引用" onClick={dismiss}>
            <X />
          </button>
        </div>
      )}
      <textarea
        className="od-input"
        ref={input}
        rows={parent ? 2 : 3}
        aria-label={parent ? "回复内容" : "评论内容"}
        placeholder={parent ? "写下回复…" : "写下评论…"}
        maxLength={2000}
        value={text}
        onChange={(event) => update(event.currentTarget.value)}
      />
      <div className="od-review-row">
        <small>{text.length} / 2000</small>
        {parent && (
          <button type="button" className="od-link" onClick={() => update()}>
            取消
          </button>
        )}
        <button
          type="submit"
          className="od-btn od-primary"
          disabled={disabled || !text.trim() || text.length > 2000}
        >
          {parent ? "发送回复" : "发布评论"}
        </button>
      </div>
    </form>
  );
}

function Comment({
  note,
  replies,
  manage,
  me,
  writable,
  reply,
  send,
}: {
  note: Note;
  replies: Note[];
  manage: boolean;
  me: string;
  writable: boolean;
  reply?: () => void;
  send: Send;
}) {
  const { author, id, parent, resolved } = note;
  const canChange = writable && (manage || me === author.id);
  const canDelete = canChange && (manage || replies.every((item) => item.author.id === me));
  return (
    <div className="od-review-message">
      <div className="od-review-person">
        <span aria-hidden className="od-review-avatar">
          {Array.from(author.name)[0]}
        </span>
        <div>
          <strong>
            <bdi>{author.name}</bdi>
          </strong>
          {me === author.id && <small> · 我</small>}
          <time dateTime={new Date(note.created).toISOString()}>{time.format(note.created)}</time>
        </div>
        {resolved && (
          <span className="od-review-resolved">
            <Check />
            已解决
          </span>
        )}
      </div>
      {note.quote && <blockquote>{note.quote}</blockquote>}
      <p dir="auto">{note.message}</p>
      {(reply || canDelete || (!parent && canChange)) && (
        <div className="od-review-row">
          {reply && (
            <button type="button" className="od-link" onClick={reply}>
              <Reply />
              回复
            </button>
          )}
          {canChange && !parent && (
            <button
              type="button"
              className="od-link"
              onClick={() =>
                send(
                  { type: "resolve", id, resolved: !resolved },
                  resolved ? "讨论已重新打开" : "讨论已解决",
                )
              }
            >
              {resolved ? (
                <>
                  <RotateCcw />
                  重新打开
                </>
              ) : (
                <>
                  <Check />
                  解决
                </>
              )}
            </button>
          )}
          {canDelete && (
            <Confirm
              key={replies.map((item) => item.id).join(",")}
              title={parent ? "删除回复" : "删除评论"}
              warning={
                replies.length
                  ? "将一并删除 " + replies.length + " 条回复，无法撤销。"
                  : "删除后无法撤销。"
              }
              run={() => send({ type: "delete", id }, "已删除")}
            />
          )}
        </div>
      )}
    </div>
  );
}

function Notes({
  doc,
  user,
  quote,
  send,
  store,
  dismiss,
}: {
  doc: DocData;
  user: User;
  quote: string;
  send: Send;
  store: DraftStore;
  dismiss: () => void;
}) {
  const can = doc.access.permissions;
  const { data: drafts, update, pending } = store;
  if (!can.comment && [...drafts.values()].some((text) => text.trim())) {
    return (
      <>
        <p>评论权限已变更。请保留需要的草稿，离开后将无法找回。</p>
        <LocalComments drafts={drafts} />
      </>
    );
  }
  const full = doc.notes.length >= 300;
  const threads: Note[] = [];
  const grouped = new Map<string, Note[]>();
  for (const item of doc.notes) {
    if (!item.parent) threads.push(item);
    else {
      const replies = grouped.get(item.parent) ?? [];
      replies.push(item);
      grouped.set(item.parent, replies);
    }
  }
  const actions = {
    me: user.id,
    writable: can.comment,
    manage: can.manageMembers || doc.owner === user.id,
    send,
  };
  return (
    <>
      {can.comment && (
        <Composer
          parent={null}
          text={drafts.get(null) ?? ""}
          update={(value) => update(null, value, quote)}
          excerpt={quote}
          dismiss={dismiss}
          disabled={full || pending.has(null)}
          send={send}
        />
      )}
      {full && can.comment && <small>已达到 300 条评论上限。</small>}
      {[...drafts].map(
        ([id, text]) =>
          id &&
          text &&
          !threads.some((item) => item.id === id && !item.resolved) && (
            <div className="od-review-stack" key={id}>
              <small>讨论已关闭，未发送的回复已保留。</small>
              <textarea className="od-input" aria-label="未发送的回复" value={text} readOnly />
              <Confirm
                title="丢弃回复草稿"
                warning="永久丢弃这条未发送的回复？"
                run={() => update(id)}
              />
            </div>
          ),
      )}
      {!threads.length && (
        <div className="od-review-empty">
          <MessageSquare />
          暂无评论
        </div>
      )}
      {threads.toReversed().map((note) => {
        const replies = grouped.get(note.id) ?? [];
        const replying = drafts.has(note.id);
        const open = can.comment && !note.resolved;
        return (
          <article key={note.id} className="od-review-thread">
            <Comment
              {...actions}
              note={note}
              replies={replies}
              reply={open && !full && !replying ? () => update(note.id, "") : undefined}
            />
            {(replies.length > 0 || replying) && (
              <div className="od-review-replies">
                {replies.map((item) => (
                  <Comment {...actions} note={item} replies={[]} key={item.id} />
                ))}
                {open && replying && (
                  <Composer
                    parent={note.id}
                    text={drafts.get(note.id) ?? ""}
                    update={(value) => update(note.id, value)}
                    excerpt=""
                    disabled={full || pending.has(note.id)}
                    send={send}
                  />
                )}
              </div>
            )}
          </article>
        );
      })}
    </>
  );
}

function Preview({
  doc,
  revision,
  owner,
  version,
  ready,
  send,
}: {
  doc: DocData;
  revision: Revision;
  owner: boolean;
  version: number;
  ready: boolean;
  send: Send;
}) {
  const [markdown, setMarkdown] = useState<string>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const path = docPath(doc) + "/revisions/" + encodeURIComponent(revision.id);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    get<{ markdown: string }>(path, signal)
      .then((result) => {
        if (signal.aborted) return;
        if (typeof result?.markdown !== "string") setError("版本内容不完整，请重试。");
        else setMarkdown(result.markdown);
      })
      .catch((reason) => {
        if (!signal.aborted) setError(explain(reason));
      });
    return () => controller.abort();
  }, [path, attempt]);

  return (
    <div className="od-review-preview">
      {error ? (
        <div role="alert" className="od-review-error">
          {error}
          <button
            className="od-link"
            type="button"
            onClick={() => {
              setError("");
              setAttempt((n) => n + 1);
            }}
          >
            重试
          </button>
        </div>
      ) : markdown === undefined ? (
        <small role="status">正在读取版本…</small>
      ) : markdown ? (
        <pre
          tabIndex={0}
          aria-label="版本正文"
          data-copy={doc.access.permissions.copy}
          onCopy={(event) => {
            if (!doc.access.permissions.copy) event.preventDefault();
          }}
        >
          {markdown}
        </pre>
      ) : (
        <small>此版本正文为空。</small>
      )}
      {owner && markdown !== undefined && (
        <div className="od-review-row">
          <Confirm
            key={ready ? version : "delete-only"}
            title="删除此版本"
            warning={"永久删除「" + revision.label + "」？此操作无法撤销。"}
            run={() => send({ type: "delete", id: revision.id }, "版本已删除")}
            restore={
              ready
                ? {
                    warning: "恢复「" + revision.label + "」将替换当前正文，并保留恢复前的版本。",
                    run: () => send({ type: "restore", id: revision.id, version }, "版本已恢复"),
                  }
                : undefined
            }
          />
        </div>
      )}
    </div>
  );
}

function History({
  props,
  send,
  store,
}: {
  props: ReviewPanelsProps;
  send: Send;
  store: DraftStore;
}) {
  const { doc, version, user } = props;
  const { label, startedAt } = store.name;
  const [selected, setSelected] = useState<string>();
  const [confirmVersion, setConfirmVersion] = useState<number>();
  const canEdit = doc.access.permissions.edit;
  const full = doc.revisions.length >= 30;
  const ready = canEdit && !full && synced(props);
  const invalid = label.length > 64 || /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(label);
  const valid = ready && !store.savingName && !!label.trim() && !invalid;
  const changedSinceNaming = startedAt !== version && !!label.trim();
  const confirming = valid && changedSinceNaming && confirmVersion === version;
  useEffect(() => {
    if (!ready || confirmVersion !== version) setConfirmVersion(undefined);
  }, [ready, version, confirmVersion]);

  function save() {
    if (!valid) return;
    setConfirmVersion(undefined);
    void send({ type: "save", label: label.trim(), version }, "已保存命名版本");
  }

  return (
    <>
      {canEdit && (
        <form
          className="od-review-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid) return;
            if (changedSinceNaming) setConfirmVersion(version);
            else void save();
          }}
        >
          <label className="od-review-stack">
            保存当前版本
            <input
              className="od-input"
              placeholder="输入版本名称"
              autoComplete="off"
              maxLength={64}
              value={label}
              aria-invalid={invalid}
              onChange={(event) => {
                setConfirmVersion(undefined);
                store.setLabel(event.currentTarget.value, version);
              }}
            />
          </label>
          {invalid && (
            <small className="od-review-error">名称最多 64 个字符，不能包含控制符。</small>
          )}
          {confirming ? (
            <div className="od-review-confirm" role="group" aria-label="确认保存当前版本">
              <p>文档已同步到新版本。请核对正文后再保存「{label.trim()}」。</p>
              <div className="od-review-row">
                <button
                  type="button"
                  className="od-btn"
                  onClick={() => setConfirmVersion(undefined)}
                >
                  取消
                </button>
                <button type="button" className="od-btn od-primary" onClick={save}>
                  确认保存
                </button>
              </div>
            </div>
          ) : (
            <div className="od-review-row">
              <small>{doc.revisions.length} / 30 个版本</small>
              {label.trim() && <DiscardName store={store} />}
              <button className="od-btn od-primary" type="submit" disabled={!valid}>
                <Tag />
                保存版本
              </button>
            </div>
          )}
          {full ? (
            <small>版本已满，需由所有者删除旧版本后才能保存或恢复。</small>
          ) : (
            !ready && <small>同步完成后可操作版本。</small>
          )}
        </form>
      )}
      {!doc.revisions.length && (
        <div className="od-review-empty">
          <FileClock />
          暂无历史版本
        </div>
      )}
      <div className="od-review-timeline">
        {doc.revisions.map((item) => {
          const expanded = selected === item.id;
          const Icon =
            item.label === "自动保存" ? Clock3 : item.label === "恢复前的版本" ? RotateCcw : Tag;
          return (
            <div className="od-review-node" key={item.id}>
              <button
                type="button"
                className="od-review-revision"
                aria-expanded={expanded}
                onClick={() => setSelected(expanded ? undefined : item.id)}
              >
                <Icon aria-hidden />
                <span>
                  <strong>{item.label}</strong>
                  <time dateTime={new Date(item.created).toISOString()}>
                    {time.format(item.created)}
                  </time>
                  <small>
                    <bdi>{item.by}</bdi> · {bytesLabel(item.bytes)}
                  </small>
                </span>
                <ChevronDown aria-hidden />
              </button>
              {expanded && (
                <Preview
                  doc={doc}
                  revision={item}
                  owner={canEdit && user.id === doc.owner}
                  version={version}
                  ready={ready}
                  send={send}
                />
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

function ReviewSession(props: ReviewPanelsProps) {
  const { doc, user, section, quote } = props;
  const drafts = useDrafts(props.drafts);
  const { send, busy, status } = useMutation(props, drafts);
  const [dismissed, setDismissed] = useState("");
  return (
    <>
      {status}
      <fieldset
        aria-label={section === "notes" ? "评论" : "历史版本"}
        aria-busy={busy}
        disabled={busy}
      >
        {section === "notes" ? (
          <Notes
            doc={doc}
            user={user}
            quote={drafts.excerpt ?? (quote === dismissed ? "" : quote)}
            store={drafts}
            dismiss={() => {
              setDismissed(quote);
              if (drafts.data.has(null)) drafts.update(null, drafts.data.get(null), "");
            }}
            send={send}
          />
        ) : (
          <History props={props} send={send} store={drafts} />
        )}
      </fieldset>
    </>
  );
}

export function ReviewPanels(props: ReviewPanelsProps) {
  const { doc, user, section } = props;
  const can = doc.access.permissions;
  const allowed =
    !!user.id &&
    doc.kind === "markdown" &&
    !doc.trashed &&
    can.read &&
    (section === "notes" || (section === "history" && can.history));
  return (
    <div
      className="od-review"
      data-copy={can.copy}
      onCopy={(event) => {
        if (!can.copy && event.target instanceof Element && event.target.closest("blockquote"))
          event.preventDefault();
      }}
    >
      {allowed ? (
        <ReviewSession key={JSON.stringify([doc.owner, doc.id, doc.epoch, user.id])} {...props} />
      ) : (
        <small role="status">当前无权查看此内容。</small>
      )}
    </div>
  );
}
