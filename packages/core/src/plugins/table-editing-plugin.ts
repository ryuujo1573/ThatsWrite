import { isolateHistory, temporarilySetTabFocusMode } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { type EditorState, Facet, type Text } from "@codemirror/state";
import { Decoration, EditorView, keymap } from "@codemirror/view";
import { t } from "../i18n.js";
import { preservesBlockNeighbors } from "../markdown/block-boundaries.js";
import { documentSnapshot } from "../markdown/document-snapshot.js";
import {
  editorModeField,
  formatCommandAnnotation,
  pointerSelectingField,
} from "../state/mode-compartment.js";
import type { ThatsWritePlugin } from "../types.js";
import { tableCellEditor } from "./table-cell-editor.js";
import { createTableControls } from "./table-controls.js";
import { activeTableField, dismissCell, locate, tablePreviewField } from "./table-preview.js";

export const TABLE_EDITING_PLUGIN_NAME = "table-editing";

const enabled = Facet.define<boolean, boolean>({ combine: (values) => values.includes(true) });
const activeCell = Decoration.mark({ class: "tw-table-active-cell" });

function canEdit(view: EditorView): boolean {
  const { state } = view;
  return (
    state.facet(enabled) &&
    !state.readOnly &&
    state.facet(EditorView.editable) &&
    !view.compositionStarted &&
    !view.composing &&
    state.selection.ranges.length === 1
  );
}

function emptyRow(columns: number): string {
  // An all-empty row needs BOTH outer pipes, even under a pipe-less header.
  return "|" + "  |".repeat(columns);
}

function appendAtBoundary(view: EditorView, from: number, insert: string, anchor: number) {
  const change = view.state.update({
    changes: { from, insert },
    selection: { anchor },
    annotations: [formatCommandAnnotation.of(true), isolateHistory.of("full")],
    scrollIntoView: true,
  });
  if (!change.docChanged) return false;
  view.dispatch(change);
  return true;
}

function isTableKey(event: KeyboardEvent) {
  return (
    !event.altKey && !event.metaKey && !event.ctrlKey && !event.isComposing && event.keyCode !== 229
  );
}

function editableCell(view: EditorView) {
  const { state } = view;
  if (!canEdit(view) || state.field(editorModeField) === "source") return null;
  const line = state.doc.lineAt(state.selection.main.from);
  // Every supported row has a pipe. Avoid parsing prose on Tab, but never
  // mistake a viewport cutoff for the last row of a potential table.
  if (!line.text.includes("|")) return null;
  return locate(state, documentSnapshot(state).tree);
}

function moveCell(view: EditorView, backwards: boolean, current = editableCell(view)): boolean {
  if (!current) return false;
  const { row, column, rows, columns, table, first } = current;
  const step = backwards ? -1 : 1;
  const target = rows[row]?.[column + step] ?? rows[row + step]?.[backwards ? columns - 1 : 0];
  if (target) {
    const { anchor, head } = target;
    view.dispatch({ selection: { anchor, head }, scrollIntoView: true });
    return true;
  }
  if (backwards) return false;

  const indent = view.state.doc.sliceString(first.from, table.from);
  const prefix = "\n" + indent;
  return appendAtBoundary(view, table.to, prefix + emptyRow(columns), table.to + prefix.length + 2);
}

// GFM accepts plain text as another table row. Keep one blank line on
// either side of the typing line, unless the document ends there.
function planTableExit(doc: Text, end: number) {
  const lastRow = doc.lineAt(end);
  if (lastRow.to !== end) return null;
  if (lastRow.number === doc.lines) return { from: end, insert: "\n\n", anchor: end + 2 };

  const blank = /^[ \t]*$/;
  const separator = doc.line(lastRow.number + 1);
  if (!blank.test(separator.text)) {
    return { from: end, insert: "\n\n\n", anchor: end + 2 };
  }
  if (separator.number === doc.lines) {
    return { from: separator.to, insert: "\n", anchor: separator.to + 1 };
  }

  const target = doc.line(separator.number + 1);
  if (!blank.test(target.text)) {
    return { from: target.from, insert: "\n\n", anchor: target.from };
  }
  // Start before any existing whitespace to avoid creating indented code.
  const needsSeparator = target.number < doc.lines && !blank.test(doc.line(target.number + 1).text);
  return { from: target.to, insert: needsSeparator ? "\n" : "", anchor: target.from };
}

function controlState(state: EditorState) {
  if (
    state.readOnly ||
    !state.facet(EditorView.editable) ||
    state.field(editorModeField) === "source" ||
    state.selection.ranges.length !== 1
  )
    return null;
  // Panel updates run on typing. Use the incremental tree and wait for CM to
  // finish the block rather than taking a full document snapshot on each edit.
  const current = locate(state, syntaxTree(state));
  if (!current) return null;
  const { row, column, rows, columns, table } = current;
  const exit = planTableExit(state.doc, table.to);
  if (!exit) return null;
  return {
    first: row === 0 && column === 0,
    last: row === rows.length - 1 && column === columns - 1,
    needsParagraph: !!exit.insert,
  };
}

function navigate(view: EditorView, key: string, shift: boolean) {
  const current = editableCell(view);
  if (!current) return false;
  if (key === "Tab") return moveCell(view, shift, current);
  const { row, column, rows, columns, table, first } = current;
  if (key === "Escape") {
    const exit = planTableExit(view.state.doc, table.to);
    if (exit && !exit.insert) return exitTable(view, table.to, false);
    // Escape never consumes a separator or changes Markdown. Leave focus
    // on the table button so the next Tab can leave this widget.
    const button = view.contentDOM
      .querySelector(".tw-table-input")
      ?.closest(".tw-table-grid")
      ?.querySelector<HTMLButtonElement>(".tw-table-edit");
    view.dispatch({ effects: dismissCell.of(null) });
    button?.focus({ preventScroll: true });
    return true;
  }
  if (key === "exit") return exitTable(view, table.to);
  const target = rows[row + (shift ? -1 : 1)]?.[column];
  if (target) {
    view.dispatch({
      selection: { anchor: target.anchor, head: target.head },
      scrollIntoView: true,
    });
    return true;
  }
  if (shift || key !== "Enter") return false;
  const prefix = "\n" + view.state.doc.sliceString(first.from, table.from);
  return appendAtBoundary(
    view,
    table.to,
    prefix + emptyRow(columns),
    table.to + prefix.length + 2 + 3 * column,
  );
}

function exitTable(view: EditorView, end: number, needsParagraph?: boolean) {
  const exit = planTableExit(view.state.doc, end);
  if (!exit || (needsParagraph !== undefined && !!exit.insert !== needsParagraph)) return false;
  const { from, insert, anchor } = exit;
  if (insert) return appendAtBoundary(view, from, insert, anchor);
  view.dispatch({ selection: { anchor }, scrollIntoView: true });
  return true;
}

const cellEditor = tableCellEditor(navigate);

const tableControls = createTableControls(controlState, (view, action) => {
  if (view.state.field(pointerSelectingField, false)) return false;
  const current = editableCell(view);
  if (!current) return false;
  const { row, column, rows, columns, table } = current;
  if (action === "previous") return moveCell(view, true, current);
  if (action === "next" || action === "append") {
    // An old "next" activation must never silently become an append.
    const last = row === rows.length - 1 && column === columns - 1;
    return last === (action === "append") && moveCell(view, false, current);
  }
  return exitTable(view, table.to, action === "paragraph");
});

/** Insert at the caret or replace exactly the selected text, with blank block separators. */
export function insertTable(view: EditorView): boolean {
  if (!canEdit(view)) return false;
  const { state } = view;
  const { doc, selection } = state;
  const { from, to } = selection.main;
  const { tree } = documentSnapshot(state);
  let unsafe = false;
  tree.iterate({
    from,
    to,
    enter(node) {
      if (node.name === "Document" || node.name === "Paragraph") return;
      // Do not cut through inline formatting or split an existing structured block.
      if (
        node.name === "Table" ||
        node.name === "FencedCode" ||
        node.name === "CodeBlock" ||
        (node.from < from && node.to > from) ||
        (node.from < to && node.to > to)
      ) {
        unsafe = true;
      }
      return false;
    },
  });
  if (unsafe) return false;

  const before = doc.sliceString(Math.max(0, from - 2), from);
  const after = doc.sliceString(to, to + 2);
  const prefix = /^\n*$/.test(before) ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  let suffix = "";
  if (from === doc.length && before.endsWith("\n")) suffix = "\n";
  else if (!/^\n*$/.test(after)) suffix = after.startsWith("\n") ? "\n" : "\n\n";
  const field = t("字段");
  const table = `| ${field} | ${t("说明")} |\n| --- | --- |\n` + emptyRow(2);
  const start = from + prefix.length;
  const anchor = start + table.indexOf(field);
  const tr = state.update({
    changes: { from, to, insert: prefix + table + suffix },
    selection: { anchor, head: anchor + field.length },
    annotations: [formatCommandAnnotation.of(true), isolateHistory.of("full")],
    scrollIntoView: true,
  });
  // HTML blocks and other surrounding syntax may swallow a would-be table.
  const end = start + table.length;
  const block = documentSnapshot(tr.state).tree.topNode.childBefore(end);
  if (block?.name !== "Table" || block.from !== start || block.to !== end) return false;
  if (!preservesBlockNeighbors(tree.topNode, block, selection.main)) return false;
  view.dispatch(tr);
  return true;
}

export function tableEditingPlugin(): ThatsWritePlugin {
  return {
    name: TABLE_EDITING_PLUGIN_NAME,
    cmExtensions: [
      enabled.of(true),
      tablePreviewField,
      activeTableField,
      cellEditor,
      tableControls,
      // simplifySelection consumes Escape before CM's fallback can enable
      // Tab focus mode. Observe the selection first and let CM collapse it.
      EditorView.domEventObservers({
        keydown(event, view) {
          if (
            event.target === view.contentDOM &&
            event.key === "Escape" &&
            !event.shiftKey &&
            isTableKey(event) &&
            !view.state.selection.main.empty &&
            editableCell(view)
          ) {
            temporarilySetTabFocusMode(view);
          }
        },
      }),
      keymap.of([
        {
          any(view, event) {
            // Native controls inside a widget have their own focus order.
            if (event.target && event.target !== view.contentDOM) return false;
            if (event.key !== "Tab" || !isTableKey(event)) return false;
            return moveCell(view, event.shiftKey);
          },
        },
      ]),
    ],
    decorateNode(node, ctx) {
      // The default Image decoration creates an <img>. Keep external resources
      // literal in editable table source as well as in rendered previews.
      if (ctx.mode !== "source" && (node.name === "Image" || node.name === "Link")) {
        for (let parent = node.node.parent; parent; parent = parent.parent) {
          if (parent.name === "TableCell") return false;
        }
      }
      if (node.name !== "TableHeader" && node.name !== "TableRow") return;
      const { state } = ctx.view;
      const range = state.selection.main;
      if (
        ctx.mode === "source" ||
        ctx.readOnly ||
        state.selection.ranges.length !== 1 ||
        range.to > node.to ||
        range.from < state.doc.lineAt(node.from).from
      )
        return;
      const cell = locate(state, syntaxTree(state))?.cell;
      if (cell && cell.from < cell.to) ctx.addDecoration(activeCell.range(cell.from, cell.to));
    },
  };
}
