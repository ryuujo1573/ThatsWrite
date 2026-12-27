import { copyCodeText, t, type EditorMode, type ThatsWritePlugin } from "@thatswrite/core";
import {
  SuspendEditorPopovers,
  PrintButton,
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
import { Dialog, Modal, ModalOverlay, I18nProvider } from "react-aria-components";
import { LanguagePicker, useLanguage } from "./language.js";
import { revealTheme, useNativeFrame } from "./native-frame.js";
import { useMedia, useWritingViewport } from "./viewport.js";
import { FileControls, FileNotice, FirefoxInstallGuide } from "./FileControls.js";
import { usePwa, type Installation } from "./use-pwa.js";
import { useDocuments } from "./use-documents.js";
import { freshWorkspace, type Startup } from "./document-session.js";
import { useWorkbenchPlugins, PluginLibrary } from "./plugin-library.js";
import type { PluginStorage } from "./plugin-storage.js";

type ViewLayout = "edit" | "split" | "dual";
type ThemeMode = "light" | "dark";

const THEME_STORAGE_KEY = "thatswrite:playground:theme";
const SHARED_MODE_STORAGE_KEY = "thatswrite:playground:mode";

// An untrusted local document must not send tracking pixels or relative paths
// to a server when opened, including in the split preview.
const localImages: ThatsWritePlugin = {
  name: "local-images",
  allowImagePreview: (src) => /^data:image\//i.test(src.trim()),
};
const skipGrammars: ThatsWritePlugin = { name: "without-grammars", allowCodeHighlight: false };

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

export function App({
  installation,
  startup,
  pluginStorage,
}: {
  installation: Installation;
  startup?: Startup;
  pluginStorage?: PluginStorage;
}) {
  const [initial] = useState(() => startup ?? freshWorkspace());
  const locale = useLanguage();
  const pwa = usePwa(installation);
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);
  useNativeFrame(theme);
  const [layout, setLayout] = useState<ViewLayout>(initial.panes.layout);
  const [readOnly, setReadOnly] = useState(initial.panes.readOnly);
  const manager = useWorkbenchPlugins(pluginStorage);
  const { plugins } = manager;
  const [printing, setPrinting] = useState(false);
  const canPrint = plugins.some((plugin) => plugin.name === "print");
  const [panel, setPanel] = useState<boolean | null>(null);
  const shell = useWritingViewport();
  const sheets = useMedia("(max-width: 1119px), (max-height: 559px)");
  const compact = useMedia("(max-width: 740px), (max-height: 500px)");
  const wide = useMedia("(min-width: 1120px)");
  const [sheet, setSheet] = useState<"plugins" | "raw" | "options" | null>(null);
  const [secondary, setSecondary] = useState(initial.panes.secondary);
  const workspace = useRef<HTMLDivElement>(null);
  const panelButton = useRef<HTMLButtonElement>(null);
  const sheetTrigger = useRef<HTMLElement | null>(null);
  const [currentMode] = useModeStorage({ storageKey: SHARED_MODE_STORAGE_KEY });
  const [showRaw, setShowRaw] = useState(false);
  const [copied, setCopied] = useState<"ready" | "success" | "failed">("ready");
  const copyRequest = useRef(0);
  // Both editors stay mounted when the workspace narrows. All backup actions
  // must refer to the same draft as the selected pane, even after a resize.
  const notes = layout === "dual" && secondary;
  const files = useDocuments(initial, { layout, secondary, readOnly }, (activateNotes) => {
    if (activateNotes) setLayout("dual");
    setSecondary(activateNotes);
    setSheet(null);
  });
  const { primary: activeDoc } = files;
  const example = activeDoc.sample && activeDoc.sample.id !== "blank";
  const panelOpen = sheets
    ? sheet === "plugins"
    : (panel ?? (wide && layout === "edit" && Boolean(example)));
  const markdown = activeDoc.text;
  const activePlugins = useMemo(
    () =>
      plugins.some((plugin) => plugin.name === "code-languages")
        ? plugins
        : [...plugins, skipGrammars],
    [plugins],
  );
  const localPlugins = useMemo(() => [...activePlugins, localImages], [activePlugins]);
  const primaryPlugins = example ? activePlugins : localPlugins;
  const targetId = files.current.id;
  const targetText = files.current.text;
  const targetName = notes ? t("侧边速记") : t("主稿");
  const sourceTitle =
    layout === "dual" ? t("{target}源码", { target: targetName }) : t("原始 Markdown");
  const copyLabel = layout === "dual" ? (notes ? t("复制速记") : t("复制主稿")) : t("复制源码");
  const lineCount = useMemo(() => (targetText ? targetText.split("\n").length : 0), [targetText]);

  useEffect(() => {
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
    files.edit(activeDoc, value);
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

  useEffect(() => {
    if (!canPrint) return;
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "p"
      )
        return;
      event.preventDefault();
      if (printing || document.querySelector('[role="dialog"]')) return;
      setPrinting(true);
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [canPrint, printing]);

  const library = (
    <PluginLibrary
      library={manager}
      onConfigure={() => {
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
      aria-label={t("切换只读模式")}
      aria-pressed={readOnly}
      title={readOnly ? t("允许编辑") : t("设为只读")}
      onClick={() => setReadOnly((prev) => !prev)}
    >
      {readOnly ? <Lock size={16} aria-hidden="true" /> : <Unlock size={16} aria-hidden="true" />}
      <span className="pg-action-label">{readOnly ? t("允许编辑") : t("只读")}</span>
    </button>
  );
  const themeButton = (
    <button
      type="button"
      className={compact ? "pg-button" : "pg-button icon-only"}
      onPointerDown={(event) => {
        if (event.pointerType === "mouse" && event.button === 0) event.preventDefault();
      }}
      onClick={(event) =>
        revealTheme(event.currentTarget, () =>
          setTheme((previous) => (previous === "light" ? "dark" : "light")),
        )
      }
      aria-label={theme === "light" ? t("切换到暗色主题") : t("切换到亮色主题")}
    >
      {theme === "light" ? (
        <Moon size={16} aria-hidden="true" />
      ) : (
        <Sun size={16} aria-hidden="true" />
      )}
      {compact && (theme === "light" ? t("深色主题") : t("浅色主题"))}
    </button>
  );
  const copyButton = (
    <button
      type="button"
      className="pg-button"
      onClick={copyMarkdown}
      aria-label={layout === "dual" ? t("复制{target}源码", { target: targetName }) : undefined}
      title={copyLabel}
    >
      {copied === "success" ? (
        <Check size={14} aria-hidden="true" />
      ) : (
        <Copy size={14} aria-hidden="true" />
      )}
      <span className="pg-copy-label" aria-live="polite">
        {copied === "success" ? t("已复制") : copied === "failed" ? t("复制失败") : copyLabel}
      </span>
    </button>
  );
  const resetButton = !notes &&
    !readOnly &&
    activeDoc.sample &&
    activeDoc.sample.id !== "blank" &&
    files.dirty(activeDoc) && (
      <button
        type="button"
        className="pg-button"
        onClick={() => {
          setMarkdown(activeDoc.saved);
          setSheet(null);
        }}
      >
        <RotateCcw size={14} aria-hidden="true" />
        {layout === "dual" ? t("重置主稿示例") : t("重置示例")}
      </button>
    );
  const sourceButton = (
    <button
      type="button"
      className="pg-button"
      onClick={(event) => (sheets ? openSheet("raw", event.currentTarget) : setShowRaw(!showRaw))}
      aria-expanded={sheets ? sheet === "raw" : showRaw}
      aria-label={
        layout === "dual"
          ? t("查看{target}", { target: sourceTitle })
          : t("查看原始 Markdown（SSOT）")
      }
    >
      <Code2 size={16} aria-hidden="true" />{" "}
      <span className="pg-source-label">{t("原始 Markdown")}</span>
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
  const sheetName =
    sheet === "plugins" ? t("插件库") : sheet === "raw" ? sourceTitle : t("工作台选项");
  const activeLayout = layouts.find((entry) => entry.id === layout)!;
  const workbench = (
    <div
      className="playground"
      ref={shell}
      onDragOverCapture={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDropCapture={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        files.drop(event.dataTransfer);
      }}
    >
      <header className="pg-header">
        <a
          className="pg-brand"
          href="https://github.com/ryuujo1573/ThatsWrite"
          aria-label={t("ThatsWrite 的 GitHub 仓库")}
          title={t("在 GitHub 上查看源码")}
          target="_blank"
          rel="noopener noreferrer"
        >
          <span className="brand-icon">
            <Feather size={20} aria-hidden="true" />
          </span>
          <span>ThatsWrite</span>
        </a>
        <FileControls
          files={files}
          pwa={pwa}
          onPrint={canPrint ? () => setPrinting(true) : undefined}
        />

        {compact ? (
          <label className="pg-layout-picker">
            <activeLayout.icon size={16} aria-hidden="true" />
            <span>
              {layout === "edit" ? t("编辑") : layout === "split" ? t("对照") : t("双栏")}
            </span>
            <ChevronDown size={14} aria-hidden="true" />
            <select
              aria-label={t("视图模式")}
              value={layout}
              onChange={(event) => {
                const next = layouts.find((item) => item.id === event.target.value);
                if (next) chooseLayout(next.id);
              }}
            >
              {layouts.map(({ id, name }) => (
                <option key={id} value={id}>
                  {t(name)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <div className="pg-layout" role="group" aria-label={t("视图模式")}>
            {layouts.map(({ id, name, icon: Icon }) => (
              <button
                key={id}
                type="button"
                className="pg-button"
                aria-label={t(name)}
                title={t(name)}
                aria-pressed={layout === id}
                onClick={() => chooseLayout(id)}
              >
                <Icon size={16} aria-hidden="true" />
                <span>{t(name)}</span>
              </button>
            ))}
          </div>
        )}
        <div className="pg-actions">
          {!compact && <LanguagePicker />}
          {canPrint && (
            <PrintButton
              isOpen={printing}
              onOpenChange={setPrinting}
              markdown={targetText}
              title={files.current.title}
              plugins={notes ? localPlugins : primaryPlugins}
            />
          )}
          {!compact && lockButton}
          <button
            ref={panelButton}
            type="button"
            className="pg-button pg-plugins"
            aria-label={t("插件库，已启用 {n} 个插件", { n: plugins.length })}
            aria-expanded={panelOpen}
            aria-controls={panelOpen ? "plugin-library" : undefined}
            onClick={(event) =>
              sheets ? openSheet("plugins", event.currentTarget) : setPanel(!panelOpen)
            }
          >
            <Puzzle size={16} aria-hidden="true" />
            <span className="plugin-label">{t("插件")}</span>
            <span className="plugin-count">{plugins.length}</span>
          </button>
          {compact ? (
            <button
              type="button"
              className="pg-button icon-only"
              aria-label={t("工作台选项")}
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
      {pwa.firefoxGuide && <FirefoxInstallGuide dismissible />}
      {!files.dialog && <FileNotice files={files} />}
      <main className="pg-main" data-layout={layout} data-library={panelOpen}>
        {!sheets && panelOpen && library}
        <div className="pg-workspace" ref={workspace}>
          {layout !== "edit" && (
            <div className="pg-pane-picker" role="group" aria-label={t("当前窗格")}>
              <button
                type="button"
                className="pg-button"
                aria-pressed={!secondary}
                onClick={() => setSecondary(false)}
              >
                {layout === "split" ? t("编辑器") : t("主编辑器")}
              </button>
              <button
                type="button"
                className="pg-button"
                aria-pressed={secondary}
                onClick={() => setSecondary(true)}
              >
                {layout === "split" ? t("只读预览") : t("侧边速记")}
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
                  {activeDoc.sample?.id === "mermaid" &&
                  manager.problem === "download" &&
                  manager.missing.includes("mermaid-block") &&
                  !panelOpen ? (
                    <span role="alert">{t("插件安装失败，请检查网络或可用空间后重试。")}</span>
                  ) : !activeDoc.sample ? (
                    `${activeDoc.title} · ${files.dirty(activeDoc) ? t("未保存") : activeDoc.file?.handle ? t("本地文件") : t("本地草稿")}`
                  ) : layout === "edit" ? (
                    t(activeDoc.sample.subtitle)
                  ) : layout === "split" ? (
                    t("编辑器")
                  ) : (
                    t("主编辑器")
                  )}
                </span>
                {activeDoc.sample?.id === "mermaid" &&
                  manager.missing.includes("mermaid-block") && (
                    <button
                      type="button"
                      className="pg-button accent"
                      disabled={!!manager.busy || manager.unavailable}
                      onClick={() => void manager.install("mermaid-block")}
                    >
                      {t("安装 Mermaid")}
                    </button>
                  )}
                {!compact && resetButton}
              </div>
              <ThatsWriteEditor
                key={activeDoc.id}
                value={markdown}
                onChange={setMarkdown}
                readOnly={readOnly}
                plugins={primaryPlugins}
                storageKey={SHARED_MODE_STORAGE_KEY}
                showModeHint={!compact}
                placeholder={
                  activeDoc.sample?.id === "blank"
                    ? t("开始写作，按 ⌘/Ctrl + S 保存到本机。")
                    : t("开始写作…")
                }
                ariaLabel={t("ThatsWrite 主编辑器")}
              />
            </section>
            {layout === "split" && (
              <section
                className="pg-secondary"
                onFocusCapture={() => setSecondary(true)}
                onPointerDownCapture={() => setSecondary(true)}
              >
                <div className="pg-caption">{t("只读预览")}</div>
                <div
                  className="pg-read-scroll"
                  role="region"
                  aria-label={t("滚动预览")}
                  tabIndex={0}
                >
                  <ThatsWriteView
                    value={markdown}
                    plugins={primaryPlugins}
                    ariaLabel={t("只读渲染视图")}
                  />
                </div>
              </section>
            )}
            {layout === "dual" && (
              <section
                className="pg-secondary"
                onFocusCapture={() => setSecondary(true)}
                onPointerDownCapture={() => setSecondary(true)}
              >
                <div className="pg-caption">
                  <span>
                    {files.secondary.title} ·{" "}
                    {files.dirty(files.secondary) ? t("未保存") : t("编辑模式联动")}
                  </span>
                </div>
                <ThatsWriteEditor
                  value={files.secondary.text}
                  onChange={(text) => files.edit(files.secondary, text)}
                  readOnly={readOnly}
                  plugins={localPlugins}
                  storageKey={SHARED_MODE_STORAGE_KEY}
                  showModeHint={!compact}
                  ariaLabel={t("双实例联动窄容器编辑器")}
                />
              </section>
            )}
          </div>
        </div>
      </main>

      {!sheets && showRaw && raw}
      <footer className="pg-status">
        <div className="pg-facts">
          <span className="pg-mode">{readOnly ? t("只读") : t(MODE_LABELS[currentMode])}</span>
          <span className="pg-kernel">
            {layout === "dual"
              ? targetName
              : plugins.length
                ? t("{n} 个插件", { n: plugins.length })
                : t("纯 CommonMark + GFM")}
          </span>
          <span className="pg-line-count">{t("{n} 行", { n: lineCount })}</span>
          {files.dirty(files.current) && (
            <span
              className="pg-backup"
              data-state={files.backup}
              title={t("草稿仅在本浏览器中备份，保存到文件请按 ⌘/Ctrl + S")}
            >
              {files.backup === "ready"
                ? t("草稿已备份")
                : files.backup === "pending"
                  ? t("备份中…")
                  : t("备份失败")}
            </span>
          )}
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
                      aria-label={t("关闭")}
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
                        {layout === "dual"
                          ? t("当前为{target}。两份草稿需分别保存。", { target: targetName })
                          : ""}
                        {files.backup === "failed"
                          ? t("本机备份不可用，刷新或关闭前请复制源码或通过「文件」保存。")
                          : t("草稿自动备份到此浏览器。写回磁盘请通过「文件」保存。")}
                      </p>
                      {lockButton}
                      {themeButton}
                      <LanguagePicker expanded />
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
    <I18nProvider locale={locale}>
      <SuspendEditorPopovers
        value={printing || Boolean(files.dialog) || (sheets && sheet !== null)}
      >
        {workbench}
      </SuspendEditorPopovers>
    </I18nProvider>
  );
}
