import type { SelectionRange } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

function matchesNeighbor(node: SyntaxNode | null, root: SyntaxNode, shift: number): boolean {
  if (!node || node.name === "Paragraph") return true;
  const from = node.from + shift;
  const other = root.childAfter(from);
  return other?.name === node.name && other.from === from && other.to === node.to + shift;
}

/**
 * Check a single replacement of the selection by an independent top-level block.
 * Prose may split, but a new line start must not expose a fence or HTML opener.
 * Check the original neighbors too, since a structured block can become prose
 * when a replacement separates it from its indentation.
 */
export function preservesBlockNeighbors(
  before: SyntaxNode,
  inserted: SyntaxNode,
  { from, to }: SelectionRange,
): boolean {
  const after = inserted.parent;
  if (before.name !== "Document" || after?.name !== "Document") return false;
  // Both roots cover the entire document. Only the right side moves.
  const shift = after.to - before.to;
  return (
    matchesNeighbor(inserted.prevSibling, before, 0) &&
    matchesNeighbor(inserted.nextSibling, before, -shift) &&
    matchesNeighbor(before.childBefore(from), after, 0) &&
    matchesNeighbor(before.childAfter(to), after, shift)
  );
}
