import { type EditorView, WidgetType } from "@codemirror/view";
import { createFencePreviewField } from "./block-preview.js";
import {
  flattenTreeNodes,
  parseTreeBlock,
  type TreeNode,
  type TreeNodeKind,
} from "../markdown/tree-parser.js";
import type { ThatsWritePlugin } from "../types.js";

export const TREE_BLOCK_PLUGIN_NAME = "tree-block";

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
    readonly readOnly: boolean,
    readonly isPreview: boolean,
  ) {
    super();
  }

  override eq(other: TreeBlockWidget): boolean {
    return (
      other.source === this.source &&
      other.readOnly === this.readOnly &&
      other.isPreview === this.isPreview
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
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
      if (this.readOnly || view.state.readOnly || !view.contentDOM.contains(container)) return;
      const opening = view.state.doc.lineAt(view.posAtDOM(container));
      view.dispatch({ selection: { anchor: opening.to + 1 }, scrollIntoView: true });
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

}

const treeBlockDecorationField = createFencePreviewField("tree", (source, readOnly) => {
  const nodes = parseTreeBlock(source);
  if (!nodes.length) return null;
  return {
    widget: new TreeBlockWidget(source, nodes, readOnly, false),
    livePreview: () => new TreeBlockWidget(source, nodes, true, true),
  };
});

/** Render a top-level tree fence as an editable directory preview. */
export function treeBlockPlugin(): ThatsWritePlugin {
  return {
    name: TREE_BLOCK_PLUGIN_NAME,
    cmExtensions: [treeBlockDecorationField],
  };
}
