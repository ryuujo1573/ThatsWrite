import { syntaxTree } from "@codemirror/language";
import type { EditorState, Range } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { IterMode } from "@lezer/common";
import type { ThatsWritePlugin } from "../types.js";

export const FOCUS_PLUGIN_NAME = "focus";

const focusLine = Decoration.line({ class: "tw-focus-line" });
const block =
  /^(?:Paragraph|Task|ATXHeading[1-6]|SetextHeading[12]|FencedCode|CodeBlock|TableHeader|TableRow)$/;

function activeLines(state: EditorState) {
  const { doc, selection } = state;
  const { from, to } = selection.main;
  const first = doc.lineAt(from);
  // Resolve at line end so a caret on a list marker finds the item's paragraph,
  // without including its nested lists or adjacent paragraphs in the same quote.
  const node = syntaxTree(state).cursorAt(first.to, -1, IterMode.IgnoreMounts);
  while (!block.test(node.name) && node.parent()) {
    // Stay in the Markdown tree even when a fence has a nested language.
  }
  if (block.test(node.name)) {
    const last = doc.lineAt(node.to);
    if (to > last.to) return null;
    return { start: doc.lineAt(node.from).number, end: last.number };
  }
  // Blank lines, incomplete syntax trees and empty list markers.
  return to <= first.to ? { start: first.number, end: first.number } : null;
}

function focusDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  if (!view.hasFocus || state.readOnly || state.selection.ranges.length !== 1) {
    return Decoration.none;
  }
  const active = activeLines(state);
  if (!active) return Decoration.none;

  const lines: Range<Decoration>[] = [];
  let next = active.start;
  for (const { from, to } of view.visibleRanges) {
    // A folded or very long line may intersect more than one visible range.
    next = Math.max(next, state.doc.lineAt(from).number);
    const end = Math.min(active.end, state.doc.lineAt(to).number);
    for (; next <= end; next++) {
      lines.push(focusLine.range(state.doc.line(next).from));
    }
    if (next > active.end) break;
  }
  return Decoration.set(lines);
}

const focusExtension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = focusDecorations(view);
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.focusChanged ||
        update.startState.readOnly !== update.state.readOnly ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = focusDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/**
 * Highlight the active Markdown block in all three modes. Line classes only:
 * no inline wrappers around composing text, selection changes or auto-scroll.
 */
export function focusPlugin(): ThatsWritePlugin {
  return { name: FOCUS_PLUGIN_NAME, cmExtensions: [focusExtension] };
}
