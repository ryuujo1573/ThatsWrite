import { isolateHistory } from "@codemirror/commands";
import { countColumn, Facet } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { IterMode, type SyntaxNode } from "@lezer/common";
import { t } from "../i18n.js";
import { documentSnapshot } from "../markdown/document-snapshot.js";
import { formatCommandAnnotation } from "../state/mode-compartment.js";
import type { ThatsWritePlugin } from "../types.js";

export const CALLOUT_PLUGIN_NAME = "callout";
export type CalloutKind = "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION";
export const CALLOUT_LABELS: Record<CalloutKind, string> = {
  get NOTE() {
    return t("说明");
  },
  get TIP() {
    return t("提示");
  },
  get IMPORTANT() {
    return t("重要");
  },
  get WARNING() {
    return t("警告");
  },
  get CAUTION() {
    return t("当心");
  },
};

/** Match one physical line. The caller checks the blockquote's AST ancestry. */
export function parseCalloutHeader(
  line: string,
): { kind: CalloutKind; from: number; to: number } | null {
  const match = /^( {0,3}> ?)[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/i.exec(line);
  if (!match) return null;
  const from = line.indexOf("[");
  // Lezer consumes one optional space after '>'. Four more columns are code.
  if (countColumn(line, 4, from) - match[1]!.length >= 4) return null;
  const kind = match[2]!.toUpperCase() as CalloutKind;
  return { kind, from, to: from + kind.length + 3 };
}

/** Reject nested quotes and ambiguous setext headings. Offsets refer to the whole document. */
export function getCalloutHeader(node: SyntaxNode, source: string) {
  if (node.name !== "Blockquote" || node.parent?.name !== "Document") return null;
  const start = source.lastIndexOf("\n", node.from - 1) + 1;
  const end = source.indexOf("\n", node.from);
  const header = parseCalloutHeader(source.slice(start, end === -1 ? node.to : end));
  if (!header || node.getChild("Paragraph")?.from !== start + header.from) return null;
  return { kind: header.kind, from: start + header.from, to: start + header.to };
}

class CalloutTitle extends WidgetType {
  private readonly label: string;
  constructor(readonly kind: CalloutKind) {
    super();
    this.label = CALLOUT_LABELS[kind];
  }

  override eq(other: CalloutTitle) {
    return this.kind === other.kind && this.label === other.label;
  }

  override toDOM(view: EditorView) {
    const title = view.dom.ownerDocument.createElement("span");
    title.className = "tw-callout-title";
    title.textContent = this.label;
    return title;
  }

  override ignoreEvent() {
    return false;
  }
}

export const calloutEnabled = Facet.define<boolean, boolean>({
  combine: (values) => values.includes(true),
});

// The unlayered CM theme sets .cm-line padding, overriding layered CSS.
const calloutSpacing = EditorView.theme({
  ".cm-line.tw-callout-line": { paddingInline: "var(--tw-space-4)" },
  ".cm-line.tw-callout-first": { paddingTop: "var(--tw-space-2)" },
  ".cm-line.tw-callout-last": { paddingBottom: "var(--tw-space-2)" },
});

export function calloutPlugin(): ThatsWritePlugin {
  return {
    name: CALLOUT_PLUGIN_NAME,
    cmExtensions: [calloutEnabled.of(true), calloutSpacing],
    decorateNode(node, ctx) {
      if (ctx.mode === "source" || node.name !== "Blockquote") return;
      if (node.node.parent?.name !== "Document") return;

      const doc = ctx.view.state.doc;
      const first = doc.lineAt(node.from);
      const header = parseCalloutHeader(first.text);
      if (!header || node.node.getChild("Paragraph")?.from !== first.from + header.from) return;

      const last = doc.lineAt(node.to);
      const { viewport } = ctx.view;
      const start = Math.max(first.number, doc.lineAt(viewport.from).number);
      const end = Math.min(last.number, doc.lineAt(viewport.to).number);
      for (let n = start; n <= end; n++) {
        let lineClass = "tw-callout-line";
        if (n === first.number) lineClass += " tw-callout-first";
        if (n === last.number) lineClass += " tw-callout-last";
        ctx.addDecoration(
          Decoration.line({
            class: lineClass,
            attributes: { "data-callout": header.kind },
          }).range(doc.line(n).from),
        );
      }

      // The marker may itself be a shortcut Link in the paragraph containing
      // the body. Replace its exact span, leaving all child decorations intact.
      const from = first.from + header.from;
      const to = first.from + header.to;
      if (ctx.canReveal && ctx.selectionTouchesRange(first.from, first.to)) {
        ctx.addDecoration(ctx.activeBackdropDeco.range(from, to));
        ctx.addDecoration(ctx.syntaxMarkDeco.range(from, to));
      } else {
        ctx.addDecoration(
          Decoration.replace({ widget: new CalloutTitle(header.kind) }).range(from, to),
        );
      }
      // Skip the default quote line theme, but continue into QuoteMark and body.
      return true;
    },
  };
}

/** Wrap whole lines in a single undo step, preserving selection direction. */
export function insertCallout(view: EditorView, kind: CalloutKind): boolean {
  const { state } = view;
  if (
    state.readOnly ||
    !state.facet(EditorView.editable) ||
    state.selection.ranges.length !== 1 ||
    !state.facet(calloutEnabled) ||
    !Object.hasOwn(CALLOUT_LABELS, kind)
  )
    return false;

  const { doc, selection } = state;
  const range = selection.main;
  const first = doc.lineAt(range.from);
  const last = doc.lineAt(range.empty ? range.to : range.to - 1);
  const { tree, source } = documentSnapshot(state);
  let unsafe = false;
  tree.iterate({
    from: first.from,
    to: last.to,
    mode: IterMode.IgnoreMounts,
    enter(node) {
      // Only ordinary paragraphs may be split. Descend into them to catch
      // multiline links, emphasis and any plugin-defined inline wrappers.
      if (node.name === "Document" || node.name === "Paragraph") return;
      if (
        node.name === "FencedCode" ||
        node.name === "CodeBlock" ||
        node.from < first.from ||
        node.to > last.to
      ) {
        unsafe = true;
        return false;
      }
    },
  });
  if (unsafe) return false;

  // Blank separators prevent merging adjacent quotes and lazy continuation
  // of the last paragraph into unselected text.
  const before = first.number > 1 && doc.line(first.number - 1).text.trim() ? "\n" : "";
  const after = last.number < doc.lines && doc.line(last.number + 1).text.trim() ? "\n" : "";
  const prefix = `${before}> [!${kind}]\n> `;
  const body = source.slice(first.from, last.to).replaceAll("\n", "\n> ");
  const map = (position: number) => {
    const pos = Math.min(position, last.to);
    return pos + prefix.length + (doc.lineAt(pos).number - first.number) * 2;
  };
  const tr = state.update({
    changes: { from: first.from, to: last.to, insert: prefix + body + after },
    selection: { anchor: map(range.anchor), head: map(range.head) },
    annotations: [formatCommandAnnotation.of(true), isolateHistory.of("full")],
    scrollIntoView: true,
  });

  // A leading "---" can turn the marker into a Setext heading. Require
  // exactly the intended top-level quote, including the whole body.
  const start = first.from + before.length;
  const end = first.from + prefix.length + body.length;
  const candidate = documentSnapshot(tr.state);
  const quote = candidate.tree.topNode.childBefore(end);
  if (
    quote?.from !== start ||
    quote.to !== end ||
    getCalloutHeader(quote, candidate.source)?.kind !== kind
  )
    return false;

  // Separating prose can expose a new block opener in unselected text.
  // For example, a formerly inline HTML tag can swallow later headings.
  // The outside edges must survive even when splitting a single paragraph.
  const prev = tree.topNode.childBefore(first.from);
  const next = tree.topNode.childAfter(last.to);
  const left = quote.prevSibling;
  const right = quote.nextSibling;
  const delta = tr.newDoc.length - doc.length;
  if (
    left?.name !== prev?.name ||
    left?.from !== prev?.from ||
    (prev && left?.to !== Math.min(prev.to, first.from - 1)) ||
    right?.name !== next?.name ||
    (next && right?.to !== next.to + delta) ||
    (next && next.from > last.to && right?.from !== next.from + delta)
  )
    return false;

  view.dispatch(tr);
  return true;
}
