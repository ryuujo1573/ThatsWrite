import type { Text } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

/** Use absolute AST ranges with either a complete source string or CM's rope. */
export function getLinkTarget(node: SyntaxNode, source: string | Text) {
  if (node.name !== "Link") return;
  const [open, close, paren] = node.getChildren("LinkMark");
  if (!open || !close || !paren) return;

  // GFM may also emit a URL *inside* the label, e.g. [www.example.org](#intro).
  const url = node.getChildren("URL").find((child) => child.from >= paren.to);
  if (!url) return;
  let href =
    typeof source === "string"
      ? source.slice(url.from, url.to)
      : source.sliceString(url.from, url.to);
  if (href.startsWith("<") && href.endsWith(">")) href = href.slice(1, -1);
  // Markdown backslash escapes apply only to ASCII punctuation. Leave URI
  // percent encoding intact for the consumer (e.g. resolveHeading).
  href = href.replace(/\\([!-/:-@[-\x60{-~])/g, "$1").trim();
  if (!href) return;
  return { href, labelFrom: open.to, labelTo: close.from };
}

/** Extract a direct Markdown link destination. Callers still validate URL safety. */
export function getLinkDestination(node: SyntaxNode, source: string): string | undefined {
  return getLinkTarget(node, source)?.href;
}
