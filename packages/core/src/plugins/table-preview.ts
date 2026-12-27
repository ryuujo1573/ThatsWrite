import { language, syntaxTree } from "@codemirror/language";
import {
  Annotation,
  type EditorState,
  type Range,
  StateEffect,
  StateField,
} from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import type { Parser, SyntaxNode, Tree } from "@lezer/common";
import { t } from "../i18n.js";
import { editorModeField, pointerSelectingField } from "../state/mode-compartment.js";
import { documentSnapshot } from "../markdown/document-snapshot.js";
import { createBlockPreviewField } from "./block-preview.js";
import { bindPreviewActivation, unbindPreviewActivation } from "./preview-activation.js";

interface Cell {
  // The hit area includes padding. Typing replaces only the Markdown content.
  from: number;
  to: number;
  anchor: number;
  head: number;
  content: SyntaxNode | null;
}

/** Lezer omits empty TableCells, but emits every unescaped pipe as a direct child. */
function rowCells(row: SyntaxNode): Cell[] {
  const cells: Cell[] = [];
  let from = row.from;
  let content: SyntaxNode | null = null;
  function finish(to: number) {
    const middle = Math.floor((from + to) / 2);
    cells.push({ from, to, anchor: content?.from ?? middle, head: content?.to ?? middle, content });
  }
  for (let token = row.firstChild; token; token = token.nextSibling) {
    if (token.name === "TableCell") {
      if (content) return [];
      content = token;
    } else if (token.name === "TableDelimiter") {
      if (content || from !== row.from) finish(token.from);
      from = token.to;
      content = null;
    } else {
      return [];
    }
  }
  // A plain line after a one-column table could just be the next paragraph.
  if (from === row.from) return [];
  if (content) finish(row.to);
  return cells;
}

interface Grid {
  from: number;
  rows: Cell[][];
}

// Selection-only transactions reuse the immutable tree. Validate the whole
// table once, then look at just the active row for subsequent keystrokes.
const grids = new WeakMap<Tree, Map<number, Grid>>();

export function readGrid(tree: Tree, table: SyntaxNode): Grid | null {
  const tables = grids.get(tree) ?? new Map<number, Grid>();
  const cached = tables.get(table.from);
  if (cached) return cached;
  const header = table.firstChild;
  const alignment = header?.nextSibling;
  if (header?.name !== "TableHeader" || alignment?.name !== "TableDelimiter") return null;
  const titles = rowCells(header);
  if (!titles.length) return null;
  const rows = [titles];
  for (let row = alignment.nextSibling; row; row = row.nextSibling) {
    if (row.name !== "TableRow") return null;
    const cells = rowCells(row);
    if (cells.length !== titles.length) return null;
    rows.push(cells);
  }
  const grid = { from: table.from, rows };
  tables.set(table.from, grid);
  grids.set(tree, tables);
  return grid;
}

export function locate(state: EditorState, tree: Tree, includeRule = false) {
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
  if (offset === 1 && (!includeRule || !range.empty)) return null;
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
  return {
    cell,
    row,
    column,
    rows: grid.rows,
    columns: cells.length,
    table,
    first,
    alignment: offset === 1,
  };
}

type Alignment = "start" | "left" | "center" | "right";

function alignments(rule: string): Alignment[] | null {
  const columns = rule
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((s) => s.trim());
  if (columns.length < 2 || columns.some((s) => !/^:?-+:?$/.test(s))) return null;
  return columns.map((s) => {
    if (!s.endsWith(":")) return s.startsWith(":") ? "left" : "start";
    return s.startsWith(":") ? "center" : "right";
  });
}

const inlineTags = new Map([
  ["StrongEmphasis", { tag: "strong", marker: "EmphasisMark" }],
  ["Emphasis", { tag: "em", marker: "EmphasisMark" }],
  ["Strikethrough", { tag: "del", marker: "StrikethroughMark" }],
  ["InlineCode", { tag: "code", marker: "CodeMark" }],
]);

// Only create named, inert elements. Unsupported syntax (including links,
// images, entities and raw HTML) remains visible as its complete literal text.
function appendInline(
  parent: HTMLElement,
  node: SyntaxNode,
  text: (from: number, to: number) => string,
  depth = 0,
) {
  let pos = node.from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from > pos) parent.append(text(pos, child.from));
    pos = child.to;
    const name = child.name;
    if (name === "Escape") {
      parent.append(text(child.from + 1, child.to));
      continue;
    }
    if (depth && (name === "EmphasisMark" || name === "StrikethroughMark")) continue;
    const spec = inlineTags.get(name);
    const open = child.firstChild;
    const close = child.lastChild;
    if (
      !spec ||
      open?.name !== spec.marker ||
      close?.name !== spec.marker ||
      open.to > close.from ||
      depth >= 32
    ) {
      parent.append(text(child.from, child.to));
      continue;
    }
    const element = parent.ownerDocument.createElement(spec.tag);
    if (spec.tag === "code") {
      element.textContent = text(open.to, close.from).replaceAll("\\|", "|");
    } else {
      appendInline(element, child, text, depth + 1);
    }
    parent.appendChild(element);
  }
  if (pos < node.to) parent.append(text(pos, node.to));
}

function makeEditable(view: EditorView, block: HTMLElement, scroll: HTMLElement) {
  const button = block.ownerDocument.createElement("button");
  button.type = "button";
  button.className = "tw-table-edit";
  button.textContent = t("编辑表格");
  block.appendChild(button);
  bindPreviewActivation(view, block, scroll, (element, touch) => {
    const { state } = view;
    if (
      view.contentDOM.querySelector(".tw-table-input[data-composing]") ||
      element.closest("input")
    )
      return;
    const cell = element === button ? null : element.closest<HTMLTableCellElement>("td, th");
    if (element !== button && (!cell || !scroll.contains(cell))) return;
    // CM may have retained this DOM across an edit before the table. Resolve
    // against the current document, never against offsets captured at mount.
    const from = view.posAtDOM(block);
    const { tree } = documentSnapshot(state);
    const table = tree.topNode.childAfter(from);
    if (table?.name !== "Table" || state.doc.lineAt(table.from).from !== from) return;
    const row = cell?.closest("tr")?.rowIndex ?? 0;
    const target = readGrid(tree, table)?.rows[row]?.[cell?.cellIndex ?? 0];
    if (!target) return;
    const { anchor, head } = target;
    // Tapping puts the caret after the content, before any padding or delimiter.
    return touch ? { anchor: head } : { anchor, head };
  });
}

class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly grid: Grid,
    readonly align: Alignment[],
    readonly readOnly: boolean,
    readonly parser: Parser | undefined,
    readonly active?: { row: number; column: number },
  ) {
    super();
  }

  override eq(other: TableWidget) {
    return (
      this.source === other.source &&
      this.readOnly === other.readOnly &&
      this.parser === other.parser &&
      this.active?.row === other.active?.row &&
      this.active?.column === other.active?.column
    );
  }

  override toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const block = doc.createElement("div");
    const scroll = block.appendChild(doc.createElement("div"));
    scroll.className = "tw-table-scroll";
    const table = scroll.appendChild(doc.createElement("table"));
    table.createTHead();
    table.createTBody();
    this.render(block, view);
    if (!this.readOnly) makeEditable(view, block, scroll);
    return block;
  }

  override updateDOM(block: HTMLElement, view: EditorView, previous: this) {
    if (
      previous.readOnly !== this.readOnly ||
      previous.parser !== this.parser ||
      block.querySelector(".tw-table-input[data-composing=obsolete]")
    )
      return false;
    this.render(block, view, previous);
    return true;
  }

  private render(block: HTMLElement, view: EditorView, previous?: TableWidget) {
    if (!previous || !!this.active !== !!previous.active)
      block.className = this.active ? "tw-table-grid" : "tw-table-grid tw-table-preview";
    const table = block.querySelector("table")!;
    const doc = block.ownerDocument;
    if (previous?.align.length !== this.align.length)
      table.style.setProperty("--tw-table-columns", String(this.align.length));
    const text = (from: number, to: number) =>
      this.source.slice(from - this.grid.from, to - this.grid.from);
    while (table.rows.length > this.grid.rows.length) table.deleteRow(-1);
    this.grid.rows.forEach((cells, index) => {
      const row = table.rows[index] ?? (index ? table.tBodies[0]! : table.tHead!).insertRow();
      while (row.cells.length > cells.length) row.deleteCell(-1);
      cells.forEach((cell, column) => {
        const element =
          row.cells[column] ?? row.appendChild(doc.createElement(index ? "td" : "th"));
        if (element.dataset.align !== this.align[column])
          element.dataset.align = this.align[column]!;
        if (!index && !element.scope) element.scope = "col";
        const editing = index === this.active?.row && column === this.active.column;
        const prior = previous?.grid.rows[index]?.[column];
        const wasEditing = index === previous?.active?.row && column === previous.active.column;
        if (editing) {
          // Keep the exact native control mounted through composition and history.
          if (wasEditing) return;
          const input = doc.createElement("input");
          input.type = "text";
          input.className = "tw-table-input";
          input.setAttribute(
            "aria-label",
            t("第 {row} 行第 {column} 列", { row: index + 1, column: column + 1 }),
          );
          input.enterKeyHint = "next";
          input.autocomplete = "off";
          input.spellcheck = false;
          // The preview gesture recognizer must not cancel native selection.
          for (const name of ["mousedown", "click"])
            input.addEventListener(name, (e) => e.stopPropagation());
          element.classList.add("tw-table-active-cell");
          element.replaceChildren(input);
          syncInput(view, input);
          return;
        }
        if (
          !wasEditing &&
          prior &&
          previous &&
          previous.source.slice(
            prior.anchor - previous.grid.from,
            prior.head - previous.grid.from,
          ) === text(cell.anchor, cell.head)
        )
          return;
        element.classList.remove("tw-table-active-cell");
        element.replaceChildren();
        if (cell.content) appendInline(element, cell.content, text);
      });
    });
  }

  override destroy(dom: HTMLElement) {
    unbindPreviewActivation(dom);
  }
}

function widgetFor(
  state: EditorState,
  tree: Tree,
  table: SyntaxNode,
  active?: { row: number; column: number },
) {
  const { doc } = state;
  const grid = readGrid(tree, table);
  const rule = table.getChild("TableDelimiter");
  if (!grid || !rule || doc.lineAt(table.to).to !== table.to) return null;
  const align = alignments(doc.sliceString(rule.from, rule.to));
  if (!align || grid.rows[0]?.length !== align.length) return null;
  const first = doc.lineAt(table.from);
  if (doc.lineAt(table.to).number - first.number !== grid.rows.length) return null;
  return new TableWidget(
    doc.sliceString(table.from, table.to),
    grid,
    align,
    state.readOnly || !state.facet(EditorView.editable),
    state.facet(language)?.parser,
    active,
  );
}

function collectBlocks(state: EditorState): DecorationSet {
  const { doc } = state;
  const tree = syntaxTree(state);
  const blocks: Range<Decoration>[] = [];
  for (let table = tree.topNode.firstChild; table; table = table.nextSibling) {
    if (table.name !== "Table" || (table.to === tree.length && tree.length < doc.length)) continue;
    const widget = widgetFor(state, tree, table);
    if (!widget) continue;
    const first = doc.lineAt(table.from);
    blocks.push(Decoration.replace({ widget, block: true }).range(first.from, table.to));
  }
  return Decoration.set(blocks);
}

export const tablePreviewField = createBlockPreviewField(collectBlocks);

// Positions only. The value and both selection endpoints always come from CM.
export const dismissCell = StateEffect.define<null>();
export const inputSpan = Annotation.define<{ from: number; to: number }>();

function activeTable(state: EditorState, span?: { from: number; to: number }, dismissed = false) {
  if (
    state.field(editorModeField) === "source" ||
    state.readOnly ||
    !state.facet(EditorView.editable) ||
    state.selection.ranges.length !== 1
  )
    return null;
  const tree = syntaxTree(state);
  const current = locate(state, tree, true);
  if (!current) return null;
  const { cell, row, column, table, first } = current;
  // A Source caret on the alignment rule has no editable counterpart.
  // Preserve the exact selection, showing the table and its edit button.
  const paused = dismissed || current.alignment;
  const widget = widgetFor(state, tree, table, paused ? undefined : { row, column });
  if (!widget) return null;
  const { from, to } = state.selection.main;
  const exterior = from < cell.from || to > cell.to;
  // Newly typed whitespace still belongs to the editing range even though
  // Lezer trims it. Never include padding outside the current cell.
  const keep =
    span &&
    span.from >= cell.from &&
    span.to <= cell.to &&
    (!cell.content ||
      (span.from <= cell.anchor &&
        (span.to >= cell.head ||
          (span.to + 1 === cell.head && state.sliceDoc(span.to, cell.head) === " "))));
  return {
    paused,
    tableStart: first.from,
    from: keep ? span.from : exterior ? cell.anchor : Math.min(from, cell.anchor),
    to: keep ? span.to : exterior ? cell.head : Math.max(to, cell.head),
    cell,
    row,
    column,
    decorations: Decoration.set(
      Decoration.replace({ widget, block: true }).range(first.from, table.to),
    ),
  };
}

// The shared field continues to handle inactive tables, read-only, cross-block
// selection and drag freeze. Only replace its open block for one editable cell.
export const activeTableField = StateField.define<ReturnType<typeof activeTable>>({
  create: (state) => activeTable(state),
  update(value, tr) {
    const { state, startState } = tr;
    if (state.field(pointerSelectingField)) return value;
    if (tr.effects.some((effect) => effect.is(dismissCell)))
      return activeTable(state, undefined, true);
    const reset =
      tr.docChanged ||
      tr.reconfigured ||
      state.field(editorModeField) !== startState.field(editorModeField) ||
      syntaxTree(state) !== syntaxTree(startState) ||
      startState.field(pointerSelectingField);
    if (
      !reset &&
      (!tr.selection ||
        (value &&
          !value.paused &&
          state.selection.ranges.length === 1 &&
          state.selection.main.from >= value.from &&
          state.selection.main.to <= value.to))
    )
      return value;
    return activeTable(
      state,
      tr.annotation(inputSpan) ?? (tr.docChanged ? undefined : (value ?? undefined)),
    );
  },
  provide: (field) =>
    EditorView.decorations.from(field, (value) => value?.decorations ?? Decoration.none),
});

export function syncInput(view: EditorView, input: HTMLInputElement) {
  const active = view.state.field(activeTableField, false);
  if (!active || input.hasAttribute("data-composing")) return;
  const text = view.state.sliceDoc(active.from, active.to);
  if (input.value !== text) input.value = text;
  const { anchor, head } = view.state.selection.main;
  const clamp = (pos: number) => Math.max(0, Math.min(text.length, pos - active.from));
  const start = clamp(Math.min(anchor, head));
  const end = clamp(Math.max(anchor, head));
  const backward = head < anchor;
  if (
    input.selectionStart !== start ||
    input.selectionEnd !== end ||
    (start !== end && (input.selectionDirection === "backward") !== backward)
  ) {
    input.setSelectionRange(start, end, backward ? "backward" : "forward");
  }
}
