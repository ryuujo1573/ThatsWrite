import { isolateHistory } from "@codemirror/commands";
import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { EditorState, type Extension, Transaction } from "@codemirror/state";
import { type EditorView, ViewPlugin } from "@codemirror/view";
import { IterMode, type Tree } from "@lezer/common";
import {
  editorModeField,
  externalValueAnnotation,
  formatCommandAnnotation,
} from "../state/mode-compartment.js";
import type { InlineWrapperSpec, MinimalEscapeRule, ThatsWritePlugin } from "../types.js";

const BLOCK_PREFIX_RE = /^(\s*)(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/;

const CORE_INLINE_WRAPPERS: readonly InlineWrapperSpec[] = [
  { nodeName: "StrongEmphasis", openLen: 2, closeLen: 2 },
  { nodeName: "Emphasis", openLen: 1, closeLen: 1 },
  { nodeName: "Strikethrough", openLen: 2, closeLen: 2 },
  { nodeName: "InlineCode", openLen: 1, closeLen: 1 },
];

const CORE_ESCAPE_RULES: readonly MinimalEscapeRule[] = [
  { char: "`", shouldEscape: (beforeInLine) => beforeInLine.includes("`") },
  { char: "*", shouldEscape: (beforeInLine) => beforeInLine.includes("*") },
  {
    char: "~",
    shouldEscape: (beforeInLine) =>
      beforeInLine.endsWith("~") && beforeInLine.slice(0, -1).includes("~~"),
  },
];

interface Removal {
  from: number;
  to: number;
}

// Add only the paired delimiters to the original deletion. All offsets stay in
// the start document, so CodeMirror maps selections and effects exactly once.
function removeBrokenMarkers(
  state: EditorState,
  tree: Tree,
  wrappers: readonly InlineWrapperSpec[],
  from: number,
  to: number,
  removals: Removal[],
) {
  // Highlight attributes are siblings following the closing delimiter.
  // Allow the same lookaround as the plugin, even when deleting the last brace.
  const trailingLength = 20;
  tree.iterate({
    from: Math.max(0, from - trailingLength),
    to,
    mode: IterMode.IgnoreMounts,
    enter(node) {
      if (node.name === "FencedCode" || node.name === "CodeBlock") return false;
      // A large selection can contain entire paragraphs with no surviving marks.
      if (node.from >= from && node.to + trailingLength <= to) return false;
    },
    leave(node) {
      const spec = wrappers.find((w) => w.nodeName === node.name);
      if (!spec || node.from >= to) return;
      const fullTo = node.to + (spec.getExtraTrailingLength?.(state, node.to) ?? 0);
      if (fullTo <= from || (from <= node.from && to >= fullTo)) return;

      // Code spans may use more than one backtick at either end.
      const code = node.name === "InlineCode" ? node.node : null;
      const innerFrom = code?.firstChild?.to ?? node.from + spec.openLen;
      const innerTo = code?.lastChild?.from ?? node.to - spec.closeLen;
      if (innerTo < innerFrom) return;

      // Visit children first so deleting the last nested span also empties
      // any enclosing wrapper. Merely ending at innerTo keeps its formatting.
      if (from <= innerFrom && to >= innerTo) {
        from = Math.min(from, node.from);
        to = Math.max(to, fullTo);
      } else if (from >= innerFrom && to <= innerTo) {
        return;
      }

      removals.push({ from: node.from, to: innerFrom }, { from: innerTo, to: fullTo });
    },
  });
}

// A grammar switch can leave the caret far beyond the new parser's initial
// viewport. Require coverage of the whole edit, including reverse selections,
// without advancing the parser synchronously in the input path.
function treeForEdit(tr: Transaction): Tree | null {
  const state = tr.startState;
  const tree = syntaxTree(state);
  let end = state.selection.main.to;
  tr.changes.iterChangedRanges((_from, to) => {
    end = Math.max(end, to);
  });
  const upto = Math.min(state.doc.length, end + 1);
  return tree.length >= upto && syntaxTreeAvailable(state, upto) ? tree : null;
}

function isInsideCode(tree: Tree, pos: number): boolean {
  let inside = false;
  tree.iterate({
    from: Math.max(0, pos - 1),
    to: Math.min(tree.length, pos + 1),
    enter(node) {
      if (node.name === "FencedCode" || node.name === "CodeBlock" || node.name === "InlineCode") {
        if (node.from <= pos && pos <= node.to) {
          inside = true;
          return false;
        }
      }
    },
  });
  return inside;
}

/**
 * Pure Edit AST Self-Healing & Minimal Escaping Filter:
 *
 * 1. **Block-start Backspace healing**: Pressing Backspace right at the content start
 *    of a heading, blockquote, or list item (outside code blocks) removes the whole
 *    block prefix atomically instead of leaving raw `#`, `>`, or `-` exposed.
 * 2. **Empty-inline cleanup**: Deleting the last visible character inside a formatted
 *    span (`**x**`, nested `***x***`, or plugin-registered spans) removes the entire
 *    wrapper cleanly so broken markers never leak into Pure Edit.
 * 3. **Cross-boundary selection healing**: Deleting or cutting a range that starts or
 *    ends inside hidden wrapper syntax (including spanning two separate wrappers) expands
 *    to remove orphaned markers while preserving surviving plain text.
 * 4. **Minimal escaping on manual typing**: Typing characters like `# `, `- `, `> `, `1. `,
 *    `*`, `~`, `` ` `` (plus any plugin-registered escape rules) by hand in Pure Edit
 *    (outside code, non-paste, non-command) escapes only when it would otherwise trigger
 *    Markdown syntax, preserving the user's literal intent without unnecessary backslashes.
 */
export function createPureEditExtension(plugins: readonly ThatsWritePlugin[] = []): Extension {
  const inlineWrappers: InlineWrapperSpec[] = [
    ...CORE_INLINE_WRAPPERS,
    ...plugins.flatMap((p) => p.pureEditInlineWrappers ?? []),
  ];
  const escapeRules: MinimalEscapeRule[] = [
    ...CORE_ESCAPE_RULES,
    ...plugins.flatMap((p) => p.pureEditEscapeRules ?? []),
  ];

  // A DOM change may arrive as plain input.type before the IME has made
  // its first change. Consult CM's live composition flag for that view only.
  const views = new Set<EditorView>();
  const trackViews = ViewPlugin.define((view) => {
    views.add(view);
    return { destroy: () => views.delete(view) };
  });

  const filter = EditorState.transactionFilter.of((tr: Transaction) => {
    if (!tr.docChanged || tr.annotation(Transaction.remote)) return tr;
    if (tr.startState.field(editorModeField) !== "pure") return tr;
    if (tr.annotation(formatCommandAnnotation) || tr.annotation(externalValueAnnotation)) {
      return tr;
    }

    // Do not interfere with undo/redo or IME composition
    if (tr.isUserEvent("undo") || tr.isUserEvent("redo") || tr.isUserEvent("input.type.compose")) {
      return tr;
    }

    const prevState = tr.startState;
    for (const view of views) {
      if (view.state === prevState && view.compositionStarted) return tr;
    }

    // Mobile DOM deletions may be reported as input.type. A replacement or
    // composition must never trigger cleanup of the surrounding Markdown.
    const typed = tr.isUserEvent("input.type");
    if (
      tr.isUserEvent("delete.backward") ||
      tr.isUserEvent("delete.forward") ||
      tr.isUserEvent("delete.selection") ||
      tr.isUserEvent("delete.cut") ||
      (typed && tr.changes.newLength < tr.changes.length)
    ) {
      const tree = treeForEdit(tr);
      if (!tree) return tr;
      const sel = prevState.selection.main;
      const removals: Removal[] = [];
      let hasInsertion = false;
      tr.changes.iterChangedRanges((from, to, newFrom, newTo) => {
        if (newFrom !== newTo) {
          hasInsertion = true;
          return;
        }
        if (from === to) return;
        if (sel.empty && to === sel.from && (typed || tr.isUserEvent("delete.backward"))) {
          const line = prevState.doc.lineAt(to);
          const prefix = BLOCK_PREFIX_RE.exec(line.text)?.[0];
          if (
            prefix &&
            from >= line.from &&
            line.from + prefix.length === to &&
            !isInsideCode(tree, to)
          ) {
            removals.push({ from: line.from, to });
            return;
          }
        }
        removeBrokenMarkers(prevState, tree, inlineWrappers, from, to, removals);
      });
      if (!removals.length || (typed && hasInsertion)) return tr;
      return [
        tr,
        {
          changes: removals,
          annotations: [formatCommandAnnotation.of(true), isolateHistory.of("full")],
        },
      ];
    }

    // ── 4: Minimal Escaping on Manual Typing (never on paste / code) ────
    if (typed) {
      const tree = treeForEdit(tr);
      if (!tree) return tr;
      let escapeEdit: {
        from: number;
        to: number;
        insert: string;
        moveCursorToEnd?: boolean;
      } | null = null;

      tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
        if (escapeEdit || fromA !== toA) return;
        const text = inserted.toString();
        if (text.length !== 1) return;
        if (isInsideCode(tree, fromA)) return;

        const newLine = tr.newDoc.lineAt(fromB);
        const beforeInLine = newLine.text.slice(0, fromB - newLine.from);

        // Block-level trigger on space: `# `, `## `, `- `, `* `, `+ `, `> `, `1. `
        if (text === " ") {
          // Ordered list: `1. ` or `1) ` -> escape `.` or `)` (`1\. `) since `\1` is not a valid CommonMark escape
          if (/^\s*\d+[.)]$/.test(beforeInLine)) {
            const punctPos = fromB - 1;
            const punctChar = beforeInLine.slice(-1);
            escapeEdit = {
              from: punctPos,
              to: punctPos + 1,
              insert: `\\${punctChar}`,
            };
            return;
          }

          if (/^\s*(?:#{1,6}|[-*+]|>)$/.test(beforeInLine)) {
            const firstTokenOffset = beforeInLine.search(/\S/);
            const targetPos = newLine.from + firstTokenOffset;
            const triggerChar = beforeInLine[firstTokenOffset] ?? "";
            if (triggerChar && triggerChar !== "\\") {
              escapeEdit = {
                from: targetPos,
                to: targetPos + 1,
                insert: `\\${triggerChar}`,
              };
            }
          }
          return;
        }

        // Inline closing trigger from core + plugin rules
        if (beforeInLine.endsWith("\\")) return;
        for (const rule of escapeRules) {
          if (rule.char === text && rule.shouldEscape(beforeInLine)) {
            escapeEdit = { from: fromB, to: toB, insert: `\\${text}`, moveCursorToEnd: true };
            return;
          }
        }
      });

      if (escapeEdit) {
        const edit = escapeEdit as {
          from: number;
          to: number;
          insert: string;
          moveCursorToEnd?: boolean;
        };
        return [
          tr,
          {
            sequential: true,
            changes: { from: edit.from, to: edit.to, insert: edit.insert },
            ...(edit.moveCursorToEnd
              ? { selection: { anchor: edit.from + edit.insert.length } }
              : {}),
            annotations: formatCommandAnnotation.of(true),
          },
        ];
      }
    }

    return tr;
  });
  return [trackViews, filter];
}
