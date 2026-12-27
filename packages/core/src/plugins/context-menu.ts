import { isolateHistory } from "@codemirror/commands";
import { language, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { EditorState, type EditorSelection, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { IterMode, type SyntaxNode, type Tree } from "@lezer/common";
import { t } from "../i18n.js";
import { documentSnapshot } from "../markdown/document-snapshot.js";
import { resolveHighlightColor } from "../markdown/highlight-extension.js";
import { editorModeField, formatCommandAnnotation } from "../state/mode-compartment.js";
import type { EditorMode } from "../types.js";
import { parseCalloutHeader } from "./callout-plugin.js";
import { highlightEnabled } from "./highlight-plugin.js";
import {
  setHighlight,
  toggleBold,
  toggleInlineCode,
  toggleItalic,
  toggleStrikethrough,
} from "./keymap-and-commands.js";

export const CONTEXT_MENU_PLUGIN_NAME = "context-menu";

export interface ContextMenuContext {
  readonly view: EditorView;
  readonly mode: EditorMode;
  readonly trigger: "pointer" | "keyboard";
  readonly coords: { readonly x: number; readonly y: number };
  /** UTF-16 offset from document start, zero-based. Line and column are one-based. */
  readonly offset: number;
  readonly line: number;
  readonly column: number;
  readonly node: SyntaxNode;
  /** Root through the Markdown node at offset, inclusive. */
  readonly path: readonly SyntaxNode[];
  readonly range: { readonly from: number; readonly to: number };
  readonly selection: EditorSelection;
  readonly selectedText: string;
  /** Valid only during this invocation, including the synchronous action. */
  readonly isCurrent: () => boolean;
}

export interface ContextMenuItem {
  id: string;
  label: string;
  disabled?: boolean;
  action: (context: ContextMenuContext) => void;
}

export interface ContextMenuOptions {
  /** A fresh array for each opening. Return [] to keep the browser menu. */
  items?: (defaults: ContextMenuItem[], context: ContextMenuContext) => readonly ContextMenuItem[];
}

/** Bridge between the editor extension and a menu presenter. */
export interface ContextMenuSession {
  readonly context: ContextMenuContext;
  readonly items: readonly ContextMenuItem[];
  choose(id: string): void;
  close(restoreFocus?: boolean): void;
}

function editable(view: EditorView) {
  return (
    !view.state.readOnly &&
    view.state.facet(EditorView.editable) &&
    !view.compositionStarted &&
    !view.composing &&
    view.dom.isConnected
  );
}

const styles = [
  ["bold", "StrongEmphasis", "**", toggleBold],
  ["italic", "Emphasis", "*", toggleItalic],
  ["highlight", "Highlight", "==", (view: EditorView) => setHighlight(view, "yellow")],
  ["strikethrough", "Strikethrough", "~~", toggleStrikethrough],
  ["inlineCode", "InlineCode", "`", toggleInlineCode],
] as const;

const containers =
  /^(Document|Blockquote|BulletList|OrderedList|ListItem|Table|TableHeader|TableRow|Link)$/;
const prose = /^(Paragraph|Task|ATXHeading[1-6]|SetextHeading[12]|TableCell)$/;

// Only the exact content or the complete span can be unwrapped. A selection
// cutting through one delimiter cannot safely be handled by a wrap command.
function inspectSelection(state: EditorState, tree: Tree) {
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  if (to > line.to || parseCalloutHeader(line.text)) return null;
  const overlaps = new Set<string>();
  const removable = new Set<string>();
  let colorOutside = false;
  let insideProse = false;
  let unsafe = false;
  let containsMarkup = false;
  tree.iterate({
    from,
    to,
    mode: IterMode.IgnoreMounts,
    enter(ref) {
      if (unsafe || ref.to <= from || ref.from >= to) return false;
      if (containers.test(ref.name)) return;
      if (prose.test(ref.name)) {
        insideProse = ref.from <= from && to <= ref.to;
        return;
      }
      const style = styles.find(([, name]) => name === ref.name);
      if (!style) {
        // Only enter the delimiters of wholly selected style spans.
        if (/^(EmphasisMark|StrikethroughMark|CodeMark|HighlightMark)$/.test(ref.name)) return;
        unsafe = true;
        return false;
      }
      const [, name, mark] = style;
      const start = ref.node.firstChild?.to;
      const end = ref.node.lastChild?.from;
      if (start == null || end == null) {
        unsafe = true;
        return false;
      }
      const inner = from >= start && to <= end;
      const whole = from <= ref.from && to >= ref.to;
      if (!inner && !whole) {
        unsafe = true;
        return false;
      }
      if (whole) containsMarkup = true;
      const exact = (from === start && to === end) || (from === ref.from && to === ref.to);
      if (
        exact &&
        !overlaps.has(name) &&
        state.sliceDoc(ref.from, start) === mark &&
        state.sliceDoc(end, ref.to) === mark
      )
        removable.add(name);
      else removable.delete(name);
      overlaps.add(name);
      if (
        name === "Highlight" &&
        whole &&
        resolveHighlightColor(state.sliceDoc(ref.to, ref.to + 20)).attrLength
      ) {
        // Adding a delimiter before a sibling color attribute detaches it.
        colorOutside = true;
        if (!exact) unsafe = true;
      }
    },
  });
  return unsafe || !insideProse ? null : { overlaps, removable, containsMarkup, colorOutside };
}

// Keep the existing command implementations. Limit the history annotation
// and the selection direction correction to the menu's synchronous command.
const formatting = new WeakSet<EditorState>();
const menuHistory = EditorState.transactionFilter.of((tr) => {
  if (!formatting.has(tr.startState) || !tr.annotation(formatCommandAnnotation) || !tr.selection)
    return tr;
  const { anchor, head } = tr.startState.selection.main;
  const { from, to } = tr.selection.main;
  return [
    tr,
    {
      sequential: true,
      annotations: isolateHistory.of("full"),
      selection: anchor > head ? { anchor: to, head: from } : tr.selection,
    },
  ];
});

function defaultsFor(ctx: ContextMenuContext, tree: Tree): ContextMenuItem[] {
  const { selection, offset, selectedText, view } = ctx;
  const { from, to } = selection.main;
  if (
    selection.ranges.length !== 1 ||
    offset < from ||
    offset > to ||
    !selectedText ||
    selectedText !== selectedText.trim()
  )
    return [];
  const state = view.state;
  const info = inspectSelection(state, tree);
  if (!info) return [];
  const { overlaps, removable, containsMarkup, colorOutside } = info;
  const labels = {
    bold: t("加粗"),
    italic: t("斜体"),
    highlight: t("荧光笔"),
    strikethrough: t("删除线"),
    inlineCode: t("行内代码"),
  };
  const line = state.doc.lineAt(from);
  const before = line.text.slice(0, from - line.from);
  const after = line.text.slice(to - line.from);
  const items: ContextMenuItem[] = [];
  for (const [id, name, mark, command] of styles) {
    if (id === "highlight" && !state.facet(highlightEnabled)) continue;
    const remove = removable.has(name);
    if (!remove) {
      if (
        colorOutside ||
        (id === "highlight" && resolveHighlightColor(after).attrLength > 0) ||
        overlaps.has(name) ||
        overlaps.has("InlineCode") ||
        (id === "inlineCode" && containsMarkup)
      )
        continue;
      // toggleItalic would strip one star from **bold**, for example.
      if (
        (before.endsWith(mark) && after.startsWith(mark)) ||
        (selectedText.startsWith(mark) && selectedText.endsWith(mark))
      )
        continue;
      // Check flanking punctuation and delimiter runs with the installed grammar.
      const candidate = state
        .facet(language)
        ?.parser.parse(before + mark + selectedText + mark + after);
      const span = candidate?.resolve(before.length, 1).parent;
      if (
        span?.name !== name ||
        span.from !== before.length ||
        span.to !== before.length + selectedText.length + mark.length * 2
      )
        continue;
    }
    items.push({
      id,
      label: labels[id],
      action: () => {
        if (!ctx.isCurrent()) return;
        const current = view.state;
        formatting.add(current);
        try {
          if (id === "highlight" && remove) setHighlight(view, null);
          else command(view);
        } finally {
          formatting.delete(current);
        }
      },
    });
  }
  return items;
}

function location(view: EditorView, event: MouseEvent | KeyboardEvent) {
  if ("key" in event) {
    const offset = view.state.selection.main.head;
    const rect = view.coordsAtPos(offset);
    return (
      rect && { offset, coords: { x: rect.left, y: rect.bottom }, trigger: "keyboard" as const }
    );
  }
  const coords = { x: event.clientX, y: event.clientY };
  const offset = view.posAtCoords(coords);
  return offset == null ? null : { offset, coords, trigger: "pointer" as const };
}

function markdownTree(state: EditorState, upto: number) {
  return syntaxTreeAvailable(state, upto) ? syntaxTree(state) : documentSnapshot(state).tree;
}

export function createContextMenuExtension(
  options: ContextMenuOptions,
  present: (session: ContextMenuSession) => () => void,
): Extension {
  return [
    menuHistory,
    ViewPlugin.define(
      (view) => {
        let active: ContextMenuSession | undefined;
        function open(event: MouseEvent | KeyboardEvent) {
          active?.close();
          if (!event.cancelable || event.defaultPrevented || !editable(view)) return false;
          const { state } = view;
          const { selection, doc } = state;
          const { from, to } = selection.main;
          if (!options.items && (from === to || selection.ranges.length !== 1)) return false;
          const hit = location(view, event);
          if (!hit) return false;
          const { offset, coords, trigger } = hit;
          const line = doc.lineAt(offset);
          const tree = markdownTree(state, Math.min(doc.length, Math.max(offset, to) + 1));
          const node = tree.resolve(
            offset,
            offset === line.to || (offset === to && from !== to) ? -1 : 1,
          );
          const path: SyntaxNode[] = [];
          for (let n: SyntaxNode | null = node; n; n = n.parent) path.push(n);
          const context: ContextMenuContext = {
            view,
            mode: state.field(editorModeField),
            trigger,
            coords,
            offset,
            line: line.number,
            column: offset - line.from + 1,
            node,
            path: path.reverse(),
            range: { from: node.from, to: node.to },
            selection,
            selectedText: state.sliceDoc(from, to),
            isCurrent: () =>
              active === session &&
              editable(view) &&
              view.state.doc === doc &&
              view.state.selection.eq(selection) &&
              view.state.field(editorModeField) === context.mode,
          };
          let dispose: (() => void) | undefined;
          let choosing = false;
          const items: ContextMenuItem[] = [];
          const session: ContextMenuSession = {
            context,
            items,
            choose(id) {
              const item = items.find((item) => item.id === id);
              if (!item || item.disabled || choosing || !context.isCurrent()) return;
              choosing = true;
              const focused = view.root.activeElement;
              try {
                item.action(context);
              } finally {
                session.close();
                // A command dispatch may already have closed the session inside
                // a view update. Restore focus only after the update finishes.
                if (!active && editable(view) && focused === view.root.activeElement) view.focus();
              }
            },
            close(restoreFocus = false) {
              if (active !== session) return;
              active = undefined;
              dispose?.();
              if (restoreFocus && editable(view)) view.focus();
            },
          };
          active = session;
          try {
            const defaults = defaultsFor(context, tree);
            const seen = new Set<string>();
            for (const item of options.items ? options.items(defaults, context) : defaults) {
              if (!item.id || seen.has(item.id)) continue;
              seen.add(item.id);
              items.push({ ...item });
            }
            if (!items.length || !context.isCurrent()) {
              session.close();
              return false;
            }
            dispose = present(session);
            // A synchronous presenter may close while mounting.
            if (active !== session) dispose();
            return true;
          } catch (error) {
            session.close();
            throw error;
          }
        }
        return {
          open,
          touch: false,
          dismiss: () => active?.close(),
          update(update) {
            if (
              active &&
              (update.docChanged ||
                !update.startState.selection.eq(update.state.selection) ||
                update.transactions.some((tr) => tr.reconfigured) ||
                update.startState.field(editorModeField) !== update.state.field(editorModeField))
            )
              active.close();
          },
          destroy: () => active?.close(),
        };
      },
      {
        eventObservers: {
          pointerdown(event) {
            this.touch = event.pointerType === "touch" || event.pointerType === "pen";
          },
          touchstart() {
            this.touch = true;
          },
        },
        eventHandlers: {
          contextmenu(event) {
            // Some long presses emit a plain MouseEvent, without pointerType.
            if (
              event.pointerType === "touch" ||
              event.pointerType === "pen" ||
              (!event.pointerType && this.touch)
            )
              return false;
            return this.open(event);
          },
          keydown(event) {
            if (
              event.isComposing ||
              event.keyCode === 229 ||
              event.metaKey ||
              event.ctrlKey ||
              event.altKey
            )
              return false;
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
              return this.open(event);
            return false;
          },
          compositionstart() {
            this.dismiss();
          },
        },
      },
    ),
  ];
}
