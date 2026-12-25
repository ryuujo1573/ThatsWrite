import {
  calloutPlugin,
  cjkEmphasisPlugin,
  codeBlockPlugin,
  focusPlugin,
  highlightPlugin,
  mathBlockPlugin,
  outlinePlugin,
  tableEditingPlugin,
  taskListPlugin,
  treeBlockPlugin,
  writingStatsPlugin,
} from "@thatswrite/core";
import {
  BookOpenText,
  Braces,
  ChartNoAxesColumn,
  CheckCheck,
  Focus,
  FolderTree,
  Highlighter,
  Languages,
  ListTree,
  MessageSquareWarning,
  Sigma,
  Table2,
  X,
  type LucideIcon,
} from "lucide-react";
import type { ThatsWritePlugin } from "@thatswrite/core";

interface Entry {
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
        plugin: outlinePlugin(),
        icon: ListTree,
        name: "文档大纲",
        detail: "搜索标题，插入章节链接",
      },
      { plugin: focusPlugin(), icon: Focus, name: "段落专注", detail: "标出光标所在的段落" },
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
        plugin: mathBlockPlugin(),
        icon: Sigma,
        name: "数学公式",
        detail: "预览 math 围栏内的公式",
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
export const initialPlugins = entries
  .filter(({ plugin }) => plugin.name !== "focus")
  .map(({ plugin }) => plugin);

interface LibraryProps {
  enabled: readonly ThatsWritePlugin[];
  onChange: (next: ThatsWritePlugin[]) => void;
  onClose: () => void;
}

export function PluginLibrary({ enabled, onChange, onClose }: LibraryProps) {
  function toggle(plugin: ThatsWritePlugin) {
    onChange(
      entries
        .map((entry) => entry.plugin)
        .filter((entry) => (entry === plugin ? !enabled.includes(entry) : enabled.includes(entry))),
    );
  }
  return (
    <aside className="plugin-library" id="plugin-library" aria-label="插件库">
      <div className="library-heading">
        <h2>插件库</h2>
        <span>
          {enabled.length} / {entries.length}
        </span>
        <button
          type="button"
          className="pg-button icon-only"
          aria-label="收起插件库"
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="library-options">
        {groups.map(({ title, entries: group }) => (
          <fieldset key={title}>
            <legend>{title}</legend>
            {group.map(({ name, detail, icon: Icon, plugin }) => (
              <label key={plugin.name} className="library-item" title={detail}>
                <Icon size={16} aria-hidden="true" />
                <span>
                  {name}
                  <small>{detail}</small>
                </span>
                <input
                  type="checkbox"
                  className="toggle toggle-xs"
                  checked={enabled.includes(plugin)}
                  aria-label={`切换${name}插件`}
                  onChange={() => toggle(plugin)}
                />
              </label>
            ))}
          </fieldset>
        ))}
      </div>
      <div className="library-footer">
        <button
          type="button"
          className="pg-button"
          onClick={() => onChange([])}
          disabled={!enabled.length}
          title="关闭全部插件"
        >
          <BookOpenText size={14} aria-hidden="true" />纯 GFM
        </button>
        <button type="button" className="pg-button accent" onClick={() => onChange(initialPlugins)}>
          恢复默认
        </button>
      </div>
    </aside>
  );
}
