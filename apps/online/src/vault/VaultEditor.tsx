import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Download,
  FileDown,
  Fingerprint,
  KeyRound,
  LockKeyhole,
  Paperclip,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { bytesLabel, type ArchiveData, type DocRef, type Entry } from "../shared/model";
import { canTryPasskey } from "./passkey";
import type { BackupSource } from "./vault-backup";
import { VaultWorkspace } from "./vault-workspace";
import "./vault.css";

type Props = {
  refDoc: DocRef;
  initial: ArchiveData | null;
  onClose: () => void;
  onStored: (entry: Entry) => void;
};

const timeout = 5 * 60 * 1000;
const leaveWarning =
  "仍有更改未确认保存，离开会丢失本页副本。若尚未保存或核对备份，请取消。确定离开吗？";

const notices = {
  idle: "",
  requested: "已请求下载。请保持本页打开，选择下载的文件核对。",
  checking: "正在本机核对文件…",
  verified: "文件与当前密文一致。请另行保管对应的恢复码。",
  mismatch: "文件不可读或与当前密文不符。请勿关闭本页，重新下载并核对。",
};
const limits = {
  ok: "",
  markdown: "正文超过云端 1 MB 限制。请精简正文后手动保存。密文备份可在本机解锁和编辑。",
  archive:
    "密文超过云端 16 MB 限制。可先取出附件再移除，精简后手动保存。密文备份可在本机解锁和编辑。",
  blocked: "密文超过本机 24 MB 上限，无法备份或保存。请勿关页，先精简正文或取出并移除附件。",
};

function hasChanges(workspace: VaultWorkspace) {
  const { dirty, saving, attaching } = workspace.snapshot();
  return dirty || saving || attaching;
}

export function VaultEditor(props: Props) {
  return (
    <VaultWorkspaceView key={JSON.stringify([props.refDoc.owner, props.refDoc.id])} {...props} />
  );
}

export function VaultWorkspaceView({
  refDoc,
  initial,
  onClose,
  onStored,
  source,
}: Props & { source?: BackupSource }) {
  const [workspace] = useState(
    () => new VaultWorkspace({ owner: refDoc.owner, id: refDoc.id }, initial, source),
  );
  const state = useSyncExternalStore(workspace.subscribe, workspace.snapshot);
  const stored = useRef(onStored);
  const [gate, setGate] = useState(0);
  const [offline, setOffline] = useState(() => !navigator.onLine);
  const [showFiles, setShowFiles] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const leaving = useRef(false);
  const { draft, phase, dirty, saving, attaching, version } = state;
  const verification = useRef<HTMLInputElement>(null);
  const notice = notices[state.backupStatus];
  const blocked = state.limit === "blocked";
  const warning = !state.restoring && limits[state.limit];
  useLayoutEffect(() => {
    stored.current = onStored;
  }, [onStored]);
  useLayoutEffect(() => workspace.mount((entry) => stored.current(entry)), [workspace]);

  useEffect(() => {
    let timer: number;
    const lock = () => {
      window.clearTimeout(timer);
      setGate((n) => n + 1);
      setShowFiles(false);
      void workspace.lock();
    };
    const activity = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(lock, timeout);
    };
    const visibility = () => (document.hidden ? lock() : activity());
    const network = () => setOffline(!navigator.onLine);
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!leaving.current && hasChanges(workspace)) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    // Hash routing stays in the same document and does not fire beforeunload.
    const onHashChange = (event: HashChangeEvent) => {
      if (
        !event.oldURL ||
        event.oldURL === event.newURL ||
        leaving.current ||
        !hasChanges(workspace)
      )
        return;
      if (window.confirm(leaveWarning)) {
        lock();
        return;
      }
      event.stopImmediatePropagation();
      window.history.replaceState(window.history.state, "", event.oldURL);
    };
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (!event.isComposing) void workspace.save();
      }
    };
    const events = ["pointerdown", "input", "keydown", "scroll"];
    for (const name of events) document.addEventListener(name, activity, true);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", lock);
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("hashchange", onHashChange, true);
    window.addEventListener("keydown", shortcut);
    window.addEventListener("offline", network);
    window.addEventListener("online", network);
    activity();
    return () => {
      window.clearTimeout(timer);
      for (const name of events) document.removeEventListener(name, activity, true);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", lock);
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("hashchange", onHashChange, true);
      window.removeEventListener("keydown", shortcut);
      window.removeEventListener("offline", network);
      window.removeEventListener("online", network);
    };
  }, [workspace]);

  function close() {
    if (hasChanges(workspace) && !window.confirm(leaveWarning)) return;
    leaving.current = true;
    void workspace.lock();
    onClose();
  }

  const status = saving ? "正在保存…" : dirty ? "未保存" : version ? "已保存" : "新建";
  const backup = (
    <button
      type="button"
      className="od-btn ov-backup"
      disabled={attaching || blocked || state.backingUp || state.backupStatus === "checking"}
      onClick={() => void workspace.backup()}
    >
      <FileDown />
      {state.backingUp ? "加密中…" : "下载密文备份"}
    </button>
  );
  return (
    <main className="ov-root" translate="no" spellCheck={false}>
      <header className="ov-bar">
        <button className="od-icon" aria-label="返回文档库" title="返回文档库" onClick={close}>
          <ArrowLeft />
        </button>
        <span className="ov-brand">
          <ShieldCheck />
          {source && !state.restoring ? "副本 · " + refDoc.id.slice(0, 6) : "个人私密文档"}
        </span>
        <span role="status" className="ov-status">
          {[offline && "离线", (draft || dirty || saving) && status].filter(Boolean).join(" · ")}
        </span>
        {draft && (
          <>
            <button
              className="od-icon"
              aria-label="锁定"
              title="锁定"
              onClick={() => {
                setShowFiles(false);
                void workspace.lock();
              }}
            >
              <LockKeyhole />
            </button>
            <button
              className="od-btn od-primary"
              onClick={() => void workspace.save()}
              disabled={!dirty || saving || attaching || state.limit !== "ok"}
            >
              <Save />
              保存
            </button>
          </>
        )}
      </header>
      {(warning || state.error || state.saveError || notice) && (
        <div className="ov-alert" role="alert">
          {warning && <div>{warning}</div>}
          {state.error && <div>{state.error}</div>}
          {!warning && state.saveError && <div>{state.saveError}</div>}
          {notice && (
            <div className="ov-backup-note">
              <span>{notice}</span>
              <input
                ref={verification}
                type="file"
                hidden
                aria-label="核对下载的备份"
                accept=".twvault"
                onChange={(event) => {
                  const selected = event.target.files?.[0];
                  event.target.value = "";
                  if (selected) void workspace.verifyBackup(selected);
                }}
              />
              {state.backupStatus !== "verified" && (
                <button
                  type="button"
                  className="od-btn"
                  disabled={state.backupStatus === "checking"}
                  onClick={() => verification.current?.click()}
                >
                  核对文件
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {draft ? (
        <>
          <section className="ov-writing">
            <input
              className="ov-title"
              aria-label="文档标题"
              placeholder="无标题文档"
              autoComplete="off"
              value={draft.title}
              onChange={(event) => workspace.change({ title: event.target.value })}
            />
            <textarea
              aria-label="Markdown 正文"
              placeholder="在这里写 Markdown…"
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              value={draft.markdown}
              onChange={(event) => workspace.change({ markdown: event.target.value })}
            />
          </section>
          {showFiles && (
            <section className="ov-files" id="ov-attachments" aria-label="已加密归档中的附件">
              {draft.assets.length === 0 && <p>暂无附件。文件将随文档一起加密，单个最多 8 MB。</p>}
              {draft.assets.map(({ name, dataBase64 }, index) => (
                <div key={index} className="ov-file">
                  <bdi>{name}</bdi>
                  <span>
                    {bytesLabel(
                      (dataBase64.length * 3) / 4 -
                        (dataBase64.endsWith("==") ? 2 : dataBase64.endsWith("=") ? 1 : 0),
                    )}
                  </span>
                  <button
                    className="od-icon"
                    aria-label={"取出 " + name}
                    title="取出明文文件"
                    onClick={() => workspace.extract(index)}
                  >
                    <Download />
                  </button>
                  <button
                    className="od-icon"
                    aria-label={"移除 " + name}
                    title="移除附件"
                    onClick={() => {
                      if (window.confirm("从文档中移除此附件？"))
                        workspace.change({ assets: draft.assets.filter((_, i) => i !== index) });
                    }}
                  >
                    <Trash2 />
                  </button>
                </div>
              ))}
            </section>
          )}
          <footer className="ov-tools">
            <button
              className="od-btn"
              aria-expanded={showFiles}
              aria-controls={showFiles ? "ov-attachments" : undefined}
              onClick={() => setShowFiles(!showFiles)}
            >
              <Paperclip />
              附件 {draft.assets.length}
            </button>
            <input
              hidden
              type="file"
              aria-label="选择本地附件"
              ref={fileInput}
              onChange={(event) => {
                const selected = event.target.files?.[0];
                event.target.value = "";
                if (selected) {
                  setShowFiles(true);
                  void workspace.attach(selected);
                }
              }}
            />
            <button
              className="od-btn"
              disabled={attaching || blocked}
              onClick={() => fileInput.current?.click()}
            >
              {attaching ? "读取中…" : "添加文件"}
            </button>
            <span className="ov-hint">隐藏页面或闲置 5 分钟后锁定</span>
            {backup}
          </footer>
        </>
      ) : (
        <div className="ov-scroll">
          <section className="ov-panel">
            <span className="ov-emblem">{phase === "locked" ? <LockKeyhole /> : <KeyRound />}</span>
            {phase === "start" && (
              <>
                <h1>新建私密文档</h1>
                <p>标题、正文和附件在本机加密后保存。仅供本人使用，不参与协作或云盘同步。</p>
                <p>每篇文档都有独立的恢复码。请准备好离线保存，服务方无法替你重置。</p>
                <button className="od-btn od-primary" onClick={() => workspace.start()}>
                  生成离线恢复码
                  <ChevronRight />
                </button>
              </>
            )}
            {phase === "backup" && (
              <>
                <h1>{state.restoring ? "保存副本的新恢复码" : "保存离线恢复码"}</h1>
                {state.restoring && (
                  <p>原备份已在本机验证。新副本使用独立密钥，原恢复码不能解锁副本。</p>
                )}
                {state.limit !== "ok" && (
                  <p>备份超过云端限制。确认后只在本机打开，不会自动上传。请保留原文件。</p>
                )}
                <p>
                  请完整抄录下方 43
                  位字符，区分大小写，单独存放在安全位置。下一步将隐藏并核对恢复码。
                </p>
                <code className="ov-code" dir="ltr">
                  {state.code}
                </code>
                <p>离开此页面会使本次设置失效。丢失恢复码且通行密钥不可用时，文档将无法找回。</p>
                <button className="od-btn od-primary" onClick={() => workspace.confirmBackup()}>
                  <Check />
                  我已离线备份，继续
                </button>
              </>
            )}
            {(phase === "confirm" || phase === "locked") && (
              <>
                <RecoveryGate key={gate + phase} workspace={workspace} state={state} />
                {phase === "locked" && !state.restoring && backup}
              </>
            )}
            {phase === "locking" && <h1 role="status">正在锁定文档…</h1>}
            {phase === "invalid" && <h1>无法打开私密文档</h1>}
          </section>
        </div>
      )}
    </main>
  );
}

function RecoveryGate({
  workspace,
  state,
}: {
  workspace: VaultWorkspace;
  state: ReturnType<VaultWorkspace["snapshot"]>;
}) {
  const creating = state.phase === "confirm";
  const localOnly = creating && state.restoring && state.limit !== "ok";
  const available = canTryPasskey();
  const [useKey, setUseKey] = useState(false);
  const [code, setCode] = useState("");
  const submit = (passkey: boolean) => {
    setCode("");
    void workspace.unlock(code, passkey);
  };
  return (
    <>
      <h1>{creating ? "确认离线备份" : state.restoring ? "解锁原始备份" : "文档已锁定"}</h1>
      {localOnly ? (
        <p>
          输入副本的新恢复码后即可在本机编辑。精简到云端限制内后，点击「保存」创建独立副本。请保留原文件。
        </p>
      ) : state.restoring ? (
        <p>
          {creating
            ? "重新输入新恢复码。确认后将用新密钥加密，并在你的文档库创建独立副本，原文档不会被覆盖。"
            : "请使用原文档的恢复码或已绑定的通行密钥。文件只在本机解密，验证后还需为副本备份新的恢复码。"}
        </p>
      ) : creating ? (
        <p>请重新输入刚才保存的恢复码。你可以同时设置通行密钥，方便日后解锁。</p>
      ) : (
        <p>
          {state.dirty
            ? "未保存的更改只在本页。请解锁，确认保存或验证备份后再离开。"
            : "使用这篇文档的离线恢复码解锁。服务方无法重置恢复码。"}
        </p>
      )}
      {!creating && state.hasKey && available && (
        <button className="od-btn" disabled={state.busy} onClick={() => submit(true)}>
          <Fingerprint />
          使用通行密钥解锁
        </button>
      )}
      <form
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          submit(creating && useKey);
        }}
      >
        <label htmlFor="ov-code">离线恢复码</label>
        <input
          className="od-input"
          id="ov-code"
          type="password"
          autoComplete="off"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          required
          placeholder="输入 43 位恢复码"
          value={code}
          disabled={state.busy}
          onChange={(event) => setCode(event.target.value)}
        />
        {creating && available && (
          <label className="ov-checkbox">
            <input
              type="checkbox"
              checked={useKey}
              disabled={state.busy}
              onChange={(event) => setUseKey(event.target.checked)}
            />
            设置通行密钥（可选）
          </label>
        )}
        {(creating || state.hasKey) && (
          <p>
            {available
              ? "通行密钥需要设备支持 PRF 并验证本人。若不可用，可单独使用恢复码。"
              : "当前浏览器不支持通行密钥，请使用恢复码。"}
          </p>
        )}
        <button className="od-btn od-primary" disabled={!code || state.busy}>
          {state.busy
            ? "正在验证…"
            : localOnly
              ? "确认并在本机打开"
              : creating
                ? state.restoring
                  ? "确认并创建私密副本"
                  : "确认并开始编辑"
                : "用恢复码解锁"}
        </button>
      </form>
      {creating && (
        <button className="od-btn" disabled={state.busy} onClick={() => workspace.start()}>
          重新生成恢复码
        </button>
      )}
    </>
  );
}
