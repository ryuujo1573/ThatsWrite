import { Facet } from "@codemirror/state";
import { Decoration } from "@codemirror/view";
import { HighlightExtension, resolveHighlightColor } from "../markdown/highlight-extension.js";
import type { ThatsWritePlugin } from "../types.js";

export const HIGHLIGHT_PLUGIN_NAME = "highlight";
export const highlightEnabled = Facet.define<boolean, boolean>({
  combine: (values) => values.includes(true),
});

const highlightAttrDeco = Decoration.mark({ class: "tw-highlight-attr" });

/**
 * Built-in plugin enabling 7-color highlighter syntax (`==text==` and `==text=={.color}`):
 * - Lezer Markdown inline grammar with strict 7-color whitelist
 * - Three-mode decorations (hidden marks in Pure, active reveal in Live, tinted marks in Source)
 * - Pure Edit AST self-healing (empty-span cleanup & cross-boundary selection healing) and `=` minimal escaping
 * - FormatState detection for active highlight color
 */
export function highlightPlugin(): ThatsWritePlugin {
  return {
    name: HIGHLIGHT_PLUGIN_NAME,
    cmExtensions: [highlightEnabled.of(true)],
    markdownExtensions: [HighlightExtension],
    decorateNode(node, ctx) {
      const { from, to, name } = node;
      const doc = ctx.view.state.doc;

      if (ctx.mode === "source") {
        if (name === "HighlightMark") {
          ctx.addDecoration(ctx.syntaxMarkDeco.range(from, to));
          return true;
        }
        if (name === "HighlightAttr") {
          ctx.addDecoration(highlightAttrDeco.range(from, to));
          return true;
        }
        return;
      }

      if (name !== "Highlight") return;

      const afterSlice = doc.sliceString(to, Math.min(doc.length, to + 20));
      const { color, attrLength } = resolveHighlightColor(afterSlice);
      const fullTo = to + attrLength;
      const active = ctx.canReveal && ctx.selectionTouchesRange(from, fullTo);

      const marks = node.node.getChildren("HighlightMark");
      const openMark = marks[0];
      const closeMark = marks[marks.length - 1];
      const contentFrom = openMark ? openMark.to : from;
      const contentTo = closeMark && closeMark !== openMark ? closeMark.from : to;

      if (contentTo > contentFrom) {
        ctx.addDecoration(
          Decoration.mark({ class: `tw-highlight tw-highlight-${color}` }).range(
            contentFrom,
            contentTo,
          ),
        );
      }

      if (active) {
        ctx.addDecoration(ctx.activeBackdropDeco.range(from, fullTo));
        if (openMark) ctx.addDecoration(ctx.syntaxMarkDeco.range(openMark.from, openMark.to));
        if (closeMark && closeMark !== openMark) {
          ctx.addDecoration(ctx.syntaxMarkDeco.range(closeMark.from, closeMark.to));
        }
        if (attrLength > 0) {
          ctx.addDecoration(highlightAttrDeco.range(to, fullTo));
        }
      } else {
        if (openMark) ctx.addDecoration(ctx.hiddenMark.range(openMark.from, openMark.to));
        if (closeMark && closeMark !== openMark) {
          ctx.addDecoration(ctx.hiddenMark.range(closeMark.from, closeMark.to));
        }
        if (attrLength > 0) {
          ctx.addDecoration(ctx.hiddenMark.range(to, fullTo));
        }
      }
      return true;
    },
    pureEditInlineWrappers: [
      {
        nodeName: "Highlight",
        openLen: 2,
        closeLen: 2,
        getExtraTrailingLength(state, nodeTo) {
          const after = state.doc.sliceString(nodeTo, Math.min(state.doc.length, nodeTo + 20));
          return resolveHighlightColor(after).attrLength;
        },
      },
    ],
    pureEditEscapeRules: [
      {
        char: "=",
        shouldEscape(beforeInLine) {
          return beforeInLine.endsWith("=") && beforeInLine.slice(0, -1).includes("==");
        },
      },
    ],
    extendFormatState({ state, node, formatState }) {
      if (node.name !== "Highlight") return;
      const afterSlice = state.doc.sliceString(node.to, Math.min(state.doc.length, node.to + 20));
      formatState.highlight = resolveHighlightColor(afterSlice).color;
    },
  };
}
