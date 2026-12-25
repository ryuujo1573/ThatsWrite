import { copyCodeText, type EditorMode } from "@thatswrite/core";
import { ThatsWriteEditor, ThatsWriteView, useModeStorage } from "@thatswrite/react";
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
  PenLine,
  Puzzle,
  RotateCcw,
  Sun,
  Unlock,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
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

function useWideViewport() {
  const [wide, setWide] = useState(
    () => window.matchMedia?.("(min-width: 1120px)").matches ?? false,
  );
  useEffect(() => {
    const media = window.matchMedia?.("(min-width: 1120px)");
    if (!media) return;
    const update = () => setWide(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return wide;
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
  const wide = useWideViewport();
  const panelOpen = panel ?? (wide && layout === "edit");
  const panelButton = useRef<HTMLButtonElement>(null);
  const [currentMode] = useModeStorage({ storageKey: SHARED_MODE_STORAGE_KEY });
  const [showRaw, setShowRaw] = useState(false);
  const [copied, setCopied] = useState<"ready" | "success" | "failed">("ready");
  const copyRequest = useRef(0);
  const lineCount = useMemo(() => (markdown ? markdown.split("\n").length : 0), [markdown]);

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

  useEffect(() => {
    setCopied("ready");
    return () => {
      copyRequest.current++;
    };
  }, [activeDoc.id, markdown]);

  async function copyMarkdown() {
    const request = ++copyRequest.current;
    setCopied("ready");
    const ok = await copyCodeText(markdown);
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

  return (
    <div className="playground">
      <header className="pg-header">
        <div className="pg-brand">
          <span className="brand-icon">
            <Feather size={20} aria-hidden="true" />
          </span>
          <span>ThatsWrite</span>
        </div>
        <div className="pg-samples">
          <FileText size={16} aria-hidden="true" />
          <select
            aria-label="选择示例文档"
            id="sample-doc-select"
            value={activeDoc.id}
            onChange={(event) => {
              const next = SAMPLE_DOCS.find((doc) => doc.id === event.target.value);
              if (next) setActiveDoc(next);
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
        <div className="pg-layout" role="group" aria-label="视图模式">
          {layouts.map(({ id, name, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className="pg-button"
              aria-label={name}
              title={name}
              aria-pressed={layout === id}
              onClick={() => setLayout(id)}
            >
              <Icon size={16} aria-hidden="true" />
              <span>{name}</span>
            </button>
          ))}
        </div>
        <div className="pg-actions">
          <button
            type="button"
            className="pg-button"
            aria-label="切换只读模式"
            aria-pressed={readOnly}
            title={readOnly ? "允许编辑" : "设为只读"}
            onClick={() => setReadOnly((prev) => !prev)}
          >
            {readOnly ? (
              <Lock size={16} aria-hidden="true" />
            ) : (
              <Unlock size={16} aria-hidden="true" />
            )}
            <span className="pg-action-label">只读</span>
          </button>
          <button
            ref={panelButton}
            type="button"
            className="pg-button pg-plugins"
            aria-expanded={panelOpen}
            aria-controls={panelOpen ? "plugin-library" : undefined}
            onClick={() => setPanel(!panelOpen)}
          >
            <Puzzle size={16} aria-hidden="true" />
            插件<span className="plugin-count">{plugins.length}</span>
          </button>
          <button
            type="button"
            className="pg-button icon-only"
            onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            aria-label={theme === "light" ? "切换到暗色主题" : "切换到亮色主题"}
          >
            {theme === "light" ? (
              <Moon size={16} aria-hidden="true" />
            ) : (
              <Sun size={16} aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      <main className="pg-main" data-layout={layout} data-library={panelOpen}>
        {panelOpen && (
          <PluginLibrary
            enabled={plugins}
            onChange={setPlugins}
            onClose={() => {
              setPanel(false);
              panelButton.current?.focus();
            }}
          />
        )}
        <div className="pg-workspace">
          <section className="pg-primary">
            <div className="pg-caption">
              <span>
                {layout === "edit"
                  ? activeDoc.subtitle
                  : layout === "split"
                    ? "编辑器"
                    : "主编辑器"}
              </span>
              {!readOnly && activeDoc.id !== "blank" && markdown !== activeDoc.content && (
                <button
                  type="button"
                  className="pg-button"
                  onClick={() => setMarkdown(activeDoc.content)}
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  重置示例
                </button>
              )}
            </div>
            <ThatsWriteEditor
              key={activeDoc.id}
              value={markdown}
              onChange={setMarkdown}
              readOnly={readOnly}
              plugins={plugins}
              storageKey={SHARED_MODE_STORAGE_KEY}
              placeholder="开始写作…"
              ariaLabel="ThatsWrite 主编辑器"
            />
          </section>
          {layout === "split" && (
            <section className="pg-secondary">
              <div className="pg-caption">只读预览</div>
              <ThatsWriteView value={markdown} plugins={plugins} ariaLabel="只读渲染视图" />
            </section>
          )}
          {layout === "dual" && (
            <section className="pg-secondary">
              <div className="pg-caption">侧边速记 · 编辑模式联动</div>
              <ThatsWriteEditor
                value={secondaryMarkdown}
                onChange={setSecondaryMarkdown}
                readOnly={readOnly}
                plugins={plugins}
                storageKey={SHARED_MODE_STORAGE_KEY}
                ariaLabel="双实例联动窄容器编辑器"
              />
            </section>
          )}
        </div>
      </main>

      {showRaw && (
        <section className="pg-raw" aria-label="原始 Markdown">
          <pre className="playground-ssot-pre">{markdown}</pre>
        </section>
      )}
      <footer className="pg-status">
        <div className="pg-facts">
          <span className="pg-mode">{readOnly ? "只读" : MODE_LABELS[currentMode]}</span>
          <span className="pg-kernel">
            {plugins.length ? `${plugins.length} 个插件` : "纯 CommonMark + GFM"}
          </span>
          <span>{lineCount} 行</span>
        </div>
        <button
          type="button"
          className="pg-button"
          onClick={copyMarkdown}
        >
          {copied === "success" ? (
            <Check size={14} aria-hidden="true" />
          ) : (
            <Copy size={14} aria-hidden="true" />
          )}
          <span aria-live="polite">
            {copied === "success" ? "已复制" : copied === "failed" ? "复制失败" : "复制源码"}
          </span>
        </button>
        <button
          type="button"
          className="pg-button"
          onClick={() => setShowRaw(!showRaw)}
          aria-expanded={showRaw}
          aria-label="查看原始 Markdown（SSOT）"
        >
          <Code2 size={16} aria-hidden="true" />
          原始 Markdown
          {showRaw ? (
            <ChevronDown size={14} aria-hidden="true" />
          ) : (
            <ChevronUp size={14} aria-hidden="true" />
          )}
        </button>
      </footer>
    </div>
  );
}
