import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Range, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import {
  flattenTreeNodes,
  parseTreeBlock,
  type TreeNode,
  type TreeNodeKind,
} from "../markdown/tree-parser.js";
import { editorModeField, setEditorModeEffect } from "../state/mode-compartment.js";
import type { ThatsWritePlugin } from "../types.js";

export const TREE_BLOCK_PLUGIN_NAME = "tree-block";

const TREE_FENCE_OPEN_RE = /^\s*`{3,}\s*tree(?:\s|$)/i;
const TREE_FENCE_CLOSE_RE = /^\s*`{3,}\s*$/;

function getKindGlyph(kind: TreeNodeKind): string {
  switch (kind) {
    case "root":
      return "◈";
    case "folder":
      return "▸";
    case "ellipsis":
      return "⋯";
    case "pair":
      return "•";
    default:
      return "◦";
  }
}

class TreeBlockWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly nodes: readonly TreeNode[],
    readonly blockFrom: number,
    readonly blockTo: number,
    readonly firstBodyPos: number,
    readonly readOnly: boolean,
    readonly isPreview: boolean,
  ) {
    super();
  }

  override eq(other: TreeBlockWidget): boolean {
    return (
      other.source === this.source &&
      other.blockFrom === this.blockFrom &&
      other.blockTo === this.blockTo &&
      other.readOnly === this.readOnly &&
      other.isPreview === this.isPreview
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const container = document.createElement("div");
    container.className = this.isPreview ? "tw-tree-block tw-tree-block-preview" : "tw-tree-block";
    container.dataset.twTree = "true";

    const header = document.createElement("div");
    header.className = "tw-tree-header";

    const badge = document.createElement("span");
    badge.className = "tw-tree-badge";
    badge.textContent = this.isPreview ? "tree 预览" : "tree";
    header.appendChild(badge);

    const enterEdit = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      if (this.readOnly) return;
      const targetPos = Math.min(this.firstBodyPos, view.state.doc.length);
      view.dispatch({ selection: { anchor: targetPos } });
      view.focus();
    };

    if (!this.readOnly && !this.isPreview) {
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "tw-tree-edit-btn";
      editBtn.textContent = "编辑";
      editBtn.setAttribute("aria-label", "编辑 tree 代码块源码");
      editBtn.addEventListener("mousedown", enterEdit);
      editBtn.addEventListener("click", enterEdit);
      header.appendChild(editBtn);
    }

    container.appendChild(header);

    const rows = flattenTreeNodes(this.nodes);
    const hasComments = rows.some((row) => Boolean(row.node.comment));

    const table = document.createElement("table");
    table.className = "tw-tree-table";

    const tbody = document.createElement("tbody");

    for (const row of rows) {
      const tr = document.createElement("tr");
      tr.className = `tw-tree-row tw-tree-kind-${row.node.kind}`;
      if (!this.readOnly && !this.isPreview) {
        tr.addEventListener("click", enterEdit);
      }

      const nameCell = document.createElement("td");
      nameCell.className = "tw-tree-cell-name";

      if (row.prefix) {
        const prefixSpan = document.createElement("span");
        prefixSpan.className = "tw-tree-prefix";
        prefixSpan.setAttribute("aria-hidden", "true");
        prefixSpan.textContent = row.prefix;
        nameCell.appendChild(prefixSpan);
      }

      const iconSpan = document.createElement("span");
      iconSpan.className = "tw-tree-icon";
      iconSpan.setAttribute("aria-hidden", "true");
      iconSpan.textContent = getKindGlyph(row.node.kind);
      nameCell.appendChild(iconSpan);

      const labelSpan = document.createElement("span");
      labelSpan.className = "tw-tree-label";
      labelSpan.textContent = row.node.label;
      nameCell.appendChild(labelSpan);

      if (row.node.value !== undefined) {
        const sepSpan = document.createElement("span");
        sepSpan.className = "tw-tree-sep";
        sepSpan.textContent = ": ";
        nameCell.appendChild(sepSpan);

        const valueSpan = document.createElement("span");
        valueSpan.className = "tw-tree-value";
        valueSpan.textContent = row.node.value;
        nameCell.appendChild(valueSpan);
      }

      tr.appendChild(nameCell);

      if (hasComments) {
        const commentCell = document.createElement("td");
        commentCell.className = "tw-tree-cell-comment";
        commentCell.textContent = row.node.comment ?? "";
        tr.appendChild(commentCell);
      }

      tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    container.appendChild(table);
    return container;
  }

  override ignoreEvent(event: Event): boolean {
    if (this.isPreview) return true;
    return event.type === "mousedown" || event.type === "click";
  }
}

function selectionTouchesBlock(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.empty) {
      if (range.from >= from && range.from <= to) return true;
    } else {
      if (range.from <= to && range.to >= from) return true;
    }
  }
  return false;
}

function buildTreeBlockDecorations(state: EditorState): DecorationSet {
  const mode = state.field(editorModeField);
  if (mode === "source") return Decoration.none;

  const doc = state.doc;
  const readOnly = state.readOnly;
  const decos: Range<Decoration>[] = [];

  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== "FencedCode") return;

      const startLine = doc.lineAt(node.from);
      if (!TREE_FENCE_OPEN_RE.test(startLine.text)) return false;

      const endLine = doc.lineAt(node.to);
      const hasClosingFence = endLine.number > startLine.number && TREE_FENCE_CLOSE_RE.test(endLine.text);
      const bodyStartLine = startLine.number + 1;
      const bodyEndLine = hasClosingFence ? endLine.number - 1 : endLine.number;

      const bodyLines: string[] = [];
      for (let ln = bodyStartLine; ln <= bodyEndLine; ln++) {
        bodyLines.push(doc.line(ln).text);
      }
      const bodySource = bodyLines.join("\n");
      const parsedNodes = parseTreeBlock(bodySource);
      if (parsedNodes.length === 0) return false;

      const firstBodyPos =
        bodyStartLine <= doc.lines ? doc.line(bodyStartLine).from : startLine.to;
      const active = selectionTouchesBlock(state, node.from, node.to);

      if (!active) {
        decos.push(
          Decoration.replace({
            widget: new TreeBlockWidget(
              bodySource,
              parsedNodes,
              node.from,
              node.to,
              firstBodyPos,
              readOnly,
              false,
            ),
            block: true,
          }).range(node.from, node.to),
        );
      } else if (mode === "live") {
        decos.push(
          Decoration.widget({
            widget: new TreeBlockWidget(
              bodySource,
              parsedNodes,
              node.from,
              node.to,
              firstBodyPos,
              true,
              true,
            ),
            block: true,
            side: 1,
          }).range(node.to),
        );
      }

      return false;
    },
  });

  return Decoration.set(decos, true);
}

const treeBlockDecorationField = StateField.define<DecorationSet>({
  create(state) {
    return buildTreeBlockDecorations(state);
  },
  update(decorations, tr) {
    const modeChanged = tr.effects.some((e) => e.is(setEditorModeEffect));
    if (
      tr.docChanged ||
      tr.selection ||
      modeChanged ||
      syntaxTree(tr.startState) !== syntaxTree(tr.state)
    ) {
      return buildTreeBlockDecorations(tr.state);
    }
    return decorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * Built-in non-GFM plugin that renders ` ```tree ` fenced code blocks as
 * structured table-style tree views in Pure Edit and Live Preview modes
 * (using CodeMirror 6 `StateField` block decorations).
 */
export function treeBlockPlugin(): ThatsWritePlugin {
  return {
    name: TREE_BLOCK_PLUGIN_NAME,
    cmExtensions: [treeBlockDecorationField],
  };
}
