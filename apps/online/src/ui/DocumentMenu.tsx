import { useState, type KeyboardEvent, type RefObject } from "react";
import {
  AlignLeft,
  ArrowLeft,
  Bold,
  BookOpen,
  Braces,
  Clipboard,
  Code,
  CodeXml,
  Copy,
  Download,
  FileCode2,
  Focus,
  Heading1,
  Heading2,
  Heading3,
  History,
  Info,
  Italic,
  Keyboard,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  ListTree,
  MessageSquare,
  Minus,
  Paperclip,
  Pilcrow,
  Printer,
  Quote,
  Redo2,
  Save,
  Share2,
  Sigma,
  Strikethrough,
  Table2,
  TextSelect,
  Undo2,
  Upload,
} from "lucide-react";
import { selectAll } from "@codemirror/commands";
import {
  setHeading,
  toggleBold,
  toggleItalic,
  toggleStrikethrough,
  toggleInlineCode,
  toggleBulletList,
  toggleOrderedList,
  toggleTaskList,
  toggleBlockquote,
  insertTable,
  insertHorizontalRule,
  insertCodeBlock,
  insertCallout,
  type EditorMode,
  type ThatsWriteEditorInstance,
} from "@thatswrite/core";
import { undo, redo } from "../collab/binding.js";
import type { Permissions } from "../shared/access.js";
import { Options, type Option } from "./chrome.js";

export type Panel = "notes" | "history" | "assets" | "outline";
export type DialogName = "share" | "info" | "keys" | "link";
type EditorCommand = (view: ThatsWriteEditorInstance["view"]) => boolean;
interface Props {
  activeMenu: string | null;
  menu: (name: string | null) => void;
  editor: RefObject<ThatsWriteEditorInstance | null>;
  can: Permissions;
  busy: boolean;
  mode: EditorMode;
  setMode: (mode: EditorMode) => void;
  focus: boolean;
  toggleFocus: () => void;
  switchPanel: (name: Panel) => void;
  show: (dialog: DialogName) => void;
  leave: () => void;
  upload: () => void;
  save: () => void;
  download: () => void;
  print: () => void;
  duplicate: () => void;
  say: (text: string) => void;
}
export const modKey =
  typeof navigator !== "undefined" && /Mac|iPad|iPhone/.test(navigator.platform) ? "⌘" : "Ctrl+";
export function DocumentMenu({
  activeMenu,
  menu,
  editor,
  can,
  busy,
  mode,
  setMode,
  focus,
  toggleFocus,
  switchPanel,
  show,
  leave,
  upload,
  save,
  download,
  print,
  duplicate,
  say,
}: Props) {
  const [active, select] = useState("文件");
  function execute(fn: EditorCommand, failure = "当前位置不支持此操作，请选择普通正文后重试") {
    return () => {
      const view = editor.current?.view;
      if (!view || view.state.readOnly) return;
      if (!fn(view)) say(failure);
      // React Aria returns focus as the menu closes. A second interaction can
      // already have opened a different menu, dialog or title field this frame.
      requestAnimationFrame(() => {
        if (editor.current?.view !== view || !view.dom.isConnected) return;
        const doc = view.dom.ownerDocument;
        const active = doc.activeElement;
        if (
          active === doc.body ||
          (active?.matches("[data-menu-key]") &&
            active.getAttribute("aria-expanded") !== "true" &&
            active.getAttribute("data-menu-key") === activeMenu)
        ) {
          view.focus();
        }
      });
    };
  }
  async function copy() {
    const content = editor.current?.getValue();
    if (content === undefined) return;
    try {
      await navigator.clipboard.writeText(content);
      say("已复制 Markdown");
    } catch {
      say("没有剪贴板权限，请选中内容后手动复制");
    }
  }
  const groups: [string, (Option | null)[]][] = [
    [
      "文件",
      [
        { label: "返回文档库", icon: ArrowLeft, run: leave },
        {
          label: "立即同步",
          icon: Save,
          shortcut: modKey + "S",
          run: save,
          disabled: !can.edit || busy,
        },
        { label: "创建正文副本", icon: Copy, run: duplicate, disabled: !can.copy || busy },
        null,
        { label: "分享与权限", icon: Share2, run: () => show("share") },
        {
          label: "版本历史",
          icon: History,
          run: () => switchPanel("history"),
          disabled: !can.history,
        },
        { label: "文档附件", icon: Paperclip, run: () => switchPanel("assets") },
        null,
        { label: "导出 Markdown", icon: Download, run: download, disabled: !can.export },
        { label: "打印", icon: Printer, shortcut: modKey + "P", run: print, disabled: !can.print },
      ],
    ],
    [
      "编辑",
      [
        {
          label: "撤销",
          icon: Undo2,
          shortcut: modKey + "Z",
          run: execute(undo, "没有可撤销的本地修改"),
          disabled: !can.edit,
        },
        {
          label: "重做",
          icon: Redo2,
          shortcut: modKey + "⇧Z",
          run: execute(redo, "没有可重做的本地修改"),
          disabled: !can.edit,
        },
        null,
        {
          label: "全选",
          icon: TextSelect,
          shortcut: modKey + "A",
          run: execute(selectAll),
          disabled: !can.edit,
        },
        { label: "复制 Markdown", icon: Clipboard, run: () => void copy(), disabled: !can.copy },
        { label: "评论", icon: MessageSquare, run: () => switchPanel("notes") },
      ],
    ],
    [
      "插入",
      [
        { label: "上传附件", icon: Upload, run: upload },
        { label: "链接", icon: Link2, run: () => show("link") },
        { label: "表格", icon: Table2, run: execute(insertTable) },
        { label: "分隔线", icon: Minus, run: execute(insertHorizontalRule) },
        null,
        { label: "代码块", icon: Braces, run: execute((view) => insertCodeBlock(view)) },
        {
          label: "数学公式",
          icon: Sigma,
          run: execute((view) => insertCodeBlock(view, "math", "x^2 + y^2")),
        },
        { label: "提示块", icon: Info, run: execute((view) => insertCallout(view, "NOTE")) },
      ],
    ],
    [
      "格式",
      [
        { label: "正文", icon: Pilcrow, run: execute((view) => setHeading(view, 0)) },
        { label: "一级标题", icon: Heading1, run: execute((view) => setHeading(view, 1)) },
        { label: "二级标题", icon: Heading2, run: execute((view) => setHeading(view, 2)) },
        { label: "三级标题", icon: Heading3, run: execute((view) => setHeading(view, 3)) },
        null,
        { label: "加粗", icon: Bold, shortcut: modKey + "B", run: execute(toggleBold) },
        { label: "斜体", icon: Italic, shortcut: modKey + "I", run: execute(toggleItalic) },
        { label: "删除线", icon: Strikethrough, run: execute(toggleStrikethrough) },
        { label: "行内代码", icon: Code, run: execute(toggleInlineCode) },
        null,
        { label: "无序列表", icon: List, run: execute(toggleBulletList) },
        { label: "有序列表", icon: ListOrdered, run: execute(toggleOrderedList) },
        { label: "任务列表", icon: ListChecks, run: execute(toggleTaskList) },
        { label: "引用", icon: Quote, run: execute(toggleBlockquote) },
      ],
    ],
    [
      "视图",
      [
        { label: "文档大纲", icon: ListTree, run: () => switchPanel("outline") },
        { label: "段落专注", icon: Focus, checked: focus, run: toggleFocus },
        null,
        { label: "纯编辑", icon: AlignLeft, run: () => setMode("pure"), checked: mode === "pure" },
        {
          label: "实时预览",
          icon: FileCode2,
          run: () => setMode("live"),
          checked: mode === "live",
        },
        {
          label: "源代码",
          icon: CodeXml,
          run: () => setMode("source"),
          checked: mode === "source",
        },
      ],
    ],
    [
      "帮助",
      [
        { label: "快捷键", icon: Keyboard, run: () => show("keys") },
        { label: "文档与隐私", icon: BookOpen, run: () => show("info") },
      ],
    ],
  ];
  function move(event: KeyboardEvent<HTMLElement>) {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-menu-key]"),
    );
    const index = buttons.findIndex((b) => b === event.target);
    if (index === -1) return;
    event.preventDefault();
    const step = event.key === "ArrowRight" ? 1 : -1;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : (index + step + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }
  return (
    <nav
      className="od-menubar"
      aria-label="文档菜单"
      onKeyDown={move}
      onFocus={(event) => {
        const key = (event.target as HTMLElement).dataset.menuKey;
        if (key) select(key);
      }}
    >
      {groups.map(([name, items]) => (
        <Options
          key={name}
          isOpen={activeMenu === name}
          onOpenChange={(open) => {
            if (open || activeMenu === name) menu(open ? name : null);
          }}
          className="od-menu-name"
          trigger={name}
          label={name}
          menuKey={name}
          tabIndex={name === active ? 0 : -1}
          placement="bottom start"
          items={
            name === "插入" || name === "格式"
              ? items.map((item) => (item ? { ...item, disabled: !can.edit || busy } : null))
              : items
          }
        />
      ))}
    </nav>
  );
}
