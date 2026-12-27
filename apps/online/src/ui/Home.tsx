import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Cloud,
  Copy,
  Ellipsis,
  FileArchive,
  FilePlus2,
  Files,
  FileText,
  HardDrive,
  KeyRound,
  LockKeyhole,
  LogOut,
  Menu,
  MessageCircleQuestion,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  Upload,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { api, ApiError, explain, post } from "../client/api.js";
import {
  bytesLabel,
  docLink,
  docPath,
  markdownAccept,
  markdownExtension,
  MAX_MARKDOWN,
  type Entry,
  type Library,
  type Session,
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
  zakoAccountPage,
  type Option,
} from "./chrome.js";
import { Landscape } from "./Landscape.js";
import { BackupPanel } from "./BackupPanel.js";
import { templates } from "./templates.js";
import "./home.css";

type Section = "mine" | "stars" | "shared" | "vault" | "trash";
type Decision = { item: Entry; erase: boolean };
const navigation: [Section, string, LucideIcon][] = [
  ["mine", "我的文档", Files],
  ["stars", "星标", Star],
  ["shared", "与我共享", Users],
  ["vault", "高密文档", LockKeyhole],
  ["trash", "回收站", Trash2],
];
const labels = {
  manager: "管理",
  viewer: "查看",
  commenter: "评论",
  editor: "编辑",
  owner: "所有者",
};
const empty = {
  mine: "还没有文档，选择上方模板或导入 Markdown 开始写作。",
  shared: "收到的授权或已接受的邀请会出现在这里。",
  stars: "给文档加上星标，以便下次快速找到。",
  trash: "回收站是空的。",
  vault: "高密文档只在你的设备上解密。请单独保管每一份恢复码。",
};
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
export function dateLabel(value: number) {
  const today = new Date(),
    date = new Date(value);
  if (today.toDateString() === date.toDateString())
    return "今天 " + date.toTimeString().slice(0, 5);
  return dateFormat.format(date).split(" ")[0]!;
}
function TemplateThumb({ index }: { index: number }) {
  if (index === 0)
    return (
      <div className="od-thumb od-blank">
        <Plus size={28} />
      </div>
    );
  return (
    <div className={"od-thumb od-template-" + index}>
      {index === 3 ? (
        <Landscape />
      ) : (
        <div className="od-paper-preview" aria-hidden>
          <strong />
          <span />
          <span />
          {index === 1 ? (
            <>
              <i />
              <i />
              <i />
            </>
          ) : (
            <b>
              <em />
              <em />
              <em />
              <em />
              <em />
            </b>
          )}
        </div>
      )}
    </div>
  );
}
interface Props {
  user: User;
  login?: Session["login"];
  logout: () => Promise<void>;
  restore: (file: File) => void;
  onSessionLost: () => void;
}
export function Home(props: Props) {
  return <AccountHome key={props.user.id} {...props} />;
}

function mergePage(previous: Library, page: Library): Library {
  const entries = new Map(previous.documents.map((d) => [docLink(d), d]));
  for (const entry of page.documents) entries.set(docLink(entry), entry);
  return {
    ...previous,
    documents: [...entries.values()],
    nextCursor: page.nextCursor,
    incomplete: previous.incomplete || page.incomplete,
  };
}

function AccountHome({ user, login, logout, restore, onSessionLost }: Props) {
  const accountPage = zakoAccountPage(login);
  const [library, setLibrary] = useState<Library | null>(null);
  const [section, select] = useState<Section>("mine");
  const [question, ask] = useState<Decision | null>(null);
  const [popup, show] = useState<"account" | "privacy" | "navigation" | "backup" | null>(() =>
    location.hash === "#/backup" ? "backup" : null,
  );
  const [loading, setLoading] = useState<"first" | "more" | "refresh" | null>("first");
  const [closed, setClosed] = useState(false);
  const [pageError, setPageError] = useState("");
  const [error, warn] = useState("");
  const [notice, say] = useState("");
  const [search, filter] = useState("");
  const [busy, setBusy] = useState(false);
  const [sort, setSort] = useState<"updated" | "bytes" | "title">("updated");
  const [ascending, setAscending] = useState(false);
  const [collapsed, collapse] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
  const query = useRef<HTMLInputElement>(null);
  const session = useRef<AbortController | null>(null);
  const current = useRef<AbortController | null>(null);
  const depth = useRef(1);
  const lost = useRef(onSessionLost);
  useLayoutEffect(() => {
    lost.current = onSessionLost;
  }, [onSessionLost]);
  const stop = useCallback(() => {
    session.current?.abort();
    current.current?.abort();
    session.current = null;
    current.current = null;
  }, []);
  useLayoutEffect(() => {
    session.current = new AbortController();
    if (location.hash === "#/backup") history.replaceState(null, "", "#/");
    return stop;
  }, [stop]);
  const close = useCallback(() => {
    stop();
    setLibrary(null);
    ask(null);
    show(null);
    setClosed(true);
  }, [stop]);
  const sessionLost = useCallback(
    (err: unknown) => {
      if (!(err instanceof ApiError) || (err.status !== 401 && err.code !== "account_changed"))
        return false;
      close();
      lost.current();
      return true;
    },
    [close],
  );

  const load = useCallback(
    async (previous?: Library, silent = false) => {
      if (!session.current || (previous && (!previous.nextCursor || current.current))) return;
      current.current?.abort();
      const controller = (current.current = new AbortController());
      const { signal } = controller;
      setLoading(previous ? "more" : silent ? "refresh" : "first");
      setPageError("");
      let result = previous;
      let count = previous ? depth.current : 0;
      // Revalidate the expanded range from the new first page. Old cursors
      // may no longer describe the same grants after a refresh.
      const target = previous ? count + 1 : depth.current;
      try {
        do {
          const page: Library = await api.library(signal, result?.nextCursor);
          if (signal.aborted) return;
          result = result ? mergePage(result, page) : page;
          count++;
        } while (count < target && result.nextCursor);
        depth.current = count;
        setLibrary(result);
        if (!silent) warn("");
      } catch (err) {
        if (signal.aborted || sessionLost(err)) return;
        if (result) {
          depth.current = count;
          setLibrary(result);
          setPageError(explain(err));
        } else warn(explain(err));
      } finally {
        if (!signal.aborted) {
          current.current = null;
          setLoading(null);
        }
      }
    },
    [sessionLost],
  );
  useEffect(() => {
    if (closed) return;
    document.title = "文档库 · ThatsWrite";
    void load();
    // A request started before focus may still belong to the previous tab's account.
    const update = () => {
      if (!document.hidden) void load(undefined, true);
    };
    window.addEventListener("focus", update);
    const interval = setInterval(() => {
      if (!current.current) update();
    }, 45000);
    return () => {
      window.removeEventListener("focus", update);
      clearInterval(interval);
    };
  }, [load, closed]);
  useEffect(() => {
    if (closed) return;
    function shortcut(e: KeyboardEvent) {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "k" &&
        !popup &&
        !question &&
        !e.isComposing
      ) {
        e.preventDefault();
        query.current?.select();
        query.current?.focus();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [closed, popup, question]);
  function choose(next: Section) {
    select(next);
    filter("");
    warn("");
    show(null);
  }
  async function run(task: (signal: AbortSignal) => Promise<void>) {
    const signal = session.current?.signal;
    if (busy || !signal) return;
    try {
      setBusy(true);
      warn("");
      await task(signal);
    } catch (e) {
      if (!signal.aborted && !sessionLost(e)) warn(explain(e));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  function navigate(entry: Entry) {
    if (session.current) location.hash = docLink(entry);
  }
  function create(name: string, source: string | File) {
    const route = location.hash;
    void run(async (signal) => {
      // The hash changes before App handles hashchange and unmounts this page.
      const active = () => !signal.aborted && location.hash === route;
      let text: string;
      if (typeof source === "string") text = source;
      else {
        let bytes: ArrayBuffer;
        try {
          bytes = await source.arrayBuffer();
        } catch {
          if (active()) warn("文件读取失败，请重新选择文件");
          return;
        }
        if (!active()) return;
        if (bytes.byteLength !== source.size) {
          warn("文件未完整读取，请从设备重新选择");
          return;
        }
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          if (text.includes("\0")) throw new Error("binary file");
        } catch {
          warn("文件不是有效的 UTF-8 文本，请检查编码");
          return;
        }
      }
      const entry = await api.create(name, text);
      if (active()) navigate(entry);
    });
  }
  function start(index = 0) {
    const template = templates[index]!;
    const matches = new Set(library?.documents.map((d) => d.title));
    let name: string = template.name;
    for (let i = 2; matches.has(name); i++) name = template.name + " " + i;
    create(name, template.body);
  }
  function vault() {
    if (session.current && !busy) location.hash = "#/new/" + crypto.randomUUID();
  }
  function importFile(file: File) {
    if (!session.current) return;
    if (/\.twvault$/i.test(file.name)) {
      restore(file);
      return;
    }
    if (!markdownExtension.test(file.name) || file.size > MAX_MARKDOWN) {
      warn(
        "请选择 1 MB 以内的 Markdown 文件（.md、.markdown、.mdown、.mkd），或导入 .twvault 密文备份",
      );
      return;
    }
    create(
      file.name
        .replace(markdownExtension, "")
        .slice(0, 128)
        .replace(/[\uD800-\uDBFF]$/, "")
        .trim() || "未命名文档",
      file,
    );
  }
  async function action(item: Entry, op: "trash" | "delete" | "star") {
    ask(null);
    await run(async (signal) => {
      const body =
        op === "trash"
          ? { trashed: !item.trashed }
          : op === "star"
            ? { starred: !item.starred }
            : { version: item.version };
      await post(docPath(item) + "/" + op, body, signal);
      if (signal.aborted) return;
      if (op !== "star")
        say(
          op === "delete" ? "文档已永久删除" : item.trashed ? "已恢复为私有文档" : "已移到回收站",
        );
      await load(undefined, true);
    });
  }
  const clear = useCallback(() => say(""), []);
  function ordering(key: typeof sort, label: string) {
    const Icon = ascending ? ArrowUp : ArrowDown;
    return (
      <button
        onClick={() => {
          setSort(key);
          setAscending(key === sort ? !ascending : key === "title");
        }}
      >
        {label}
        {key === sort && <Icon size={13} />}
      </button>
    );
  }
  function more(item: Entry): Option[] {
    if (item.trashed)
      return [
        { label: "恢复文档", icon: ArchiveRestore, run: () => void action(item, "trash") },
        { label: "永久删除", icon: Trash2, danger: true, run: () => ask({ item, erase: true }) },
      ];
    const options: Option[] = [{ label: "打开文档", icon: BookOpen, run: () => navigate(item) }];
    if (item.role === "owner")
      options.push(
        {
          label: item.starred ? "取消星标" : "添加星标",
          icon: Star,
          run: () => void action(item, "star"),
        },
        { label: "移到回收站", icon: Trash2, danger: true, run: () => ask({ item, erase: false }) },
      );
    return options;
  }
  function sidebar(): ReactNode {
    return (
      <>
        <nav aria-label="文档分类">
          {navigation.map(([key, name, Icon]) => (
            <button
              key={key}
              aria-current={section === key ? "page" : undefined}
              onClick={() => choose(key)}
            >
              <Icon size={18} />
              {name}
            </button>
          ))}
        </nav>
        <div className="od-side-rule" />
        <a className="od-drive-link" href="/drive/">
          <HardDrive size={18} />
          Google Drive
          <ArrowUpRight size={14} />
        </a>
        <button className="od-drive-link" onClick={() => show("backup")}>
          <FileArchive size={18} />
          备份文档库
        </button>
        <div className="od-usage">
          <div>
            <Cloud size={16} />
            免费空间
          </div>
          <progress value={library?.used ?? 0} max={library?.quota ?? 1} aria-label="存储用量" />
          <small>{library ? bytesLabel(library.used) : "—"} / 100 MB</small>
        </div>
        <button className="od-me" onClick={() => show("account")}>
          <Avatar name={user.name} />
          <span>{user.name}</span>
          <ChevronsUpDown size={16} />
        </button>
      </>
    );
  }
  const needle = search.toLocaleLowerCase().trim();
  const visible = (library?.documents ?? [])
    .filter((d) => {
      if (needle)
        return (
          (section === "trash" ? d.trashed : !d.trashed) &&
          d.title.toLocaleLowerCase().includes(needle)
        );
      if (section === "trash") return d.trashed;
      if (d.trashed) return false;
      if (section === "stars") return d.starred;
      if (section === "shared") return d.owner !== user.id;
      if (section === "vault") return d.kind === "vault";
      return d.owner === user.id;
    })
    .sort(
      (a, b) =>
        (ascending ? 1 : -1) *
        (sort === "title" ? a.title.localeCompare(b.title, "zh-CN") : a[sort] - b[sort]),
    );
  const heading = needle ? "搜索结果" : navigation.find((n) => n[0] === section)![1];
  const canPage = library?.nextCursor && (section === "shared" || (needle && section !== "trash"));
  if (closed || (loading && !library)) return <Loading />;
  return (
    <div className="od-home">
      <aside className="od-side">
        <Mark />
        {sidebar()}
      </aside>
      <main className="od-main">
        <div className="od-home-top">
          <button
            aria-label="打开导航"
            aria-haspopup="dialog"
            aria-expanded={popup === "navigation"}
            className="od-icon od-mobile-nav"
            onClick={() => show("navigation")}
          >
            <Menu />
          </button>
          <label className="od-search">
            <Search size={16} />
            <input
              type="search"
              aria-label="搜索文档"
              placeholder={section === "trash" ? "搜索回收站" : "搜索文档"}
              ref={query}
              value={search}
              onChange={(e) => filter(e.target.value)}
            />
            {!search && <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl "}K</kbd>}
          </label>
          <button
            className="od-icon"
            aria-label="刷新文档"
            title="刷新文档"
            onClick={() => void load()}
          >
            <RefreshCw className={loading === "first" ? "od-spin" : ""} />
          </button>
          <ThemeSwitch />
          <button
            className="od-icon"
            aria-label="隐私与数据"
            title="隐私与数据"
            onClick={() => show("privacy")}
          >
            <MessageCircleQuestion />
          </button>
        </div>
        <div className="od-list">
          <header className="od-library-title">
            <h1>{heading}</h1>
            {section !== "trash" && (
              <>
                <button
                  className="od-btn od-import"
                  title="导入 Markdown 或密文备份"
                  aria-label="导入文件"
                  disabled={busy}
                  onClick={() => upload.current?.click()}
                >
                  <Upload />
                  <span>导入</span>
                </button>
                <input
                  hidden
                  type="file"
                  accept={markdownAccept + ",.twvault"}
                  ref={upload}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) importFile(file);
                  }}
                />
                <div className="od-split-btn">
                  <button
                    className="od-btn od-primary"
                    disabled={busy}
                    onClick={() => (section === "vault" ? vault() : start())}
                  >
                    <Plus />
                    {section === "vault" ? "新建高密文档" : "新建文档"}
                  </button>
                  <Options
                    trigger={<ChevronDown size={16} />}
                    className="od-btn od-primary"
                    label="选择新建类型"
                    items={[
                      { label: "空白文档", icon: FilePlus2, run: () => start() },
                      { label: "高密文档", icon: LockKeyhole, run: vault },
                      null,
                      ...templates.slice(1).map((t, i) => ({
                        label: t.title,
                        icon: FileText,
                        run: () => start(i + 1),
                      })),
                    ]}
                  />
                </div>
              </>
            )}
          </header>
          {error && (
            <div className="od-home-message">
              <Warning>{error}</Warning>
              <button className="od-icon" aria-label="关闭错误提示" onClick={() => warn("")}>
                <X />
              </button>
            </div>
          )}
          {library?.incomplete && (
            <Warning>部分共享文档暂未能加载。你仍可以通过原链接访问。</Warning>
          )}
          {!needle && section === "mine" && (
            <section className="od-templates">
              <button
                className="od-section-title"
                aria-expanded={!collapsed}
                onClick={() => collapse(!collapsed)}
              >
                <ChevronRight size={15} />
                从模板开始
              </button>
              {!collapsed && (
                <div>
                  {templates.map((t, index) => (
                    <button key={t.title} disabled={busy} onClick={() => start(index)}>
                      <TemplateThumb index={index} />
                      <span>{t.title}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}
          {section === "vault" && !needle && (
            <p className="od-vault-note">
              <ShieldCheck size={18} />
              个人高密文档使用端到端加密。解锁前仅显示文档编号。
            </p>
          )}
          {section === "trash" && (
            <p className="od-support">回收站占用存储空间。恢复后只有你能访问，永久删除无法撤销。</p>
          )}
          <section aria-label="文档列表" className="od-doc-list">
            <div className="od-list-head">
              {ordering("title", "名称")}
              {ordering("updated", "修改时间")}
              {ordering("bytes", "大小")}
            </div>
            {visible.map((d) => (
              <div key={docLink(d)} className="od-row">
                <button
                  className="od-row-main"
                  disabled={d.trashed}
                  onClick={() => navigate(d)}
                  title={d.title}
                >
                  {d.kind === "vault" ? <LockKeyhole size={19} /> : <FileText size={19} />}
                  <span>{d.title}</span>
                  {d.starred && <Star size={14} className="od-fav" fill="currentColor" />}
                  {d.role !== "owner" && <small>可{labels[d.role]}</small>}
                  {d.requests > 0 && <small>{d.requests} 条申请</small>}
                </button>
                <time title={dateFormat.format(d.updated)}>{dateLabel(d.updated)}</time>
                <span>{bytesLabel(d.bytes)}</span>
                <Options label={d.title + "的操作"} trigger={<Ellipsis />} items={more(d)} />
              </div>
            ))}
            {canPage && (
              <div className="od-more-shared">
                {pageError && <Warning>{pageError}</Warning>}
                {needle && <p className="od-support">搜索结果仅包含已加载的文档。</p>}
                <button className="od-btn" disabled={!!loading} onClick={() => void load(library)}>
                  {loading === "more"
                    ? "正在加载…"
                    : pageError
                      ? "重试加载共享文档"
                      : "加载更多共享文档"}
                </button>
              </div>
            )}
            {!visible.length && !canPage && (
              <div className="od-library-empty">
                {needle ? (
                  <Search size={28} />
                ) : section === "vault" ? (
                  <LockKeyhole size={28} />
                ) : (
                  <Files size={28} />
                )}
                <p>{needle ? "没有找到匹配的文档" : empty[section]}</p>
                {needle && (
                  <button className="od-link" onClick={() => filter("")}>
                    清空搜索
                  </button>
                )}
                {section === "shared" && !needle && (
                  <button className="od-link" onClick={() => show("account")}>
                    查看我的账号 ID
                  </button>
                )}
              </div>
            )}
          </section>
        </div>
      </main>
      {popup === "navigation" && (
        <Sheet title="文档库" close={() => show(null)}>
          <div className="od-side-small">{sidebar()}</div>
        </Sheet>
      )}
      {popup === "backup" && (
        <BackupPanel key={user.id} accountId={user.id} close={() => show(null)} />
      )}
      {popup === "privacy" && (
        <Sheet title="隐私与数据" close={() => show(null)}>
          <Privacy />
        </Sheet>
      )}
      {popup === "account" && (
        <Sheet compact title="我的账号" close={() => show(null)}>
          <div className="od-account">
            <Avatar name={user.name} />
            <strong>{user.name}</strong>免费版
          </div>
          <p className="od-support">让文档所有者用以下账号 ID 邀请你。</p>
          <div className="od-copy-id">
            <code>{user.id}</code>
            <button
              aria-label="复制账号 ID"
              title="复制账号 ID"
              className="od-icon"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(user.id);
                  say("已复制账号 ID");
                } catch {
                  say("复制失败，请长按或选中账号 ID 复制");
                }
              }}
            >
              <Copy />
            </button>
          </div>
          {accountPage && (
            <a
              className="od-account-link"
              href={accountPage}
              target="_blank"
              rel="noopener noreferrer"
            >
              <KeyRound size={20} aria-hidden="true" />
              <span>
                <strong>Zako 账号管理</strong>
                <small>管理通行密钥或退出 Zako</small>
              </span>
              <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          )}
          <div className="od-actions">
            <button className="od-btn" onClick={() => show("privacy")}>
              <ShieldCheck />
              隐私与数据
            </button>
            <button
              className="od-btn"
              onClick={() => {
                close();
                void logout();
              }}
            >
              <LogOut />
              {accountPage ? "退出文档库" : "退出登录"}
            </button>
          </div>
        </Sheet>
      )}
      {question && (
        <Sheet
          compact
          title={question.erase ? "永久删除文档？" : "移到回收站？"}
          close={() => ask(null)}
        >
          <p>
            《{question.item.title}》
            {question.erase
              ? "及其所有附件和版本将被删除，此操作不可撤销。"
              : "的所有分享权限和邀请将失效，仍可从回收站恢复正文。"}
          </p>
          <div className="od-actions">
            <button className="od-btn" onClick={() => ask(null)}>
              取消
            </button>
            <button
              className="od-btn od-destructive"
              onClick={() => void action(question.item, question.erase ? "delete" : "trash")}
            >
              {question.erase ? "永久删除" : "移到回收站"}
            </button>
          </div>
        </Sheet>
      )}
      <Notice text={notice} clear={clear} />
    </div>
  );
}
