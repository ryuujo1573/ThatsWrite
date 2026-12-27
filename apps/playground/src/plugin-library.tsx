import {
  getLocale,
  t,
  calloutPlugin,
  cjkEmphasisPlugin,
  codeBlockPlugin,
  focusPlugin,
  highlightPlugin,
  mathBlockPlugin,
  markdownLintPlugin,
  mermaidBlockPlugin,
  outlinePlugin,
  tableEditingPlugin,
  taskListPlugin,
  treeBlockPlugin,
  writingStatsPlugin,
} from "@thatswrite/core";
import {
  Download,
  Trash2,
  Check,
  Printer,
  MousePointerClick,
  CodeXml,
  RotateCcw,
  LoaderCircle,
  BookOpenText,
  Braces,
  ChartNoAxesColumn,
  CheckCheck,
  ListChecks,
  Focus,
  FolderTree,
  Highlighter,
  Languages,
  ListTree,
  MessageSquareWarning,
  Network,
  Sigma,
  Table2,
  X,
  type LucideIcon,
} from "lucide-react";
import type { ThatsWritePlugin } from "@thatswrite/core";

import { contextMenuPlugin, printPlugin } from "@thatswrite/react";
import { DOWNLOAD_THRESHOLD, type PluginStorage } from "./plugin-storage.js";
import { usePluginLibrary, type PluginEntry } from "./use-plugin-library.js";
interface Entry extends PluginEntry {
  plugin: ThatsWritePlugin;
  name: string;
  detail: string;
  icon: LucideIcon;
}

// Stable instances keep unchanged CodeMirror extensions alive across toggles.
const groups: { title: string; entries: Entry[] }[] = [
  {
    title: "写作",
    entries: [
      {
        plugin: contextMenuPlugin(),
        icon: MousePointerClick,
        name: "右键菜单",
        detail: "选中文字，右键设置行内格式",
      },
      {
        plugin: printPlugin(),
        icon: Printer,
        name: "打印与 PDF",
        detail: "设置纸张、方向和页边距",
      },
      {
        plugin: outlinePlugin(),
        icon: ListTree,
        name: "文档大纲",
        detail: "搜索标题，插入章节链接",
      },
      {
        plugin: focusPlugin(),
        optIn: true,
        icon: Focus,
        name: "段落专注",
        detail: "标出光标所在的段落",
      },
      {
        plugin: writingStatsPlugin(),
        icon: ChartNoAxesColumn,
        name: "正文统计",
        detail: "分别统计全文与选区",
      },
      {
        plugin: taskListPlugin(),
        icon: CheckCheck,
        name: "任务清单",
        detail: "批量完成或重开所选任务",
      },
    ],
  },
  {
    title: "排版",
    entries: [
      {
        plugin: calloutPlugin(),
        icon: MessageSquareWarning,
        name: "提示块",
        detail: "将引用突出为五种提示",
      },
      {
        plugin: highlightPlugin(),
        icon: Highlighter,
        name: "七色荧光笔",
        detail: "用七种颜色标注重点",
      },
      {
        plugin: cjkEmphasisPlugin(),
        icon: Languages,
        name: "CJK 标点强调",
        detail: "识别紧贴中文标点的强调",
      },
    ],
  },
  {
    title: "技术文档",
    entries: [
      {
        plugin: codeBlockPlugin(),
        icon: Braces,
        name: "代码块工具",
        detail: "改语言、复制、标出重点行",
      },
      {
        plugin: tableEditingPlugin(),
        icon: Table2,
        name: "表格编辑",
        detail: "点格编辑，用 Tab 换格",
      },
      {
        plugin: markdownLintPlugin(),
        download: true,
        optIn: true,
        icon: ListChecks,
        name: "Markdown 检查与格式化",
        detail: "用 markdownlint 定位问题并修复格式",
      },
      {
        plugin: { name: "code-languages" },
        download: true,
        icon: CodeXml,
        name: "代码语法高亮",
        detail: "为代码围栏加载编程语言支持",
      },
      {
        plugin: mathBlockPlugin(),
        download: true,
        icon: Sigma,
        name: "数学公式",
        detail: "预览 math 围栏内的公式",
      },
      {
        plugin: mermaidBlockPlugin(),
        download: true,
        icon: Network,
        name: "Mermaid 图表",
        detail: "流程图、时序图和状态图",
      },
      {
        plugin: treeBlockPlugin(),
        icon: FolderTree,
        name: "树状图",
        detail: "把 tree 围栏渲染为目录树",
      },
    ],
  },
];

const entries = groups.flatMap((group) => group.entries);
const development: PluginStorage = { packages: [], installed: [], development: true };

export function useWorkbenchPlugins(storage: PluginStorage = development) {
  return usePluginLibrary(entries, storage);
}

type Library = ReturnType<typeof useWorkbenchPlugins>;

export function formatPluginSize(bytes: number) {
  const mb = bytes >= 1024 * 1024;
  const formatted = new Intl.NumberFormat(getLocale(), {
    maximumFractionDigits: mb ? 2 : 0,
  }).format(bytes / (mb ? 1024 * 1024 : 1024));
  return formatted + (mb ? " MB" : " KB");
}

export function PluginLibrary({
  library,
  onClose,
  onConfigure,
}: {
  library: Library;
  onClose: () => void;
  onConfigure: () => void;
}) {
  const { plugins, packages, installed, busy, problem, missing, unavailable } = library;
  const allReady = missing.length === 0;
  const missingBytes = missing.reduce((sum, name) => sum + (packages.get(name)?.bytes ?? 0), 0);
  const blocked = unavailable || !!busy;
  return (
    <aside className="plugin-library" id="plugin-library" aria-label={t("插件库")}>
      <div className="library-heading">
        <h2>{t("插件库")}</h2>
        <span dir="ltr">
          {plugins.length} / {entries.length}
        </span>
        <button
          type="button"
          className="pg-button icon-only"
          aria-label={t("收起插件库")}
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="library-install">
        <button
          type="button"
          className="pg-button"
          disabled={blocked || allReady}
          title={t("下载所有可选插件，保留当前开关设置")}
          onClick={() => {
            onConfigure();
            void library.installAll();
          }}
        >
          {allReady ? (
            <Check size={16} aria-hidden="true" />
          ) : (
            <Download size={16} aria-hidden="true" />
          )}
          {allReady ? t("已全部安装") : t("全部安装")}
        </button>
        {missingBytes > 0 && <bdi>{formatPluginSize(missingBytes)}</bdi>}
      </div>
      {(problem || unavailable) && (
        <p className="library-error" role="alert">
          {unavailable || problem === "storage"
            ? t("无法读取插件存储。请检查站点权限后重试。")
            : problem === "settings"
              ? t("无法保存插件设置，本次使用仍然有效。")
              : problem === "remove"
                ? t("移除失败，请重试。")
                : navigator.onLine === false
                  ? t("离线时无法安装新插件。请联网后重试。")
                  : t("部分插件未能安装，请检查网络或可用空间后重试。")}
          {(unavailable || problem === "storage") && (
            <button
              className="pg-button"
              type="button"
              disabled={!!busy}
              onClick={() => void library.retryStorage()}
            >
              <RotateCcw size={14} aria-hidden="true" />
              {t("重新加载插件信息")}
            </button>
          )}
        </p>
      )}
      <div className="library-options">
        {groups.map(({ title, entries: group }) => (
          <fieldset key={title}>
            <legend>{t(title)}</legend>
            {group.map(({ name, detail, icon: Icon, plugin }) => {
              const id = plugin.name;
              const download = library.downloads.has(id);
              const bytes = packages.get(id)?.bytes;
              const available = !download || installed.includes(id);
              const displayName = t(name);
              const label = t("切换{name}插件", { name: displayName });
              return (
                <div key={id} className="library-item" data-plugin={id} title={t(detail)}>
                  <Icon size={16} aria-hidden="true" />
                  <label htmlFor={"plugin-" + id}>
                    {displayName}
                    <small>{t(detail)}</small>
                    {bytes && bytes > DOWNLOAD_THRESHOLD ? (
                      <bdi>{formatPluginSize(bytes)}</bdi>
                    ) : null}
                  </label>
                  <div className="library-controls">
                    {busy === id ? (
                      <span
                        role="status"
                        aria-label={
                          available
                            ? t("正在移除{name}…", { name: displayName })
                            : t("正在安装{name}…", { name: displayName })
                        }
                      >
                        <LoaderCircle size={16} aria-hidden="true" />
                      </span>
                    ) : available ? (
                      <>
                        {download && (
                          <button
                            type="button"
                            className="pg-button icon-only library-remove"
                            disabled={blocked}
                            title={t("移除下载的文件并停用插件")}
                            aria-label={t("移除{name}", { name: displayName })}
                            onClick={() => {
                              onConfigure();
                              void library.remove(id);
                            }}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        )}
                        <input
                          type="checkbox"
                          id={"plugin-" + id}
                          className="toggle toggle-xs"
                          checked={plugins.includes(plugin)}
                          aria-label={label}
                          disabled={!!busy}
                          onChange={() => {
                            onConfigure();
                            library.toggle(id);
                          }}
                        />
                      </>
                    ) : (
                      <button
                        type="button"
                        id={"plugin-" + id}
                        className="pg-button library-add"
                        disabled={blocked}
                        aria-label={t("安装{name}", { name: displayName })}
                        title={t("安装并启用{name}", { name: displayName })}
                        onClick={() => {
                          onConfigure();
                          void library.install(id);
                        }}
                      >
                        <Download size={14} aria-hidden="true" />
                        {t("安装")}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </fieldset>
        ))}
      </div>
      <div className="library-footer">
        <button
          type="button"
          className="pg-button"
          onClick={() => {
            onConfigure();
            library.clear();
          }}
          disabled={!plugins.length || !!busy}
          title={t("关闭全部插件")}
        >
          <BookOpenText size={14} aria-hidden="true" />
          {t("纯 GFM")}
        </button>
        <button
          type="button"
          className="pg-button accent"
          disabled={!!busy}
          onClick={() => {
            onConfigure();
            library.reset();
          }}
        >
          <RotateCcw size={14} aria-hidden="true" />
          {t("恢复默认")}
        </button>
      </div>
    </aside>
  );
}
