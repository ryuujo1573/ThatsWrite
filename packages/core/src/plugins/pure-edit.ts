import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import { EditorState, type Extension, type Transaction } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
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

interface ResolvedWrapper {
  node: SyntaxNode;
  from: number;
  to: number;
  fullTo: number;
  innerFrom: number;
  innerTo: number;
}

function resolveWrapper(
  state: EditorState,
  node: SyntaxNode,
  wrappers: readonly InlineWrapperSpec[],
): ResolvedWrapper | null {
  const spec = wrappers.find((w) => w.nodeName === node.name);
  if (!spec) return null;
  const extraTrailing = spec.getExtraTrailingLength?.(state, node.to) ?? 0;
  return {
    node,
    from: node.from,
    to: node.to,
    fullTo: node.to + extraTrailing,
    innerFrom: node.from + spec.openLen,
    innerTo: node.to - spec.closeLen,
  };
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

  return EditorState.transactionFilter.of((tr: Transaction) => {
    if (!tr.docChanged) return tr;
    if (tr.startState.field(editorModeField) !== "pure") return tr;
    if (tr.annotation(formatCommandAnnotation) || tr.annotation(externalValueAnnotation)) {
      return tr;
    }

    // Do not interfere with undo/redo or IME composition
    if (tr.isUserEvent("undo") || tr.isUserEvent("redo") || tr.isUserEvent("input.type.compose")) {
      return tr;
    }

    const prevState = tr.startState;

    // ── 1 & 2 & 3: Delete / Cut / Replace Healing ───────────────────────
    if (
      tr.isUserEvent("delete.backward") ||
      tr.isUserEvent("delete.forward") ||
      tr.isUserEvent("delete.selection") ||
      tr.isUserEvent("delete.cut")
    ) {
      const tree = treeForEdit(tr);
      if (!tree) return tr;
      const sel = prevState.selection.main;

      // 1) Block-start Backspace: cursor right after `# `, `> `, `- `, `1. `, `- [ ] `
      if (sel.empty && tr.isUserEvent("delete.backward") && !isInsideCode(tree, sel.from)) {
        const line = prevState.doc.lineAt(sel.from);
        const match = BLOCK_PREFIX_RE.exec(line.text);
        if (match && match[0]) {
          const prefixEnd = line.from + match[0].length;
          if (sel.from === prefixEnd) {
            return {
              changes: { from: line.from, to: prefixEnd, insert: "" },
              selection: { anchor: line.from },
              annotations: formatCommandAnnotation.of(true),
            };
          }
        }
      }

      // 2 & 3) Empty-inline cleanup & cross-boundary selection healing
      let healed: { from: number; to: number; insert: string; cursor: number } | null = null;

      tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
        if (healed || inserted.length > 0) return;

        let replaceFrom = fromA;
        let replaceTo = toA;
        let prefix = "";
        let suffix = "";
        let touched = false;

        tree.iterate({
          from: Math.max(0, fromA - 4),
          to: Math.min(prevState.doc.length, toA + 16),
          enter(nodeRef) {
            const w = resolveWrapper(prevState, nodeRef.node, inlineWrappers);
            if (!w) return;

            // Skip wrappers completely outside the deletion range
            if (w.fullTo <= fromA || w.from >= toA) return;

            // Case A: Deletion empties the inner content completely
            if (fromA <= w.innerFrom && toA >= w.innerTo && w.innerTo >= w.innerFrom) {
              let targetFrom = w.from;
              let targetTo = w.fullTo;

              // Walk up nested inline wrappers (e.g. `***a***`) if removing this child empties them too
              let parent = w.node.parent;
              while (parent) {
                const pw = resolveWrapper(prevState, parent, inlineWrappers);
                if (!pw) break;
                if (targetFrom <= pw.innerFrom && targetTo >= pw.innerTo) {
                  targetFrom = pw.from;
                  targetTo = pw.fullTo;
                  parent = parent.parent;
                } else {
                  break;
                }
              }

              replaceFrom = Math.min(replaceFrom, targetFrom);
              replaceTo = Math.max(replaceTo, targetTo);
              touched = true;
              return false;
            }

            // Case B: Deletion clips only the opening marker (starts before innerFrom, ends inside inner)
            const clipsOpen = fromA < w.innerFrom && toA > w.from && toA < w.innerTo;
            if (clipsOpen) {
              suffix = prevState.doc.sliceString(toA, w.innerTo);
              replaceFrom = Math.min(replaceFrom, w.from);
              replaceTo = Math.max(replaceTo, w.fullTo);
              touched = true;
              return false;
            }

            // Case C: Deletion clips only the closing marker (starts inside inner, ends at/past close marker)
            const clipsClose = fromA > w.innerFrom && fromA < w.fullTo && toA >= w.innerTo;
            if (clipsClose) {
              prefix = prevState.doc.sliceString(w.innerFrom, fromA);
              replaceFrom = Math.min(replaceFrom, w.from);
              replaceTo = Math.max(replaceTo, w.fullTo);
              touched = true;
              return false;
            }
          },
        });

        if (touched) {
          healed = {
            from: replaceFrom,
            to: replaceTo,
            insert: `${prefix}${suffix}`,
            cursor: replaceFrom + prefix.length,
          };
        }
      });

      if (healed) {
        const result = healed as { from: number; to: number; insert: string; cursor: number };
        return {
          changes: { from: result.from, to: result.to, insert: result.insert },
          selection: { anchor: result.cursor },
          annotations: formatCommandAnnotation.of(true),
        };
      }
    }

    // ── 4: Minimal Escaping on Manual Typing (never on paste / code) ────
    if (tr.isUserEvent("input.type")) {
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
}
