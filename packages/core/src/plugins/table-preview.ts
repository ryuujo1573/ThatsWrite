import { language, syntaxTree } from "@codemirror/language";
import type { EditorState, Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import type { Parser, SyntaxNode, Tree } from "@lezer/common";
import { documentSnapshot } from "../markdown/document-snapshot.js";
import { createBlockPreviewField } from "./block-preview.js";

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

type Alignment = "left" | "center" | "right";

function alignments(rule: string): Alignment[] | null {
  const columns = rule
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((s) => s.trim());
  if (columns.length < 2 || columns.some((s) => !/^:?-+:?$/.test(s))) return null;
  return columns.map((s) => {
    if (!s.endsWith(":")) return "left";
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

function makeEditable(view: EditorView, block: HTMLElement) {
  const button = block.ownerDocument.createElement("button");
  button.type = "button";
  button.className = "tw-table-edit";
  button.textContent = "编辑表格";
  block.appendChild(button);
  // Keep the browser from moving CM's selection to the widget boundary
  // (and removing the widget) before the click can identify its target.
  block.addEventListener("mousedown", (event) => {
    if (event.button === 0 && (event.target as Element).closest("td, th")) event.preventDefault();
  });
  block.addEventListener("click", (event) => {
    const { state } = view;
    if (state.readOnly || view.compositionStarted || !view.contentDOM.contains(block)) return;
    const cell = (event.target as Element).closest<HTMLTableCellElement>("td, th");
    if (!cell && event.target !== button) return;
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
    view.dispatch({ selection: { anchor, head }, scrollIntoView: true });
    view.focus();
  });
}

class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly grid: Grid,
    readonly align: Alignment[],
    readonly readOnly: boolean,
    readonly parser: Parser | undefined,
  ) {
    super();
  }

  override eq(other: TableWidget) {
    return (
      this.source === other.source &&
      this.readOnly === other.readOnly &&
      this.parser === other.parser
    );
  }

  override toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const block = doc.createElement("div");
    block.className = "tw-table-preview";
    const scroll = block.appendChild(doc.createElement("div"));
    scroll.className = "tw-table-scroll";
    const table = scroll.appendChild(doc.createElement("table"));
    const header = table.createTHead();
    const body = table.createTBody();
    const text = (from: number, to: number) =>
      this.source.slice(from - this.grid.from, to - this.grid.from);
    this.grid.rows.forEach((cells, index) => {
      const row = (index ? body : header).insertRow();
      cells.forEach((cell, column) => {
        const element = row.appendChild(doc.createElement(index ? "td" : "th"));
        element.dataset.align = this.align[column]!;
        if (!index) element.scope = "col";
        if (cell.content) appendInline(element, cell.content, text);
      });
    });
    if (!this.readOnly) makeEditable(view, block);
    return block;
  }
}

function collectBlocks(state: EditorState): DecorationSet {
  const { doc } = state;
  const tree = syntaxTree(state);
  const blocks: Range<Decoration>[] = [];
  for (let table = tree.topNode.firstChild; table; table = table.nextSibling) {
    if (table.name !== "Table" || (table.to === tree.length && tree.length < doc.length)) continue;
    const grid = readGrid(tree, table);
    const rule = table.getChild("TableDelimiter");
    if (!grid || !rule || doc.lineAt(table.to).to !== table.to) continue;
    const align = alignments(doc.sliceString(rule.from, rule.to));
    if (!align || grid.rows[0]?.length !== align.length) continue;
    const first = doc.lineAt(table.from);
    if (doc.lineAt(table.to).number - first.number !== grid.rows.length) continue;
    const widget = new TableWidget(
      doc.sliceString(table.from, table.to),
      grid,
      align,
      state.readOnly,
      state.facet(language)?.parser,
    );
    blocks.push(Decoration.replace({ widget, block: true }).range(first.from, table.to));
  }
  return Decoration.set(blocks);
}

export const tablePreviewField = createBlockPreviewField(collectBlocks);
