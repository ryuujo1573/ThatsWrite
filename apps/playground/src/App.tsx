import {
  cjkEmphasisPlugin,
  highlightPlugin,
  treeBlockPlugin,
  type EditorMode,
  type ThatsWritePlugin,
} from "@thatswrite/core";
import { ThatsWriteEditor, ThatsWriteView, useModeStorage } from "@thatswrite/react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Columns2,
  Copy,
  Eye,
  FileText,
  FolderTree,
  Highlighter,
  Languages,
  Layers,
  Lock,
  Moon,
  PenLine,
  RotateCcw,
  Sun,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { DUAL_SECONDARY_DOC, SAMPLE_DOCS } from "./sample-docs.js";

type ViewLayout = "edit" | "split" | "dual";
type ThemeMode = "light" | "dark";

const THEME_STORAGE_KEY = "thatswrite:playground:theme";
const SHARED_MODE_STORAGE_KEY = "thatswrite:playground:mode";

const HIGHLIGHT_PLUGIN = highlightPlugin();
const CJK_EMPHASIS_PLUGIN = cjkEmphasisPlugin();
const TREE_BLOCK_PLUGIN = treeBlockPlugin();

const MODE_LABELS: Record<EditorMode, string> = {
  pure: "纯编辑",
  live: "实时预览",
  source: "源代码",
};

function readInitialTheme(): ThemeMode {
  if (typeof window === "undefined") return "light";
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function countStats(markdown: string): { chars: number; words: number; lines: number } {
  const chars = markdown.length;
  const lines = markdown.length === 0 ? 0 : markdown.split(/\r?\n/).length;
  const cjkMatches = markdown.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g);
  const latinMatches = markdown.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, " ").match(/[A-Za-z0-9_]+/g);
  const words = (cjkMatches?.length ?? 0) + (latinMatches?.length ?? 0);
  return { chars, words, lines };
}

export function App() {
  const defaultDoc = SAMPLE_DOCS[0]!;
  const [selectedDocId, setSelectedDocId] = useState<string>(defaultDoc.id);
  const [markdown, setMarkdown] = useState<string>(defaultDoc.content);
  const [secondaryMarkdown, setSecondaryMarkdown] = useState<string>(DUAL_SECONDARY_DOC);
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [layout, setLayout] = useState<ViewLayout>("edit");
  const [readOnly, setReadOnly] = useState<boolean>(false);
  const [enableHighlight, setEnableHighlight] = useState<boolean>(true);
  const [enableCjkEmphasis, setEnableCjkEmphasis] = useState<boolean>(true);
  const [enableTreeBlock, setEnableTreeBlock] = useState<boolean>(true);
  const [currentMode] = useModeStorage({ storageKey: SHARED_MODE_STORAGE_KEY });
  const [showRawMarkdown, setShowRawMarkdown] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  const activePlugins = useMemo<ThatsWritePlugin[]>(() => {
    const list: ThatsWritePlugin[] = [];
    if (enableHighlight) list.push(HIGHLIGHT_PLUGIN);
    if (enableCjkEmphasis) list.push(CJK_EMPHASIS_PLUGIN);
    if (enableTreeBlock) list.push(TREE_BLOCK_PLUGIN);
    return list;
  }, [enableHighlight, enableCjkEmphasis, enableTreeBlock]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.classList.toggle("dark", theme === "dark");
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors.
    }
  }, [theme]);

  const activeDoc = useMemo(
    () => SAMPLE_DOCS.find((doc) => doc.id === selectedDocId) ?? defaultDoc,
    [selectedDocId, defaultDoc],
  );

  const isModified = markdown !== activeDoc.content;
  const stats = useMemo(() => countStats(markdown), [markdown]);

  const handleSelectDoc = useCallback((docId: string) => {
    const nextDoc = SAMPLE_DOCS.find((doc) => doc.id === docId);
    if (!nextDoc) return;
    setSelectedDocId(nextDoc.id);
    setMarkdown(nextDoc.content);
  }, []);

  const handleResetDoc = useCallback(() => {
    setMarkdown(activeDoc.content);
  }, [activeDoc]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === "light" ? "dark" : "light"));
  }, []);

  const handleCopyMarkdown = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }, [markdown]);

  return (
    <div className="min-h-screen flex flex-col bg-base-200 text-base-content transition-colors duration-150">
      {/* Top compact navigation bar */}
      <header className="sticky top-0 z-30 border-b border-base-300 bg-base-100/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          {/* Brand + sample doc selector */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary text-primary-content shadow-xs">
                <PenLine className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="flex items-baseline gap-2">
                <span className="text-sm font-semibold tracking-tight">ThatsWrite</span>
                <span className="hidden text-xs text-base-content/60 sm:inline">
                  三模式 Markdown 编辑器
                </span>
              </div>
            </div>

            <div className="h-4 w-px bg-base-300 hidden sm:block" aria-hidden="true" />

            <div className="flex items-center gap-1.5">
              <FileText className="h-3.5 w-3.5 text-base-content/60" aria-hidden="true" />
              <label className="sr-only" htmlFor="sample-doc-select">
                选择示例文档
              </label>
              <select
                id="sample-doc-select"
                className="select select-xs select-bordered bg-base-100 font-medium"
                value={selectedDocId}
                onChange={(event) => handleSelectDoc(event.target.value)}
              >
                {SAMPLE_DOCS.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.title}
                  </option>
                ))}
              </select>

              {isModified && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs gap-1 text-base-content/70"
                  onClick={handleResetDoc}
                  title="恢复当前示例文档原始内容"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">重置</span>
                </button>
              )}
            </div>
          </div>

          {/* View layout + readOnly + theme controls */}
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="join border border-base-300 bg-base-200/70 p-0.5 rounded-lg"
              role="group"
              aria-label="视图模式"
            >
              <button
                type="button"
                className={`btn btn-xs join-item border-0 gap-1 ${
                  layout === "edit" ? "btn-primary" : "btn-ghost"
                }`}
                onClick={() => setLayout("edit")}
                aria-pressed={layout === "edit"}
              >
                <PenLine className="h-3.5 w-3.5" aria-hidden="true" />
                <span>编辑</span>
              </button>
              <button
                type="button"
                className={`btn btn-xs join-item border-0 gap-1 ${
                  layout === "split" ? "btn-primary" : "btn-ghost"
                }`}
                onClick={() => setLayout("split")}
                aria-pressed={layout === "split"}
              >
                <Columns2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>分屏对比</span>
              </button>
              <button
                type="button"
                className={`btn btn-xs join-item border-0 gap-1 ${
                  layout === "dual" ? "btn-primary" : "btn-ghost"
                }`}
                onClick={() => setLayout("dual")}
                aria-pressed={layout === "dual"}
              >
                <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                <span>双实例联动</span>
              </button>
            </div>

            <div
              className="flex items-center gap-1"
              role="group"
              aria-label="非 GFM 语法插件开关"
            >
              <label
                className="btn btn-xs btn-ghost gap-1 cursor-pointer border border-base-300/80"
                title="启用或关闭七色荧光笔插件（关闭后按纯 GFM 字面保留 ==text==）"
              >
                <Highlighter className="h-3.5 w-3.5 text-base-content/70" aria-hidden="true" />
                <span className="text-xs">荧光笔</span>
                <input
                  type="checkbox"
                  className="toggle toggle-xs toggle-primary"
                  checked={enableHighlight}
                  onChange={(event) => setEnableHighlight(event.target.checked)}
                  aria-label="切换七色荧光笔插件"
                />
              </label>

              <label
                className="btn btn-xs btn-ghost gap-1 cursor-pointer border border-base-300/80"
                title="启用或关闭 CJK 标点旁强调插件（如 中文**“加粗”**示例）"
              >
                <Languages className="h-3.5 w-3.5 text-base-content/70" aria-hidden="true" />
                <span className="text-xs">CJK 强调</span>
                <input
                  type="checkbox"
                  className="toggle toggle-xs toggle-primary"
                  checked={enableCjkEmphasis}
                  onChange={(event) => setEnableCjkEmphasis(event.target.checked)}
                  aria-label="切换 CJK 标点强调插件"
                />
              </label>

              <label
                className="btn btn-xs btn-ghost gap-1 cursor-pointer border border-base-300/80"
                title="启用或关闭树状图代码块插件（将 ```tree 渲染为表格形态树状视图）"
              >
                <FolderTree className="h-3.5 w-3.5 text-base-content/70" aria-hidden="true" />
                <span className="text-xs">树状图 (tree)</span>
                <input
                  type="checkbox"
                  className="toggle toggle-xs toggle-primary"
                  checked={enableTreeBlock}
                  onChange={(event) => setEnableTreeBlock(event.target.checked)}
                  aria-label="切换树状图代码块插件"
                />
              </label>
            </div>

            <label className="btn btn-xs btn-ghost gap-1.5 cursor-pointer border border-base-300/80">
              <Lock className="h-3.5 w-3.5 text-base-content/70" aria-hidden="true" />
              <span className="text-xs">只读</span>
              <input
                type="checkbox"
                className="toggle toggle-xs toggle-primary"
                checked={readOnly}
                onChange={(event) => setReadOnly(event.target.checked)}
                aria-label="切换只读模式"
              />
            </label>

            <button
              type="button"
              className="btn btn-xs btn-ghost btn-square border border-base-300/80"
              onClick={handleToggleTheme}
              aria-label={theme === "light" ? "切换到暗色主题" : "切换到亮色主题"}
              title={theme === "light" ? "切换到暗色主题" : "切换到亮色主题"}
            >
              {theme === "light" ? (
                <Moon className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Sun className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main workspace */}
      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-4 px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-base-content/65">
          <span>{activeDoc.subtitle}</span>
          <div className="flex flex-wrap items-center gap-2">
            <span className="badge badge-sm badge-ghost">
              {activePlugins.length === 0
                ? "当前内核：纯 CommonMark + GFM"
                : `已启用插件：${[
                    enableHighlight ? "七色荧光笔" : null,
                    enableCjkEmphasis ? "CJK 标点强调" : null,
                    enableTreeBlock ? "树状图 (tree)" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}`}
            </span>
            {layout === "dual" && (
              <span className="badge badge-sm badge-outline">
                双实例共享模式记忆 · 右侧 400px 窄容器自动折叠文字
              </span>
            )}
          </div>
        </div>

        {layout === "edit" && (
          <section className="flex-1">
            <ThatsWriteEditor
              value={markdown}
              onChange={setMarkdown}
              readOnly={readOnly}
              plugins={activePlugins}
              storageKey={SHARED_MODE_STORAGE_KEY}
              placeholder="在这里开始写作，支持纯编辑、实时预览与源代码三种模式..."
              ariaLabel="ThatsWrite 主编辑器"
              className="min-h-[560px]"
            />
          </section>
        )}

        {layout === "split" && (
          <div className="grid flex-1 grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between px-1 text-xs font-medium text-base-content/75">
                <span className="flex items-center gap-1.5">
                  <PenLine className="h-3.5 w-3.5" aria-hidden="true" />
                  编辑器（ThatsWriteEditor）
                </span>
                <span className="text-base-content/55">{MODE_LABELS[currentMode]}</span>
              </div>
              <ThatsWriteEditor
                value={markdown}
                onChange={setMarkdown}
                readOnly={readOnly}
                plugins={activePlugins}
                storageKey={SHARED_MODE_STORAGE_KEY}
                placeholder="在左侧编辑，右侧实时对比只读渲染结果..."
                ariaLabel="ThatsWrite 分屏左侧编辑器"
                className="min-h-[540px] flex-1"
              />
            </section>

            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between px-1 text-xs font-medium text-base-content/75">
                <span className="flex items-center gap-1.5">
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  只读渲染视图（ThatsWriteView）
                </span>
                <span className="text-base-content/55">共享插件与安全协议校验</span>
              </div>
              <ThatsWriteView
                value={markdown}
                plugins={activePlugins}
                ariaLabel="只读渲染视图"
                className="min-h-[540px] flex-1 overflow-auto"
              />
            </section>
          </div>
        )}

        {layout === "dual" && (
          <div className="flex flex-1 flex-col gap-4 lg:flex-row lg:items-stretch">
            <section className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="flex items-center justify-between px-1 text-xs font-medium text-base-content/75">
                <span>实例 A · 标准宽度容器</span>
                <span className="text-base-content/55">storageKey: {SHARED_MODE_STORAGE_KEY}</span>
              </div>
              <ThatsWriteEditor
                value={markdown}
                onChange={setMarkdown}
                readOnly={readOnly}
                plugins={activePlugins}
                storageKey={SHARED_MODE_STORAGE_KEY}
                ariaLabel="双实例联动主编辑器"
                className="min-h-[520px] flex-1"
              />
            </section>

            <section className="flex w-full shrink-0 flex-col gap-2 lg:w-[400px]">
              <div className="flex items-center justify-between px-1 text-xs font-medium text-base-content/75">
                <span>实例 B · 窄容器（400px）</span>
                <span className="text-base-content/55">模式自动折叠文字</span>
              </div>
              <ThatsWriteEditor
                value={secondaryMarkdown}
                onChange={setSecondaryMarkdown}
                readOnly={readOnly}
                plugins={activePlugins}
                storageKey={SHARED_MODE_STORAGE_KEY}
                ariaLabel="双实例联动窄容器编辑器"
                className="min-h-[520px] flex-1"
              />
            </section>
          </div>
        )}

        {/* Collapsible Raw Markdown (SSOT) inspector */}
        {showRawMarkdown && (
          <section className="rounded-xl border border-base-300 bg-base-100 shadow-xs overflow-hidden">
            <div className="flex items-center justify-between border-b border-base-300/80 bg-base-200/40 px-3 py-2">
              <div className="flex items-center gap-2 text-xs font-medium text-base-content/80">
                <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>原始 Markdown（SSOT 实时快照）</span>
              </div>
              <button
                type="button"
                className="btn btn-xs btn-ghost gap-1"
                onClick={() => void handleCopyMarkdown()}
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                    <span>已复制</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>复制源码</span>
                  </>
                )}
              </button>
            </div>
            <pre className="playground-ssot-pre max-h-72 overflow-auto p-4 text-xs leading-relaxed text-base-content/85 whitespace-pre-wrap break-words">
              {markdown}
            </pre>
          </section>
        )}
      </main>

      {/* Bottom compact status bar */}
      <footer className="border-t border-base-300 bg-base-100/90">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs text-base-content/70">
          <div className="flex flex-wrap items-center gap-3 tabular-nums">
            <span className="inline-flex items-center gap-1.5 font-medium text-base-content">
              <span className="h-2 w-2 rounded-full bg-primary" aria-hidden="true" />
              当前模式：{MODE_LABELS[currentMode]}
            </span>
            <span className="text-base-content/35" aria-hidden="true">
              |
            </span>
            <span>{stats.words} 字词</span>
            <span>{stats.chars} 字符</span>
            <span>{stats.lines} 行</span>
            {readOnly && <span className="badge badge-xs badge-warning">只读</span>}
          </div>

          <button
            type="button"
            className="btn btn-xs btn-ghost gap-1 text-base-content/80"
            onClick={() => setShowRawMarkdown((prev) => !prev)}
            aria-expanded={showRawMarkdown}
          >
            <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>查看原始 Markdown（SSOT）</span>
            {showRawMarkdown ? (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </footer>
    </div>
  );
}
