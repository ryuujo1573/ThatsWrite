import type { EditorState, Extension, Range } from "@codemirror/state";
import type { Decoration, EditorView } from "@codemirror/view";
import type { SyntaxNodeRef } from "@lezer/common";
import type { MarkdownConfig } from "@lezer/markdown";

/**
 * The three editing modes of ThatsWrite:
 * - `pure`: Pure WYSIWYG editing (default). Syntax markers stay hidden; toolbar/shortcuts format text; AST self-healing & minimal escaping protect beginners.
 * - `live`: Typora-style live preview. Markers smoothly reveal on the active syntax node with a soft tinted backdrop, and fold back when the cursor leaves.
 * - `source`: Raw Markdown source with subtle, lighter-than-body syntax highlighting.
 */
export type EditorMode = "pure" | "live" | "source";

export const EDITOR_MODES: readonly EditorMode[] = ["pure", "live", "source"] as const;

export type HighlightColor = "yellow" | "pink" | "purple" | "cyan" | "red" | "orange" | "gray";

export const HIGHLIGHT_COLORS: readonly HighlightColor[] = [
  "yellow",
  "pink",
  "purple",
  "cyan",
  "red",
  "orange",
  "gray",
] as const;

const HIGHLIGHT_COLOR_SET = new Set<string>(HIGHLIGHT_COLORS);

export function isHighlightColor(value: string): value is HighlightColor {
  return HIGHLIGHT_COLOR_SET.has(value);
}

export type HeadingLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export type ListKind = "none" | "bullet" | "ordered" | "task";

export interface FormatState {
  heading: HeadingLevel;
  list: ListKind;
  blockquote: boolean;
  codeBlock: boolean;
  bold: boolean;
  italic: boolean;
  strikethrough: boolean;
  inlineCode: boolean;
  link: boolean;
  highlight: HighlightColor | null;
}

export const EMPTY_FORMAT_STATE: FormatState = {
  heading: 0,
  list: "none",
  blockquote: false,
  codeBlock: false,
  bold: false,
  italic: false,
  strikethrough: false,
  inlineCode: false,
  link: false,
  highlight: null,
};

export interface PluginDecorationContext {
  view: EditorView;
  mode: EditorMode;
  isPointerSelecting: boolean;
  readOnly: boolean;
  canReveal: boolean;
  selectionTouchesRange: (from: number, to: number) => boolean;
  hiddenMark: Decoration;
  syntaxMarkDeco: Decoration;
  activeBackdropDeco: Decoration;
  addDecoration: (range: Range<Decoration>) => void;
}

export interface InlineWrapperSpec {
  nodeName: string;
  openLen: number;
  closeLen: number;
  /** Optional extra trailing length after `node.to` (e.g. `{.color}` attribute for Highlight). */
  getExtraTrailingLength?: (state: EditorState, nodeTo: number) => number;
}

export interface MinimalEscapeRule {
  /** Single typed character that may trigger minimal escaping in Pure Edit mode (e.g. `"="`). */
  char: string;
  /** Return true if typing `char` after `beforeInLine` would close an earlier unmatched marker. */
  shouldEscape: (beforeInLine: string) => boolean;
}

export interface FormatStateHookContext {
  state: EditorState;
  node: SyntaxNodeRef;
  formatState: FormatState;
}

export interface ThatsWritePlugin {
  name: string;
  /** Replace the local undo stack, e.g. when replaying only this peer's CRDT edits.
   * The editor routes shortcuts and native history events to these commands.
   * The first provider replaces CM history until it is removed. */
  history?: { undo(view: EditorView): boolean; redo(view: EditorView): boolean };
  markdownExtensions?: MarkdownConfig[];
  /** Veto automatic image requests in the editor and read-only view. URL safety checks still apply. */
  allowImagePreview?: (src: string) => boolean;
  /** Explicit false prevents fetching any optional code language grammars,
   * including those used by a separate read-only renderer. */
  allowCodeHighlight?: boolean;
  /** Map a custom fence info token to a CodeMirror language name for syntax highlighting. */
  resolveCodeLanguage?: (info: string) => string | undefined;
  cmExtensions?: Extension[];
  /** Optional node-level decoration hook invoked by the three-mode decoration engine. */
  decorateNode?: (node: SyntaxNodeRef, ctx: PluginDecorationContext) => boolean | void;
  /** Optional inline wrapper definitions for Pure Edit AST self-healing. */
  pureEditInlineWrappers?: InlineWrapperSpec[];
  /** Optional minimal-escape rules for Pure Edit manual typing. */
  pureEditEscapeRules?: MinimalEscapeRule[];
  /** Optional format-state hook invoked while inspecting AST nodes covering the selection. */
  extendFormatState?: (ctx: FormatStateHookContext) => void;
}

export interface ThatsWriteEditorOptions {
  parent: HTMLElement;
  initialValue?: string;
  initialMode?: EditorMode;
  readOnly?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  plugins?: readonly ThatsWritePlugin[];
  onChange?: (markdown: string) => void;
  onModeChange?: (mode: EditorMode) => void;
  onFormatStateChange?: (state: FormatState) => void;
  onFocus?: () => void;
  onBlur?: () => void;
}

export interface ThatsWriteEditorInstance {
  readonly view: EditorView;
  getValue(): string;
  setValue(markdown: string, options?: { resetHistory?: boolean }): void;
  getMode(): EditorMode;
  setMode(mode: EditorMode): void;
  /** Keeps the document, selection and history when the history provider stays the same.
   * Removing a custom provider starts a fresh local undo stack. */
  setPlugins(plugins: readonly ThatsWritePlugin[]): void;
  setReadOnly(readOnly: boolean): void;
  /** Replace host-provided labels in place. Omitted fields revert to defaults. */
  setLabels(labels: Pick<ThatsWriteEditorOptions, "ariaLabel" | "placeholder">): void;
  getFormatState(): FormatState;
  focus(): void;
  destroy(): void;
}

const SAFE_URL_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

/**
 * Validates URLs for links and images. Rejects javascript:, vbscript:, and unknown protocols.
 */
export function isSafeUrl(rawUrl: string, { allowDataImage = false } = {}): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed.startsWith("#")
  ) {
    return true;
  }
  if (
    allowDataImage &&
    /^data:image\/(?:png|jpe?g|gif|webp|avif|svg\+xml);base64,/i.test(trimmed)
  ) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return SAFE_URL_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}
