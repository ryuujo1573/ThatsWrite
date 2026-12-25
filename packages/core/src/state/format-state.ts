import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import {
  EMPTY_FORMAT_STATE,
  type FormatState,
  type HeadingLevel,
  type ThatsWritePlugin,
} from "../types.js";

const HEADING_NODE_TO_LEVEL: Record<string, HeadingLevel> = {
  SetextHeading1: 1,
  SetextHeading2: 2,
  ATXHeading1: 1,
  ATXHeading2: 2,
  ATXHeading3: 3,
  ATXHeading4: 4,
  ATXHeading5: 5,
  ATXHeading6: 6,
};

/**
 * Computes the active formatting state at the primary selection head.
 * Any plugin-specific format flags (such as highlight color) are computed by
 * `plugin.extendFormatState` hooks.
 */
export function computeFormatState(
  state: EditorState,
  plugins: readonly ThatsWritePlugin[] = [],
): FormatState {
  const { from, to } = state.selection.main;
  const result: FormatState = { ...EMPTY_FORMAT_STATE };
  const tree = syntaxTree(state);
  const formatHooks = plugins.filter((p) => typeof p.extendFormatState === "function");

  // Check block-level markers on the current line for instant feedback even on empty lines
  const line = state.doc.lineAt(from);
  const lineText = line.text;
  const headingMatch = /^(#{1,6})\s/.exec(lineText);
  if (headingMatch?.[1]) {
    result.heading = headingMatch[1].length as HeadingLevel;
  }

  if (/^\s*[-*+]\s+\[[ xX]\]\s?/.test(lineText)) {
    result.list = "task";
  } else if (/^\s*[-*+]\s+/.test(lineText)) {
    result.list = "bullet";
  } else if (/^\s*\d+[.)]\s+/.test(lineText)) {
    result.list = "ordered";
  }

  if (/^\s*>/.test(lineText)) {
    result.blockquote = true;
  }

  // Walk syntax tree nodes covering the selection
  tree.iterate({
    from: Math.max(0, from - 1),
    to: Math.min(state.doc.length, to + 1),
    enter(node) {
      const overlaps =
        from === to ? node.from <= from && from <= node.to : node.from < to && node.to > from;
      if (!overlaps) return;

      const headingLevel = HEADING_NODE_TO_LEVEL[node.name];
      if (headingLevel) {
        result.heading = headingLevel;
      }

      switch (node.name) {
        case "Blockquote":
          result.blockquote = true;
          break;
        case "FencedCode":
        case "CodeBlock":
          result.codeBlock = true;
          break;
        case "StrongEmphasis":
          result.bold = true;
          break;
        case "Emphasis":
          result.italic = true;
          break;
        case "Strikethrough":
          result.strikethrough = true;
          break;
        case "InlineCode":
          result.inlineCode = true;
          break;
        case "Link":
          result.link = true;
          break;
        default:
          break;
      }

      for (const plugin of formatHooks) {
        plugin.extendFormatState!({ state, node, formatState: result });
      }
    },
  });

  return result;
}

export function isFormatStateEqual(a: FormatState, b: FormatState): boolean {
  return (
    a.heading === b.heading &&
    a.list === b.list &&
    a.blockquote === b.blockquote &&
    a.codeBlock === b.codeBlock &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.strikethrough === b.strikethrough &&
    a.inlineCode === b.inlineCode &&
    a.link === b.link &&
    a.highlight === b.highlight
  );
}
