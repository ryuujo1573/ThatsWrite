import {
  t,
  type EditorMode,
  type FormatState,
  type HeadingLevel,
  type HighlightColor,
  type ThatsWriteEditorInstance,
  type ThatsWritePlugin,
  OUTLINE_PLUGIN_NAME,
  hasPlugin,
  insertCodeBlock,
  insertHorizontalRule,
  insertImage,
  insertLink,
  setHeading,
  setHighlight,
  toggleBlockquote,
  toggleBold,
  toggleBulletList,
  toggleInlineCode,
  toggleItalic,
  toggleOrderedList,
  toggleStrikethrough,
  toggleTaskList,
} from "@thatswrite/core";

import {
  Bold,
  ChevronLeft,
  ChevronRight,
  Code,
  FileCode2,
  Italic,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  Quote,
  Strikethrough,
} from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Toolbar as AriaToolbar } from "react-aria-components";
import { useLocale } from "../hooks/use-locale.js";
import { ToolbarPopoverGroup } from "./EditorDialogTrigger.js";
import { HighlightPopover } from "./HighlightPopover.js";
import { LinkImagePopover } from "./LinkImagePopover.js";
import { ModeSwitcher } from "./ModeSwitcher.js";
import { OutlinePopover } from "./OutlinePopover.js";
import { PluginTools } from "./PluginTools.js";

type EditorView = ThatsWriteEditorInstance["view"];

export interface ToolbarProps {
  editorView: EditorView | null;
  plugins?: readonly ThatsWritePlugin[];
  formatState: FormatState;
  mode: EditorMode;
  readOnly?: boolean;
  showHighlight?: boolean;
  onModeChange: (mode: EditorMode) => void;
}

/** Keep every formatting action reachable by touch, keyboard and trackpad. */
function FormatStrip({ children }: { children: ReactNode }) {
  const strip = useRef<HTMLDivElement>(null);
  const locale = useLocale();
  const [overflow, setOverflow] = useState(false);
  const [atStart, setAtStart] = useState(true);
  const [atEnd, setAtEnd] = useState(false);
  useEffect(() => {
    const node = strip.current;
    const area = node?.parentElement;
    if (!node || !area || typeof ResizeObserver === "undefined") return;
    let bounds: { start: number; end: number }[] = [];
    const onScroll = () => {
      const left = node.scrollLeft;
      const right = left + node.clientWidth;
      // scrollLeft is zero at inline-start and negative toward the left in
      // RTL. Offsets and clip-path below remain physical coordinates.
      const distance = Math.abs(left);
      setAtStart(distance <= 1);
      setAtEnd(distance + node.clientWidth >= node.scrollWidth - 1);
      // Leave partial controls out of the hit area. Keep native scrolling
      // and keyboard focus, including on a tablet paired with a trackpad.
      let trimLeft = 0;
      let trimRight = 0;
      for (const { start, end } of bounds) {
        if (start < left - 1 && end > left) trimLeft = end - left;
        if (end > right + 1 && start < right) trimRight = right - start;
      }
      node.style.setProperty("--tw-trim-left", `${trimLeft}px`);
      node.style.setProperty("--tw-trim-right", `${trimRight}px`);
    };
    const measure = () => {
      // Compare against the full area, including the space taken by the arrow itself.
      const overflow = node.scrollWidth > area.clientWidth + 1;
      setOverflow(overflow);
      bounds = overflow
        ? [...node.querySelectorAll<HTMLElement>("button, select")].map((control) => ({
            start: control.offsetLeft,
            end: control.offsetLeft + control.offsetWidth,
          }))
        : [];
      onScroll();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    observer.observe(node);
    for (const child of node.children) observer.observe(child);
    node.addEventListener("scroll", onScroll);
    measure();
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", onScroll);
    };
  }, [locale]);

  const label = atEnd ? t("返回排版工具开头") : t("显示更多排版工具");
  return (
    <div className="tw-format-strip">
      <div
        ref={strip}
        className="tw-toolbar-controls"
        data-overflow-start={overflow && !atStart}
        data-overflow-end={overflow && !atEnd}
      >
        {children}
      </div>
      {overflow && (
        <button
          className="tw-toolbar-btn tw-toolbar-scroll"
          type="button"
          aria-label={label}
          title={label}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const node = strip.current;
            if (!node) return;
            if (atEnd) {
              node.scrollLeft = 0;
              return;
            }
            const { left, right } = node.getBoundingClientRect();
            const rtl = getComputedStyle(node).direction === "rtl";
            const next = [...node.querySelectorAll("button, select")].find((control) => {
              const rect = control.getBoundingClientRect();
              return rtl
                ? rect.left < left + 8 && rect.right < right - 8
                : rect.right > right - 8 && rect.left > left + 8;
            });
            const rect = next?.getBoundingClientRect();
            node.scrollLeft += rtl
              ? rect
                ? rect.right - right + 8
                : -node.clientWidth
              : rect
                ? rect.left - left - 8
                : node.clientWidth;
          }}
        >
          {atEnd ? (
            <ChevronLeft size={16} aria-hidden="true" />
          ) : (
            <ChevronRight size={16} aria-hidden="true" />
          )}
        </button>
      )}
    </div>
  );
}

/**
 * Arrow keys navigate the toolbar. Tab leaves it in a single step.
 */
export function Toolbar(props: ToolbarProps) {
  return (
    <ToolbarPopoverGroup>
      <ToolbarContent {...props} />
    </ToolbarPopoverGroup>
  );
}

function ToolbarContent({
  editorView,
  plugins,
  formatState,
  mode,
  readOnly = false,
  showHighlight = false,
  onModeChange,
}: ToolbarProps) {
  useLocale();
  const disabled = readOnly || !editorView;

  const runCommand = (cmd: (view: EditorView) => boolean, focus = true) => {
    if (!editorView || readOnly || editorView.composing || !cmd(editorView)) return false;
    if (focus) editorView.focus();
    return true;
  };

  const keepFocus = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  };

  const handleHeadingChange = (value: string) => {
    const level = Number(value) as HeadingLevel;
    runCommand((view) => setHeading(view, level));
  };

  const handleHighlight = (color: HighlightColor | null) => {
    runCommand((view) => setHighlight(view, color));
  };

  const handleInsertLink = ({ url, label }: { url: string; label: string }) => {
    return runCommand((view) => insertLink(view, url, label), false);
  };

  const handleInsertImage = ({ url, label }: { url: string; label: string }) => {
    return runCommand((view) => insertImage(view, url, label), false);
  };

  const headingValue =
    formatState.heading >= 1 && formatState.heading <= 3 ? String(formatState.heading) : "0";

  return (
    <AriaToolbar className="tw-toolbar" aria-label={t("编辑工具栏")}>
      <FormatStrip>
        <div className="tw-toolbar-group" role="group" aria-label={t("段落与标题")}>
          <select
            aria-label={t("标题级别")}
            className="tw-heading-select"
            value={headingValue}
            disabled={disabled}
            onChange={(e) => handleHeadingChange(e.target.value)}
          >
            <option value="0">{t("正文")}</option>
            <option value="1">{t("标题 {n}", { n: 1 })}</option>
            <option value="2">{t("标题 {n}", { n: 2 })}</option>
            <option value="3">{t("标题 {n}", { n: 3 })}</option>
          </select>
        </div>

        <span className="tw-toolbar-sep" aria-hidden="true" />

        <div className="tw-toolbar-group" role="group" aria-label={t("行内样式")}>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label={t("粗体")}
            aria-pressed={formatState.bold}
            title={t("粗体 (⌘/Ctrl + B)")}
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleBold)}
          >
            <Bold size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label={t("斜体")}
            aria-pressed={formatState.italic}
            title={t("斜体 (⌘/Ctrl + I)")}
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleItalic)}
          >
            <Italic size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label={t("删除线")}
            aria-pressed={formatState.strikethrough}
            title={t("删除线 (⌘/Ctrl + Shift + S)")}
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleStrikethrough)}
          >
            <Strikethrough size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label={t("行内代码")}
            aria-pressed={formatState.inlineCode}
            title={t("行内代码 (⌘/Ctrl + E)")}
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleInlineCode)}
          >
            <Code size={15} aria-hidden="true" />
          </button>
          {showHighlight ? (
            <HighlightPopover
              editorTarget={editorView?.contentDOM}
              activeColor={formatState.highlight}
              disabled={disabled}
              onSelectColor={handleHighlight}
            />
          ) : null}
        </div>

        <span className="tw-toolbar-sep" aria-hidden="true" />

        <div className="tw-toolbar-group" role="group" aria-label={t("列表与区块")}>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label={t("无序列表")}
            aria-pressed={formatState.list === "bullet"}
            title={t("无序列表")}
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleBulletList)}
          >
            <List size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label={t("有序列表")}
            aria-pressed={formatState.list === "ordered"}
            title={t("有序列表")}
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleOrderedList)}
          >
            <ListOrdered size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label={t("任务列表")}
            aria-pressed={formatState.list === "task"}
            title={t("任务列表")}
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleTaskList)}
          >
            <ListTodo size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label={t("引用")}
            aria-pressed={formatState.blockquote}
            title={t("引用")}
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleBlockquote)}
          >
            <Quote size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label={t("代码块")}
            aria-pressed={formatState.codeBlock}
            title={t("插入代码块")}
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand((view) => insertCodeBlock(view))}
          >
            <FileCode2 size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label={t("分割线")}
            title={t("插入分割线")}
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(insertHorizontalRule)}
          >
            <Minus size={15} aria-hidden="true" />
          </button>
        </div>

        <span className="tw-toolbar-sep" aria-hidden="true" />

        <div className="tw-toolbar-group" role="group" aria-label={t("插入媒体")}>
          <LinkImagePopover
            kind="link"
            editorTarget={editorView?.contentDOM}
            active={formatState.link}
            disabled={disabled}
            onSubmit={handleInsertLink}
          />
          <LinkImagePopover
            kind="image"
            editorTarget={editorView?.contentDOM}
            disabled={disabled}
            onSubmit={handleInsertImage}
          />
        </div>
      </FormatStrip>

      {hasPlugin(plugins, OUTLINE_PLUGIN_NAME) && (
        <OutlinePopover view={editorView} readOnly={readOnly} />
      )}
      <PluginTools view={editorView} plugins={plugins} readOnly={readOnly} />
      <ModeSwitcher mode={mode} onChange={onModeChange} />
    </AriaToolbar>
  );
}
