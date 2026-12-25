import { invertedEffects, isolateHistory, temporarilySetTabFocusMode } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  type ChangeDesc,
  EditorSelection,
  type EditorState,
  Facet,
  StateEffect,
  type Text,
  Transaction,
} from "@codemirror/state";
import { Decoration, EditorView, keymap } from "@codemirror/view";
import type { Tree } from "@lezer/common";
import { preservesBlockNeighbors } from "../markdown/block-boundaries.js";
import { documentSnapshot } from "../markdown/document-snapshot.js";
import {
  editorModeField,
  formatCommandAnnotation,
  pointerSelectingField,
} from "../state/mode-compartment.js";
import type { ThatsWritePlugin } from "../types.js";
import { createTableControls } from "./table-controls.js";
import { readGrid, tablePreviewField } from "./table-preview.js";

export const TABLE_EDITING_PLUGIN_NAME = "table-editing";

const enabled = Facet.define<boolean, boolean>({ combine: (values) => values.includes(true) });
const activeCell = Decoration.mark({ class: "tw-table-active-cell" });

function locate(state: EditorState, tree: Tree) {
  const { doc, selection } = state;
  const range = selection.main;
  const line = doc.lineAt(range.from);
  if (range.to > line.to) return null;
  // Never descend into a fenced example or synthesize list/quote prefixes.
  const table = tree.topNode.childBefore(line.to);
  if (table?.name !== "Table" || table.to < line.to) return null;
  if (table.to === tree.length && table.to < doc.length) return null;
  const first = doc.lineAt(table.from);
  const offset = line.number - first.number;
  if (offset === 1) return null; // alignment line
  const grid = readGrid(tree, table);
  if (!grid) return null;
  const row = offset === 0 ? 0 : offset - 1;
  const cells = grid.rows[row];
  if (!cells) return null;
  // Home/End may place a caret just outside an optional outer pipe.
  let column = cells.findIndex((cell) => range.from >= cell.from && range.to <= cell.to);
  if (range.empty && column < 0) column = range.from < cells[0]!.from ? 0 : cells.length - 1;
  const cell = cells[column];
  if (!cell) return null;
  return { cell, row, column, rows: grid.rows, columns: cells.length, table, first };
}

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

// When CM inverts a history event again, it can only map a selection through
// the edit. A caret inside the inserted text cannot map back to a selected
// cell. Carry both endpoints with the event, including across further inversions.
const boundarySelection = StateEffect.define<{
  start: EditorSelection;
  target: EditorSelection;
  changes: ChangeDesc;
}>({
  map({ start, target, changes }, mapping) {
    // A non-history edit maps the two sides in different document coordinates.
    const mapped = changes.mapDesc(mapping);
    if (mapped.empty) return undefined;
    return {
      start: start.map(mapping),
      target: target.map(mapping.mapDesc(changes, true)),
      changes: mapped,
    };
  },
});

function invertBoundary(tr: Transaction) {
  for (const effect of tr.effects) {
    if (effect.is(boundarySelection)) {
      const { start, target } = effect.value;
      return [
        boundarySelection.of({ start: target, target: start, changes: tr.changes.invertedDesc }),
      ];
    }
  }
  return [];
}

const boundaryHistory = [
  invertedEffects.of(invertBoundary),
  // Native undo/redo bypass transaction filters. Correct only a mismatched
  // selection, never the document or the history stacks.
  EditorView.updateListener.of(({ view, state, transactions }) => {
    const tr = transactions.at(-1);
    if (!tr || view.state !== state || !(tr.isUserEvent("undo") || tr.isUserEvent("redo"))) return;
    for (const effect of tr.effects) {
      if (!effect.is(boundarySelection) || state.selection.eq(effect.value.target)) continue;
      view.dispatch({
        selection: effect.value.target,
        annotations: Transaction.addToHistory.of(false),
        scrollIntoView: true,
      });
      return;
    }
  }),
];

function appendAtBoundary(view: EditorView, from: number, insert: string, anchor: number) {
  // Install once with the first edit so its history survives removing the
  // table plugin. CM reads invertedEffects from the transaction's start state.
  const setup = view.state.facet(invertedEffects).includes(invertBoundary)
    ? null
    : view.state.update({ effects: StateEffect.appendConfig.of(boundaryHistory) });
  const state = setup?.state ?? view.state;
  const changes = state.changes({ from, insert });
  const target = EditorSelection.single(anchor);
  const change = state.update({
    changes,
    selection: target,
    effects: boundarySelection.of({ start: state.selection, target, changes: changes.desc }),
    annotations: [formatCommandAnnotation.of(true), isolateHistory.of("full")],
    scrollIntoView: true,
  });
  if (!change.docChanged) return false;
  // Seed CM's selection history too, so the first redo lands directly at
  // the target without needing a corrective selection update.
  const post = change.state.update({ selection: change.newSelection });
  view.dispatch(setup ? [setup, change, post] : [change, post]);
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
  const exit = planTableExit(view.state.doc, table.to);
  if (!exit || !!exit.insert !== (action === "paragraph")) return false;
  const { from, insert, anchor } = exit;
  if (insert) return appendAtBoundary(view, from, insert, anchor);
  view.dispatch({ selection: { anchor }, scrollIntoView: true });
  return true;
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
  const table = "| 字段 | 说明 |\n| --- | --- |\n" + emptyRow(2);
  const start = from + prefix.length;
  const anchor = start + table.indexOf("字段");
  const tr = state.update({
    changes: { from, to, insert: prefix + table + suffix },
    selection: { anchor, head: anchor + "字段".length },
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
