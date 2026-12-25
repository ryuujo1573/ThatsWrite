import { tags } from "@lezer/highlight";
import type { DelimiterType, InlineContext, MarkdownConfig } from "@lezer/markdown";
import { isHighlightColor, type HighlightColor } from "../types.js";

const HighlightDelimiter: DelimiterType = {
  resolve: "Highlight",
  mark: "HighlightMark",
};

const ATTR_PATTERN = /^\{\.([a-z]+)\}/;

/**
 * Parses an optional `{.color}` attribute right after a closing `==`.
 * Only colors in the 7-color whitelist are accepted; unknown attributes remain literal text.
 */
export function parseHighlightColorAttr(
  slice: string,
): { color: HighlightColor; length: number } | null {
  const match = ATTR_PATTERN.exec(slice);
  if (!match) return null;
  const candidate = match[1];
  if (!candidate || !isHighlightColor(candidate)) return null;
  return { color: candidate, length: match[0].length };
}

/**
 * Lezer Markdown extension supporting:
 * - Default yellow highlight: `==text==` (also compatible with `==text=={.yellow}`)
 * - 7-color highlights: `==text=={.pink}`, `{.purple}`, `{.cyan}`, `{.red}`, `{.orange}`, `{.gray}`
 *
 * Unknown attribute names (e.g. `==text=={.custom}`) are NOT consumed as `HighlightAttr`;
 * they remain plain text outside the highlight node so arbitrary class injection is impossible.
 */
export const HighlightExtension: MarkdownConfig = {
  defineNodes: [
    { name: "Highlight", style: tags.special(tags.content) },
    { name: "HighlightMark", style: tags.processingInstruction },
    { name: "HighlightAttr", style: tags.attributeName },
  ],
  parseInline: [
    {
      name: "Highlight",
      parse(cx: InlineContext, next: number, pos: number) {
        // 61 is '='; reject `===` runs so triple-equals are never partially parsed as `==`
        if (
          next !== 61 ||
          (pos > cx.offset && cx.char(pos - 1) === 61) ||
          cx.char(pos + 1) !== 61 ||
          cx.char(pos + 2) === 61
        ) {
          return -1;
        }
        return cx.addDelimiter(HighlightDelimiter, pos, pos + 2, true, true);
      },
      after: "Emphasis",
    },
    {
      name: "HighlightAttr",
      parse(cx: InlineContext, next: number, pos: number) {
        // 123 is '{'
        if (next !== 123) return -1;
        // Must immediately follow a `==` closing delimiter
        if (pos < 2 || cx.char(pos - 1) !== 61 || cx.char(pos - 2) !== 61) return -1;
        const rest = cx.slice(pos, Math.min(cx.end, pos + 20));
        const parsed = parseHighlightColorAttr(rest);
        if (!parsed) return -1;
        return cx.addElement(cx.elt("HighlightAttr", pos, pos + parsed.length));
      },
      after: "Highlight",
    },
  ],
};

/**
 * Extracts the resolved highlight color for a Highlight node in a document.
 * Checks if a whitelisted `{.color}` immediately follows the node's `to` offset.
 */
export function resolveHighlightColor(docSliceAfterTo: string): {
  color: HighlightColor;
  attrLength: number;
} {
  const parsed = parseHighlightColorAttr(docSliceAfterTo);
  if (parsed) {
    return { color: parsed.color, attrLength: parsed.length };
  }
  return { color: "yellow", attrLength: 0 };
}
