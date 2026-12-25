import {
  type EditorMode,
  type FormatState,
  type HeadingLevel,
  type HighlightColor,
  type ThatsWriteEditorInstance,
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

type EditorView = ThatsWriteEditorInstance["view"];
import {
  Bold,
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
import type { MouseEvent } from "react";
import { HighlightPopover } from "./HighlightPopover.js";
import { LinkImagePopover } from "./LinkImagePopover.js";
import { ModeSwitcher } from "./ModeSwitcher.js";

export interface ToolbarProps {
  editorView: EditorView | null;
  formatState: FormatState;
  mode: EditorMode;
  readOnly?: boolean;
  showHighlight?: boolean;
  onModeChange: (mode: EditorMode) => void;
}

/**
 * Single-row accessible formatting toolbar with right-aligned ModeSwitcher.
 */
export function Toolbar({
  editorView,
  formatState,
  mode,
  readOnly = false,
  showHighlight = false,
  onModeChange,
}: ToolbarProps) {
  const disabled = readOnly || !editorView;

  const runCommand = (cmd: (view: EditorView) => boolean) => {
    if (!editorView || readOnly) return;
    cmd(editorView);
    editorView.focus();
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
    runCommand((view) => insertLink(view, url, label));
  };

  const handleInsertImage = ({ url, label }: { url: string; label: string }) => {
    runCommand((view) => insertImage(view, url, label));
  };

  const headingValue = formatState.heading >= 1 && formatState.heading <= 3 ? String(formatState.heading) : "0";

  return (
    <div className="tw-toolbar" role="toolbar" aria-label="编辑工具栏">
      <div className="tw-toolbar-controls">
        <div className="tw-toolbar-group" role="group" aria-label="段落与标题">
          <select
            aria-label="标题级别"
            className="tw-heading-select"
            value={headingValue}
            disabled={disabled}
            onChange={(e) => handleHeadingChange(e.target.value)}
          >
            <option value="0">正文</option>
            <option value="1">标题 1</option>
            <option value="2">标题 2</option>
            <option value="3">标题 3</option>
          </select>
        </div>

        <span className="tw-toolbar-sep" aria-hidden="true" />

        <div className="tw-toolbar-group" role="group" aria-label="行内样式">
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label="粗体"
            aria-pressed={formatState.bold}
            title="粗体 (⌘/Ctrl + B)"
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleBold)}
          >
            <Bold size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label="斜体"
            aria-pressed={formatState.italic}
            title="斜体 (⌘/Ctrl + I)"
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleItalic)}
          >
            <Italic size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label="删除线"
            aria-pressed={formatState.strikethrough}
            title="删除线 (⌘/Ctrl + Shift + S)"
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleStrikethrough)}
          >
            <Strikethrough size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label="行内代码"
            aria-pressed={formatState.inlineCode}
            title="行内代码 (⌘/Ctrl + E)"
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleInlineCode)}
          >
            <Code size={15} aria-hidden="true" />
          </button>
          {showHighlight ? (
            <HighlightPopover
              activeColor={formatState.highlight}
              disabled={disabled}
              onSelectColor={handleHighlight}
            />
          ) : null}
        </div>

        <span className="tw-toolbar-sep" aria-hidden="true" />

        <div className="tw-toolbar-group" role="group" aria-label="列表与区块">
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label="无序列表"
            aria-pressed={formatState.list === "bullet"}
            title="无序列表"
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleBulletList)}
          >
            <List size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label="有序列表"
            aria-pressed={formatState.list === "ordered"}
            title="有序列表"
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleOrderedList)}
          >
            <ListOrdered size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label="任务列表"
            aria-pressed={formatState.list === "task"}
            title="任务列表"
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleTaskList)}
          >
            <ListTodo size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label="引用"
            aria-pressed={formatState.blockquote}
            title="引用"
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(toggleBlockquote)}
          >
            <Quote size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label="代码块"
            aria-pressed={formatState.codeBlock}
            title="插入代码块"
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand((view) => insertCodeBlock(view))}
          >
            <FileCode2 size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="tw-toolbar-btn"
            aria-label="分割线"
            title="插入分割线"
            disabled={disabled}
            onMouseDown={keepFocus}
            onClick={() => runCommand(insertHorizontalRule)}
          >
            <Minus size={15} aria-hidden="true" />
          </button>
        </div>

        <span className="tw-toolbar-sep" aria-hidden="true" />

        <div className="tw-toolbar-group" role="group" aria-label="插入媒体">
          <LinkImagePopover
            kind="link"
            active={formatState.link}
            disabled={disabled}
            onSubmit={handleInsertLink}
          />
          <LinkImagePopover
            kind="image"
            disabled={disabled}
            onSubmit={handleInsertImage}
          />
        </div>
      </div>

      <ModeSwitcher mode={mode} onChange={onModeChange} />
    </div>
  );
}
