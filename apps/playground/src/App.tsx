import { copyCodeText, type EditorMode } from "@thatswrite/core";
import {
  SuspendEditorPopovers,
  ThatsWriteEditor,
  ThatsWriteView,
  useModeStorage,
} from "@thatswrite/react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  Columns2,
  Copy,
  Feather,
  FileText,
  Layers,
  Lock,
  Moon,
  MoreHorizontal,
  X,
  PenLine,
  Puzzle,
  RotateCcw,
  Sun,
  Unlock,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Dialog, Modal, ModalOverlay } from "react-aria-components";
import { useMedia, useWritingViewport } from "./viewport.js";
import { DUAL_SECONDARY_DOC, SAMPLE_DOCS } from "./sample-docs.js";
import { initialPlugins, PluginLibrary } from "./plugin-library.js";

type ViewLayout = "edit" | "split" | "dual";
type ThemeMode = "light" | "dark";

const THEME_STORAGE_KEY = "thatswrite:playground:theme";
const SHARED_MODE_STORAGE_KEY = "thatswrite:playground:mode";

const MODE_LABELS: Record<EditorMode, string> = {
  pure: "纯编辑",
  live: "实时预览",
  source: "源代码",
};

const layouts = [
  { id: "edit", name: "编辑", icon: PenLine },
  { id: "split", name: "分屏对比", icon: Columns2 },
  { id: "dual", name: "双实例联动", icon: Layers },
] as const;

function readInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Restricted browsing contexts may disable persistent storage.
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function App() {
  const [activeDoc, setActiveDoc] = useState(
    () =>
      SAMPLE_DOCS.find(
        (doc) => doc.id === new URLSearchParams(window.location.search).get("doc"),
      ) ?? SAMPLE_DOCS[0]!,
  );
  // Changing the example starts a separate undo history and keeps edits in this tab only.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const markdown = drafts[activeDoc.id] ?? activeDoc.content;
  const [secondaryMarkdown, setSecondaryMarkdown] = useState(DUAL_SECONDARY_DOC);
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  const [layout, setLayout] = useState<ViewLayout>("edit");
  const [readOnly, setReadOnly] = useState(false);
  const [plugins, setPlugins] = useState(initialPlugins);
  const [panel, setPanel] = useState<boolean | null>(null);
  const shell = useWritingViewport();
  const sheets = useMedia("(max-width: 1119px), (max-height: 559px)");
  const compact = useMedia("(max-width: 740px), (max-height: 500px)");
  const wide = useMedia("(min-width: 1120px)");
  const [sheet, setSheet] = useState<"plugins" | "raw" | "options" | null>(null);
  const [secondary, setSecondary] = useState(false);
  const workspace = useRef<HTMLDivElement>(null);
  const panelOpen = sheets ? sheet === "plugins" : (panel ?? (wide && layout === "edit"));
  const panelButton = useRef<HTMLButtonElement>(null);
  const sheetTrigger = useRef<HTMLElement | null>(null);
  const [currentMode] = useModeStorage({ storageKey: SHARED_MODE_STORAGE_KEY });
  const [showRaw, setShowRaw] = useState(false);
  const [copied, setCopied] = useState<"ready" | "success" | "failed">("ready");
  const copyRequest = useRef(0);
  // Both editors stay mounted when the workspace narrows. All backup actions
  // must refer to the same draft as the selected pane, even after a resize.
  const notes = layout === "dual" && secondary;
  const targetId = notes ? "side-notes" : activeDoc.id;
  const targetText = notes ? secondaryMarkdown : markdown;
  const targetName = notes ? "侧边速记" : "主稿";
  const sourceTitle = layout === "dual" ? `${targetName}源码` : "原始 Markdown";
  const copyLabel = layout === "dual" ? (notes ? "复制速记" : "复制主稿") : "复制源码";
  const lineCount = useMemo(() => (targetText ? targetText.split("\n").length : 0), [targetText]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.classList.toggle("dark", theme === "dark");
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // The theme still works without storage.
    }
  }, [theme]);

  useLayoutEffect(() => {
    setCopied("ready");
    return () => {
      copyRequest.current++;
    };
  }, [targetId, targetText]);

  async function copyMarkdown() {
    const request = ++copyRequest.current;
    setCopied("ready");
    const ok = await copyCodeText(targetText);
    if (request === copyRequest.current) setCopied(ok ? "success" : "failed");
  }

  useEffect(() => {
    if (copied === "ready") return;
    const timer = window.setTimeout(() => setCopied("ready"), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  function setMarkdown(value: string) {
    setDrafts((prev) => ({ ...prev, [activeDoc.id]: value }));
  }

  useEffect(() => {
    setSheet(null);
    if (sheets) setShowRaw(false);
  }, [sheets, compact]);

  function chooseLayout(next: ViewLayout) {
    setLayout(next);
    // Match the workspace container query. A short landscape viewport can
    // still fit two editors, even when its header uses the compact picker.
    const width = workspace.current?.clientWidth;
    setSecondary(next !== "edit" && (width ? width <= 735 : compact));
  }

  function openSheet(name: NonNullable<typeof sheet>, trigger: HTMLElement) {
    // Opening source from inside Options should still return to the outer button.
    if (!sheet) sheetTrigger.current = trigger;
    setSheet(name);
  }

  function closeLibrary() {
    if (sheets) setSheet(null);
    else {
      setPanel(false);
      panelButton.current?.focus();
    }
  }

  const library = (
    <PluginLibrary
      enabled={plugins}
      onChange={(next) => {
        setPlugins(next);
        // Once the user is configuring the dock, keep it in view across layouts.
        if (!sheets) setPanel(true);
      }}
      onClose={closeLibrary}
    />
  );
  const lockButton = (
    <button
      type="button"
      className="pg-button"
      aria-label="切换只读模式"
      aria-pressed={readOnly}
      title={readOnly ? "允许编辑" : "设为只读"}
      onClick={() => setReadOnly((prev) => !prev)}
    >
      {readOnly ? <Lock size={16} aria-hidden="true" /> : <Unlock size={16} aria-hidden="true" />}
      <span className="pg-action-label">{readOnly ? "允许编辑" : "只读"}</span>
    </button>
  );
  const themeButton = (
    <button
      type="button"
      className={compact ? "pg-button" : "pg-button icon-only"}
      onClick={() => setTheme(theme === "light" ? "dark" : "light")}
      aria-label={theme === "light" ? "切换到暗色主题" : "切换到亮色主题"}
    >
      {theme === "light" ? (
        <Moon size={16} aria-hidden="true" />
      ) : (
        <Sun size={16} aria-hidden="true" />
      )}
      {compact && (theme === "light" ? "深色主题" : "浅色主题")}
    </button>
  );
  const copyButton = (
    <button
      type="button"
      className="pg-button"
      onClick={copyMarkdown}
      aria-label={layout === "dual" ? `复制${targetName}源码` : undefined}
    >
      {copied === "success" ? (
        <Check size={14} aria-hidden="true" />
      ) : (
        <Copy size={14} aria-hidden="true" />
      )}
      <span aria-live="polite">
        {copied === "success" ? "已复制" : copied === "failed" ? "复制失败" : copyLabel}
      </span>
    </button>
  );
  const resetButton = !notes &&
    !readOnly &&
    activeDoc.id !== "blank" &&
    markdown !== activeDoc.content && (
      <button
        type="button"
        className="pg-button"
        onClick={() => {
          setMarkdown(activeDoc.content);
          setSheet(null);
        }}
      >
        <RotateCcw size={14} aria-hidden="true" />
        {layout === "dual" ? "重置主稿示例" : "重置示例"}
      </button>
    );
  const sourceButton = (
    <button
      type="button"
      className="pg-button"
      onClick={(event) => (sheets ? openSheet("raw", event.currentTarget) : setShowRaw(!showRaw))}
      aria-expanded={sheets ? sheet === "raw" : showRaw}
      aria-label={layout === "dual" ? `查看${sourceTitle}` : "查看原始 Markdown（SSOT）"}
    >
      <Code2 size={16} aria-hidden="true" /> 原始 Markdown
      {!sheets &&
        (showRaw ? (
          <ChevronDown size={14} aria-hidden="true" />
        ) : (
          <ChevronUp size={14} aria-hidden="true" />
        ))}
    </button>
  );
  const raw = (
    <section className="pg-raw" tabIndex={0} aria-label={sourceTitle}>
      <pre key={targetId} className="playground-ssot-pre">
        {targetText}
      </pre>
    </section>
  );
  const sheetName = sheet === "plugins" ? "插件库" : sheet === "raw" ? sourceTitle : "工作台选项";
  const activeLayout = layouts.find((entry) => entry.id === layout)!;
  const workbench = (
    <div className="playground" ref={shell}>
      <header className="pg-header">
        <a
          className="pg-brand"
          href="https://github.com/ryuujo1573/ThatsWrite"
          aria-label="ThatsWrite 的 GitHub 仓库"
          title="在 GitHub 上查看源码"
          target="_blank"
          rel="noopener noreferrer"
        >
          <span className="brand-icon">
            <Feather size={20} aria-hidden="true" />
          </span>
          <span>ThatsWrite</span>
        </a>
        <div className="pg-samples">
          <FileText size={16} aria-hidden="true" />
          <select
            aria-label="选择示例文档"
            id="sample-doc-select"
            value={activeDoc.id}
            onChange={(event) => {
              const next = SAMPLE_DOCS.find((doc) => doc.id === event.target.value);
              if (next) {
                setActiveDoc(next);
                setSecondary(false);
              }
            }}
          >
            {SAMPLE_DOCS.map((doc) => (
              <option value={doc.id} key={doc.id}>
                {doc.title}
              </option>
            ))}
          </select>
          <ChevronDown size={14} aria-hidden="true" />
        </div>

        {compact ? (
          <label className="pg-layout-picker">
            <activeLayout.icon size={16} aria-hidden="true" />
            <span>{layout === "edit" ? "编辑" : layout === "split" ? "对照" : "双栏"}</span>
            <ChevronDown size={14} aria-hidden="true" />
            <select
              aria-label="视图模式"
              value={layout}
              onChange={(event) => {
                const next = layouts.find((item) => item.id === event.target.value);
                if (next) chooseLayout(next.id);
              }}
            >
              {layouts.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <div className="pg-layout" role="group" aria-label="视图模式">
            {layouts.map(({ id, name, icon: Icon }) => (
              <button
                key={id}
                type="button"
                className="pg-button"
                aria-label={name}
                title={name}
                aria-pressed={layout === id}
                onClick={() => chooseLayout(id)}
              >
                <Icon size={16} aria-hidden="true" />
                <span>{name}</span>
              </button>
            ))}
          </div>
        )}
        <div className="pg-actions">
          {!compact && lockButton}
          <button
            ref={panelButton}
            type="button"
            className="pg-button pg-plugins"
            aria-label={`插件库，已启用 ${plugins.length} 个插件`}
            aria-expanded={panelOpen}
            aria-controls={panelOpen ? "plugin-library" : undefined}
            onClick={(event) =>
              sheets ? openSheet("plugins", event.currentTarget) : setPanel(!panelOpen)
            }
          >
            <Puzzle size={16} aria-hidden="true" />
            <span className="plugin-label">插件</span>
            <span className="plugin-count">{plugins.length}</span>
          </button>
          {compact ? (
            <button
              type="button"
              className="pg-button icon-only"
              aria-label="工作台选项"
              aria-expanded={sheet === "options"}
              onClick={(event) => openSheet("options", event.currentTarget)}
            >
              {readOnly ? (
                <Lock size={18} aria-hidden="true" />
              ) : (
                <MoreHorizontal size={20} aria-hidden="true" />
              )}
            </button>
          ) : (
            themeButton
          )}
        </div>
      </header>
      <main className="pg-main" data-layout={layout} data-library={panelOpen}>
        {!sheets && panelOpen && library}
        <div className="pg-workspace" ref={workspace}>
          {layout !== "edit" && (
            <div className="pg-pane-picker" role="group" aria-label="当前窗格">
              <button
                type="button"
                className="pg-button"
                aria-pressed={!secondary}
                onClick={() => setSecondary(false)}
              >
                {layout === "split" ? "编辑器" : "主编辑器"}
              </button>
              <button
                type="button"
                className="pg-button"
                aria-pressed={secondary}
                onClick={() => setSecondary(true)}
              >
                {layout === "split" ? "只读预览" : "侧边速记"}
              </button>
            </div>
          )}
          <div className="pg-panes" data-secondary={secondary}>
            <section
              className="pg-primary"
              onFocusCapture={() => setSecondary(false)}
              onPointerDownCapture={() => setSecondary(false)}
            >
              <div className="pg-caption">
                <span>
                  {layout === "edit"
                    ? activeDoc.subtitle
                    : layout === "split"
                      ? "编辑器"
                      : "主编辑器"}
                </span>
                {!compact && resetButton}
              </div>
              <ThatsWriteEditor
                key={activeDoc.id}
                value={markdown}
                onChange={setMarkdown}
                readOnly={readOnly}
                plugins={plugins}
                storageKey={SHARED_MODE_STORAGE_KEY}
                showModeHint={!compact}
                placeholder={
                  activeDoc.id === "blank" ? "临时草稿，刷新或关闭前请复制源码保存。" : "开始写作…"
                }
                ariaLabel="ThatsWrite 主编辑器"
              />
            </section>
            {layout === "split" && (
              <section
                className="pg-secondary"
                onFocusCapture={() => setSecondary(true)}
                onPointerDownCapture={() => setSecondary(true)}
              >
                <div className="pg-caption">只读预览</div>
                <div className="pg-read-scroll" role="region" aria-label="滚动预览" tabIndex={0}>
                  <ThatsWriteView value={markdown} plugins={plugins} ariaLabel="只读渲染视图" />
                </div>
              </section>
            )}
            {layout === "dual" && (
              <section
                className="pg-secondary"
                onFocusCapture={() => setSecondary(true)}
                onPointerDownCapture={() => setSecondary(true)}
              >
                <div className="pg-caption">侧边速记 · 编辑模式联动</div>
                <ThatsWriteEditor
                  value={secondaryMarkdown}
                  onChange={setSecondaryMarkdown}
                  readOnly={readOnly}
                  plugins={plugins}
                  storageKey={SHARED_MODE_STORAGE_KEY}
                  showModeHint={!compact}
                  ariaLabel="双实例联动窄容器编辑器"
                />
              </section>
            )}
          </div>
        </div>
      </main>

      {!sheets && showRaw && raw}
      <footer className="pg-status">
        <div className="pg-facts">
          <span className="pg-mode">{readOnly ? "只读" : MODE_LABELS[currentMode]}</span>
          <span className="pg-kernel">
            {layout === "dual"
              ? targetName
              : plugins.length
                ? `${plugins.length} 个插件`
                : "纯 CommonMark + GFM"}
          </span>
          <span>{lineCount} 行</span>
        </div>
        {copyButton}
        {sourceButton}
      </footer>
      {sheets && sheet && (
        <ModalOverlay
          className="pg-overlay"
          restoreFocus={sheetTrigger}
          isOpen
          isDismissable
          onOpenChange={(open) => {
            if (!open) setSheet(null);
          }}
        >
          <Modal className="pg-sheet">
            <Dialog className="pg-sheet-content" aria-label={sheetName}>
              {sheet === "plugins" ? (
                library
              ) : (
                <>
                  <div className="library-heading">
                    <h2>{sheetName}</h2>
                    {sheet === "raw" && copyButton}
                    <button
                      className="pg-button icon-only"
                      type="button"
                      aria-label="关闭"
                      onClick={() => setSheet(null)}
                    >
                      <X size={18} aria-hidden="true" />
                    </button>
                  </div>
                  {sheet === "raw" ? (
                    raw
                  ) : (
                    <div className="pg-options">
                      <p>
                        {layout === "dual" ? `当前为${targetName}。两份草稿需分别复制。` : ""}
                        草稿只留在当前页面，刷新或关闭前请复制源码。
                      </p>
                      {lockButton}
                      {themeButton}
                      {copyButton}
                      {sourceButton}
                      {resetButton}
                    </div>
                  )}
                </>
              )}
            </Dialog>
          </Modal>
        </ModalOverlay>
      )}
    </div>
  );
  return (
    <SuspendEditorPopovers value={sheets && sheet !== null}>{workbench}</SuspendEditorPopovers>
  );
}
