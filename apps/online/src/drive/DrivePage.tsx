import { memo, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUpFromLine,
  Check,
  Cloud,
  FilePlus2,
  FileText,
  FolderOpen,
  HardDrive,
  Link2Off,
  LockKeyhole,
  RefreshCw,
  Save,
  ShieldCheck,
} from "lucide-react";
import { ThatsWriteEditor, type ThatsWritePlugin } from "@thatswrite/react";
import "@thatswrite/react/styles.css";
import { api, ApiError } from "../client/api.js";
import { ThemeSwitch } from "../ui/chrome.js";
import { DeviceFile } from "./DeviceFile.js";
import { prepareExport } from "./source.js";
import {
  bytesLabel,
  markdownAccept,
  markdownExtension,
  MAX_ATTACHMENT,
  type Entry,
  type Session,
} from "../shared/model.js";
import { createGoogleDrive, DriveFileTooLargeError } from "./google.js";
import { migrateToDrive } from "./migrate.js";
import {
  DriveError,
  type DriveDocument,
  type DriveErrorCode,
  type GoogleDriveConfig,
  type MigrationProgress,
} from "./types.js";
import "./drive.css";

const plugins: readonly ThatsWritePlugin[] = [
  { name: "private-drive", allowImagePreview: () => false, allowCodeHighlight: false },
];
const DriveEditor = memo(ThatsWriteEditor);
const formats = markdownAccept.replaceAll(",", "、");
const openLimit = bytesLabel(MAX_ATTACHMENT);

const errors: Record<DriveErrorCode, string> = {
  configuration: "请检查 Drive 客户端 ID、浏览器 API 密钥和项目编号。",
  unavailable: "Google 服务加载失败或操作超时，请检查网络和弹窗设置后重试。",
  unauthorized: "Drive 授权已失效。请重新授权，确认选择正确的 Google 账号。",
  denied: "未获得授权或文件不可访问，请检查账号和文件权限。",
  revocation: "本页已断开。请在 Google 账号的第三方应用连接中检查授权。",
  cancelled: "已取消选择文件。",
  invalid: "请检查文件名和路径。编辑器只打开有效的 UTF-8 Markdown 文件。",
  conflict: "版本或路径冲突。原稿未被覆盖，请重新检查文件或另存为新副本。",
  "not-private": "目标位置未通过私有性检查。已停止写入，请检查 Drive 共享权限。",
  verification: "未通过回读校验，请保留原稿并检查 Drive 中的副本。",
  network: "网络中断或 Drive 暂时不可用。请检查是否已生成副本，再重试。",
};
function explainFailure(error: unknown, kind: Task) {
  if (error instanceof DriveFileTooLargeError)
    return "文件超过 " + openLimit + "，无法在编辑器中打开。请选择较小的 Markdown 文件。";
  if (kind === "open" && error instanceof DriveError && error.code === "verification")
    return "文件信息或下载内容未通过校验，未替换当前文档。请重新打开文件。";
  if (error instanceof DriveError) return errors[error.code];
  if (error instanceof ApiError && [401, 403].includes(error.status))
    return "文档库登录已过期或权限不足。请返回文档库检查。";
  return "操作未完成，请检查网络、文档版本和账户权限后重试。";
}

const tasks = {
  prepare: "正在加载 Google 服务",
  authorize: "等待 Google 授权",
  disconnect: "正在撤销授权",
  open: "正在选择或读取文件",
  save: "正在创建并校验副本",
  list: "正在读取文档列表",
  migrate: "正在复制并回读文件",
};
type Task = keyof typeof tasks;

export function DrivePage({ session }: { session: Session }) {
  return (
    <main className="od-drive">
      <header className="od-drive-header">
        <a href="/" className="od-drive-back">
          <ArrowLeft />
          ThatsWrite 文档库
        </a>
        <span className="od-drive-user">{session.user?.name}</span>
        <ThemeSwitch />
      </header>
      {session.user && session.drive ? (
        <Workspace
          key={JSON.stringify([session.user.id, session.drive])}
          config={session.drive}
          userId={session.user.id}
        />
      ) : session.user ? (
        <section className="od-drive-intro od-drive-transfer">
          <div className="od-drive-mark">
            <HardDrive size={28} />
          </div>
          <h1>Google Drive</h1>
          <p>此站点尚未配置 Google 授权。你仍可通过设备上的云盘目录读写副本。</p>
          <div className="od-drive-info">
            <FileText />
            <div>
              <strong>在设备上编辑</strong>
              <p>在系统文件选择器中打开 Markdown。内容只在本机处理，修改后请下载副本。</p>
            </div>
          </div>
          <DeviceFile key={session.user.id} plugins={plugins} />
          <div className="od-drive-info">
            <ArrowUpFromLine />
            <div>
              <strong>迁出文档和素材</strong>
              <p>下载 ZIP，解压后将所需文件夹上传至云端硬盘。高密文档保持加密。</p>
            </div>
          </div>
          <a className="od-btn od-primary" href="/#/backup">
            备份文档库
          </a>
        </section>
      ) : (
        <Introduction title="请先登录 ThatsWrite">
          <p>返回文档库登录后，再单独连接 Google Drive。</p>
        </Introduction>
      )}
    </main>
  );
}

function Introduction({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="od-drive-intro">
      <div className="od-drive-mark">
        <HardDrive size={28} />
      </div>
      <h1>{title}</h1>
      <div className="od-drive-info">
        <FileText />
        <div>
          <strong>打开和编辑 Markdown</strong>
          <p>
            可打开你拥有的 {formats} 文件，大小上限为 {openLimit}
            。保存会新建私有副本，原文件保持不变。
          </p>
        </div>
      </div>
      <div className="od-drive-info">
        <ArrowUpFromLine />
        <div>
          <strong>迁出我的文档</strong>
          <p>将正文、素材和密文归档复制到新文件夹，逐项校验，保留文档库原稿。</p>
        </div>
      </div>
      <div className="od-drive-consent">{children}</div>
    </section>
  );
}

function Workspace({ config, userId }: { config: GoogleDriveConfig; userId: string }) {
  const [drive] = useState(() => createGoogleDrive(config));
  const [phase, setPhase] = useState<"initial" | "ready" | "connected">("initial");
  const [task, setTask] = useState<Task | null>(null);
  const active = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [panel, setPanel] = useState<"edit" | "export">("edit");
  const [file, setFile] = useState<DriveDocument | null>(null);
  const [text, setText] = useState("");
  const [name, setName] = useState("未命名.md");
  const [generation, setGeneration] = useState(0);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [selection, setSelection] = useState(new Set<string>());
  const [folder, setFolder] = useState("ThatsWrite 文档");
  const [progress, setProgress] = useState<MigrationProgress | null>(null);
  const [folderId, setFolderId] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const dirty = text !== (file?.markdown ?? "");
  const busy = task !== null;
  const connected = phase === "connected";
  const selected = entries?.filter((entry) => selection.has(entry.id)) ?? [];

  useEffect(() => {
    function teardown() {
      active.current?.abort();
      active.current = null;
      drive.dispose();
    }
    function hide() {
      teardown();
      setPhase("initial");
      setTask(null);
      setNotice("");
      setProgress(null);
      setError("");
      setPanel("edit");
      setEntries(null);
      setSelection(new Set());
      setFolderId("");
      setFile(null);
      setText("");
      setName("未命名.md");
    }
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("pagehide", hide);
      teardown();
    };
  }, [drive]);

  useEffect(() => {
    if (!dirty && task !== "migrate" && task !== "save") return;
    function protect(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty, task]);

  async function run(kind: Task, work: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setTask(kind);
    setCancelling(false);
    setError("");
    setNotice("");
    try {
      await work(controller.signal);
    } catch (reason) {
      if (active.current !== controller) return;
      if (reason instanceof DriveError && reason.code === "unauthorized") setPhase("ready");
      const message = controller.signal.aborted ? "已取消操作。" : explainFailure(reason, kind);
      setError(
        kind === "migrate"
          ? message + " 请检查 Drive 中已有副本的位置。重试将新建文件夹。"
          : message,
      );
    } finally {
      if (active.current === controller) {
        active.current = null;
        setTask(null);
        setCancelling(false);
        setProgress(null);
      }
    }
  }

  function connect() {
    if (phase === "initial")
      return run("prepare", async (signal) => {
        await drive.prepare();
        signal.throwIfAborted();
        setPhase("ready");
      });
    return run("authorize", async (signal) => {
      await drive.authorize();
      signal.throwIfAborted();
      setPhase("connected");
    });
  }

  function replaceDraft(next: DriveDocument | null) {
    setFile(next);
    setName(next?.name ?? "未命名.md");
    setText(next?.markdown ?? "");
    setGeneration((value) => value + 1);
    setError("");
    setNotice("");
  }
  function canReplace() {
    return !dirty || window.confirm("有尚未保存的更改。放弃当前草稿并继续？");
  }
  function unlink() {
    if (!canReplace()) return;
    void run("disconnect", async () => {
      setPhase("ready");
      setPanel("edit");
      replaceDraft(null);
      setEntries(null);
      setSelection(new Set());
      setFolderId("");
      await drive.disconnect();
    });
  }

  function open() {
    if (!canReplace()) return;
    void run("open", async (signal) => {
      const next = await drive.open();
      signal.throwIfAborted();
      replaceDraft(next);
    });
  }
  function save(asNew: boolean) {
    void run("save", async (signal) => {
      const next = asNew || !file ? await drive.saveAs(name, text) : await drive.save(file, text);
      signal.throwIfAborted();
      // An edit made during the upload remains dirty against this saved snapshot.
      setFile(next);
      setName(next.name);
      setNotice("已回读校验私有副本「" + next.name + "」，原文件未改动。");
    });
  }

  function list() {
    setPanel("export");
    setEntries(null);
    setSelection(new Set());
    setFolderId("");
    void run("list", async (signal) => {
      const library = await api.ownedLibrary(signal);
      signal.throwIfAborted();
      if (library.incomplete || library.nextCursor) {
        setError("文档列表未完整加载，请刷新列表后再迁出。");
        return;
      }
      const owned = library.documents.filter(
        (entry) => entry.owner === userId && entry.role === "owner" && entry.trashed === false,
      );
      setEntries(owned);
      setSelection(new Set(owned.map((entry) => entry.id)));
    });
  }

  function migrate() {
    setFolderId("");
    void run("migrate", async (signal) => {
      const files = await prepareExport(selected, signal);
      signal.throwIfAborted();
      const result = await migrateToDrive(drive, {
        folderName: folder,
        files,
        signal,
        onProgress: (value) => {
          if (!signal.aborted) setProgress(value);
        },
      });
      signal.throwIfAborted();
      setNotice("迁出完成，已校验 " + result.files.length + " 个文件。文档库原稿已保留。");
      setFolderId(result.folderId);
    });
  }

  const invalidName =
    !name.trim() || !markdownExtension.test(name) || /[\p{Cc}\p{Bidi_Control}/\\]/u.test(name);
  const invalidFolder =
    !folder.trim() ||
    folder === "." ||
    folder === ".." ||
    /[\p{Cc}\p{Bidi_Control}/\\]/u.test(folder);
  const all = !!entries?.length && selected.length === entries.length;
  const canCancel = task === "migrate" || task === "list";

  return (
    <>
      {!connected && (
        <Introduction title={phase === "initial" ? "连接 Google Drive" : "选择 Google 账号"}>
          <p>
            <ShieldCheck /> 授权与 ThatsWrite
            登录相互独立。只访问你选择或通过本应用创建的文件。Drive 编辑内容不会同步回文档库。
          </p>
          {dirty && <p>本页仍保留未保存的草稿。请确认重新授权的账号正确。</p>}
          <button className="od-btn od-primary" disabled={busy} onClick={connect}>
            <Cloud />
            {phase === "initial" ? "同意加载 Google 服务" : "授权访问指定文件"}
          </button>
        </Introduction>
      )}
      {connected && (
        <nav className="od-drive-nav" aria-label="Drive 工作台">
          <button
            className="od-btn"
            aria-pressed={panel === "edit"}
            disabled={busy}
            onClick={() => {
              setPanel("edit");
              setError("");
              setNotice("");
            }}
          >
            <FileText />
            编辑文件
          </button>
          <button
            className="od-btn"
            aria-pressed={panel === "export"}
            disabled={busy}
            onClick={() => {
              if (entries === null) list();
              else {
                setPanel("export");
                setNotice("");
                setError("");
              }
            }}
          >
            <ArrowUpFromLine />
            迁出文档
          </button>
          <button className="od-btn od-drive-unlink" disabled={busy} onClick={unlink}>
            <Link2Off />
            解绑
          </button>
        </nav>
      )}

      {(task || notice || error) && (
        <div className="od-drive-message" role={error ? "alert" : "status"}>
          <span>{task ? (cancelling ? "正在取消…" : tasks[task] + "…") : error || notice}</span>
          {progress && (
            <span>
              {progress.completed} / {progress.total} · {progress.path}
            </span>
          )}
          {canCancel && (
            <button
              className="od-btn"
              disabled={cancelling}
              onClick={() => {
                setCancelling(true);
                active.current?.abort();
              }}
            >
              取消
            </button>
          )}
          {!task && !error && notice && panel === "export" && folderId && (
            <a
              href={"https://drive.google.com/drive/folders/" + encodeURIComponent(folderId)}
              target="_blank"
              rel="noreferrer"
            >
              查看文件夹
            </a>
          )}
        </div>
      )}

      {(connected || file || dirty) && (
        <section
          className="od-drive-work"
          hidden={!connected || panel !== "edit"}
          aria-label="Drive 文件"
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              const asNew = event.shiftKey || !file;
              if (!busy && (!asNew || !invalidName)) save(asNew);
            }
          }}
        >
          <div className="od-drive-actions">
            <button className="od-btn" disabled={busy} onClick={open}>
              <FolderOpen />
              打开文件
            </button>
            <button
              className="od-btn"
              disabled={busy}
              onClick={() => {
                if (canReplace()) replaceDraft(null);
              }}
            >
              <FilePlus2 />
              新建
            </button>
            <span className="od-drive-state">
              {dirty ? "未保存" : file ? "无本地更改" : "空白文档"}
            </span>
          </div>
          <div className="od-drive-actions">
            <input
              aria-label="另存文件名"
              className="od-input"
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
              aria-invalid={invalidName}
            />
            {file && (
              <button className="od-btn od-primary" disabled={busy} onClick={() => save(false)}>
                <Save />
                保存副本
              </button>
            )}
            <button
              className={file ? "od-btn" : "od-btn od-primary"}
              disabled={busy || invalidName}
              onClick={() => save(true)}
            >
              另存为
            </button>
          </div>
          <p className="od-drive-hint">
            {invalidName
              ? "请输入以 " + formats + " 结尾的文件名。"
              : "另存为使用上方文件名。所有保存都会在“我的云端硬盘”新建私有副本，不覆盖原文件。"}
          </p>
          {file && (
            <div className="od-drive-current">
              当前文件 · {file.name} · ID {file.id}
            </div>
          )}
          <DriveEditor
            key={generation}
            value={text}
            onChange={setText}
            plugins={plugins}
            showModeHint={false}
            readOnly={task === "open"}
            storageKey="thatswrite:drive-mode"
            placeholder="在此书写 Markdown，或从 Google Drive 打开文件…"
            ariaLabel="Drive Markdown 正文"
          />
        </section>
      )}

      {connected && panel === "export" && (
        <section className="od-drive-export" aria-label="迁出文档">
          <div className="od-drive-actions">
            <h1>迁出我的文档</h1>
            <button className="od-btn" disabled={busy} onClick={list}>
              <RefreshCw />
              刷新列表
            </button>
          </div>
          <p>
            仅列出你拥有且未删除的文档。将复制正文与素材，私密文档仅复制密文归档。即使同名也会新建文件夹，原稿保留。
          </p>
          {entries?.length === 0 && <p className="od-drive-empty">文档库中暂无可迁出的文档。</p>}
          {!!entries?.length && (
            <>
              <label className="od-drive-folder">
                新文件夹名称
                <input
                  className="od-input"
                  disabled={busy}
                  value={folder}
                  aria-invalid={invalidFolder}
                  onChange={(event) => setFolder(event.target.value)}
                />
              </label>
              {invalidFolder && <p role="alert">请输入单个有效的文件夹名称，不含路径分隔符。</p>}
              <div className="od-drive-select">
                <label>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={all}
                    onChange={() =>
                      setSelection(new Set(all ? [] : entries.map((entry) => entry.id)))
                    }
                  />
                  全选
                </label>
                <span>
                  已选 {selected.length} / {entries.length} 篇
                </span>
              </div>
              <div className="od-drive-list">
                {entries.map((entry) => (
                  <label key={entry.id}>
                    <input
                      type="checkbox"
                      checked={selection.has(entry.id)}
                      disabled={busy}
                      onChange={() => {
                        const next = new Set(selection);
                        if (!next.delete(entry.id)) next.add(entry.id);
                        setSelection(next);
                      }}
                    />
                    {entry.kind === "vault" ? <LockKeyhole /> : <FileText />}
                    <span>
                      {entry.kind === "vault"
                        ? "密文归档 · " + entry.id
                        : entry.title || "未命名文档"}
                    </span>
                    <span>{bytesLabel(entry.bytes)}</span>
                  </label>
                ))}
              </div>
              <div className="od-drive-actions">
                <button
                  className="od-btn od-primary"
                  disabled={busy || invalidFolder || !selected.length}
                  onClick={migrate}
                >
                  <Check />
                  复制到 Google Drive
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
