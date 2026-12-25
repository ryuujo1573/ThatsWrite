import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { Facet, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { documentSnapshot } from "../markdown/document-snapshot.js";
import { formatCommandAnnotation } from "../state/mode-compartment.js";
import type { PluginDecorationContext, ThatsWritePlugin } from "../types.js";

export const CODE_BLOCK_PLUGIN_NAME = "code-block";

type CodeInfo = { language: string; highlighted: ReadonlySet<number> };
const specialFence = /^(?:tree|math|mermaid)(?=$|\s|\{)/i;
const enabled = Facet.define<boolean, boolean>({ combine: (values) => values.includes(true) });
const languageToken = /^\w[\w.+#-]*$/;
const maxInfoLength = 4096;

export function isCodeBlockSupported(info: string): boolean {
  return !specialFence.test(info.trimStart());
}

// Bound work independently of caller-supplied lineCount and repeated overlapping ranges.
const maxExpandedLines = 100_000;

function parseRanges(info: string, lineCount: number) {
  if (!Number.isSafeInteger(lineCount) || lineCount < 1 || info.length > maxInfoLength) return;
  const match = /^(\w[\w.+#-]*)\{([\d,-]+)\}$/.exec(info);
  if (!match) return;

  const ranges: [number, number][] = [];
  let budget = maxExpandedLines;
  for (const part of match[2]!.split(",")) {
    const pair = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(part);
    if (!pair) return;
    const from = Number(pair[1]);
    const to = Number(pair[2] ?? pair[1]);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to < from || to > lineCount) {
      return;
    }
    budget -= to - from + 1;
    if (budget < 0) return;
    ranges.push([from, to]);
  }
  return { language: match[1]!, ranges };
}

function codeInfoInRange(info: string, lineCount: number, low: number, high: number): CodeInfo {
  const parsed = parseRanges(info, lineCount);
  const highlighted = new Set<number>();
  if (parsed) {
    for (const [from, to] of parsed.ranges) {
      for (let i = Math.max(from, low); i <= Math.min(to, high); i++) highlighted.add(i);
    }
  }
  return { language: parsed?.language ?? info, highlighted };
}

/** Invalid metadata is literal code info. Never apply a partially valid annotation. */
export function parseCodeInfo(info: string, lineCount: number): CodeInfo {
  return codeInfoInRange(info, lineCount, 1, lineCount);
}

function selectedFenceLanguage(state: EditorState) {
  const { selection, doc } = state;
  if (!state.facet(enabled) || selection.ranges.length !== 1) return null;
  const { from, to } = selection.main;
  const lineStart = doc.lineAt(from).from;
  // Keep menu reads local. A distant selection or truncated block may need
  // the shared complete tree, but a visible closed fence needs no document copy.
  const tree = syntaxTree(state);
  let fence = tree.topNode.childAfter(lineStart);
  const atCutoff = fence?.name === "FencedCode" && fence.to === tree.length;
  if (tree.length < doc.length && (from >= tree.length || atCutoff)) {
    fence = documentSnapshot(state).tree.topNode.childAfter(lineStart);
  }
  if (fence?.name !== "FencedCode" || fence.to < to) return null;
  const opening = doc.lineAt(fence.from);
  const close = fence.lastChild;
  if (opening.from > from || close?.name !== "CodeMark" || close.from <= fence.from) return null;

  const info = fence.getChild("CodeInfo");
  if (!info) return { language: "", start: opening.to, suffixLength: 0 };
  if (info.to - info.from > maxInfoLength) return null;
  const raw = doc.sliceString(info.from, info.to);
  if (!isCodeBlockSupported(raw)) return null;
  // Validate ranges without expanding them into a set of highlighted lines.
  const language = languageToken.test(raw)
    ? raw
    : parseRanges(raw, doc.lineAt(close.from).number - opening.number - 1)?.language;
  if (!language) return null;
  return { language, start: info.from, suffixLength: raw.length - language.length };
}

/** Empty string means a plain fence. Null means no supported block at this selection. */
export function getCodeBlockLanguage(view: EditorView): string | null {
  return selectedFenceLanguage(view.state)?.language ?? null;
}

/** Change only the language token. CodeMirror maps the current selection through this edit. */
export function setCodeBlockLanguage(view: EditorView, language: string): boolean {
  const { state } = view;
  if (
    state.readOnly ||
    !state.facet(EditorView.editable) ||
    view.composing ||
    view.compositionStarted
  ) {
    return false;
  }
  if (
    language.length > maxInfoLength ||
    (language !== "" && !languageToken.test(language)) ||
    !isCodeBlockSupported(language)
  ) {
    return false;
  }
  const current = selectedFenceLanguage(state);
  if (
    !current ||
    current.language === language ||
    (language === "" && current.suffixLength > 0) ||
    language.length + current.suffixLength > maxInfoLength
  ) {
    return false;
  }
  const from = current.start;
  view.dispatch({
    changes: { from, to: from + current.language.length, insert: language },
    annotations: [formatCommandAnnotation.of(true), isolateHistory.of("full")],
  });
  return true;
}

/** Clipboard access can be unavailable, denied synchronously, or rejected asynchronously. */
export async function copyCodeText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// CM reuses DOM for equal offsets. Track only active copy requests and their
// feedback so a body edit can invalidate either without reading any source.
type CopyRequest = { from: number; to: number; timer?: number };
const copies = new WeakMap<EditorView, Map<HTMLElement, CopyRequest>>();
const detach = new WeakMap<HTMLElement, () => void>();

function clearCopy(requests: Map<HTMLElement, CopyRequest>, button: HTMLElement) {
  window.clearTimeout(requests.get(button)?.timer);
  requests.delete(button);
}

const invalidateCopy = EditorView.updateListener.of(({ view, docChanged, changes }) => {
  if (!docChanged) return;
  const requests = copies.get(view);
  if (!requests) return;
  for (const [button, { from, to }] of requests) {
    if (!changes.touchesRange(from, to)) continue;
    clearCopy(requests, button);
    button.removeAttribute("aria-busy");
    button.textContent = "复制代码";
  }
});

class CopyCodeWidget extends WidgetType {
  constructor(
    readonly from: number,
    readonly to: number,
  ) {
    super();
  }

  override eq(other: CopyCodeWidget): boolean {
    return this.from === other.from && this.to === other.to;
  }

  override toDOM(view: EditorView): HTMLElement {
    const button = view.dom.ownerDocument.createElement("button");
    button.type = "button";
    button.className = "tw-code-copy";
    button.textContent = "复制代码";
    button.setAttribute("aria-live", "polite");
    button.addEventListener("mousedown", (event) => event.preventDefault());
    const requests = copies.get(view) ?? new Map<HTMLElement, CopyRequest>();
    copies.set(view, requests);
    detach.set(button, () => clearCopy(requests, button));
    button.addEventListener("click", async () => {
      if (!detach.has(button) || button.hasAttribute("aria-busy")) return;
      clearCopy(requests, button);
      const request: CopyRequest = { from: this.from, to: this.to };
      requests.set(button, request);
      button.setAttribute("aria-busy", "true");
      // Read on activation so edits of equal length can reuse the same DOM button.
      const copied = await copyCodeText(view.state.doc.sliceString(this.from, this.to));
      if (requests.get(button) !== request) return;
      button.removeAttribute("aria-busy");
      button.textContent = copied ? "已复制" : "复制失败";
      request.timer = window.setTimeout(() => {
        requests.delete(button);
        button.textContent = "复制代码";
      }, 1800);
    });
    return button;
  }

  override destroy(dom: HTMLElement): void {
    detach.get(dom)?.();
    detach.delete(dom);
  }
}

const emphasis = Decoration.line({ class: "tw-code-emphasis" });

// CodeMirror passes the first token of CodeInfo to this hook. Strip only
// syntactically valid annotations, leaving actual line bounds to the renderer.
function resolveCodeLanguage(info: string) {
  return isCodeBlockSupported(info)
    ? parseRanges(info, Number.MAX_SAFE_INTEGER)?.language
    : undefined;
}

export function codeBlockPlugin(): ThatsWritePlugin {
  // A single fence can intersect several visible ranges in the same decoration pass.
  const visited = new WeakMap<PluginDecorationContext, number>();
  return {
    name: CODE_BLOCK_PLUGIN_NAME,
    resolveCodeLanguage,
    cmExtensions: [enabled.of(true), invalidateCopy],
    decorateNode(node, ctx) {
      if (ctx.mode === "source" || node.name !== "FencedCode") return;
      const fence = node.node;
      if (fence.parent?.name !== "Document") return;
      const { view } = ctx;
      const { doc } = view.state;
      const label = fence.getChild("CodeInfo");
      const info = label ? doc.sliceString(label.from, label.to) : "";
      if (!isCodeBlockSupported(info) || visited.get(ctx) === node.from) return;
      visited.set(ctx, node.from);

      const first = doc.lineAt(node.from);
      const last = doc.lineAt(node.to);
      const tail = fence.lastChild;
      const closed = tail?.name === "CodeMark" && tail.from > node.from;

      // Drop only the structural newlines next to the fences, never trim code.
      const from = Math.min(first.to + 1, node.to);
      const to = closed ? Math.max(from, last.from - 1) : node.to;
      if (first.to >= view.viewport.from && first.to <= view.viewport.to) {
        const copy = Decoration.widget({ widget: new CopyCodeWidget(from, to), side: 1 });
        ctx.addDecoration(copy.range(first.to));
      }

      const bodyLines = last.number - first.number - (closed ? 1 : 0);
      const low = doc.lineAt(view.viewport.from).number - first.number;
      const high = doc.lineAt(view.viewport.to).number - first.number;
      for (const i of codeInfoInRange(info, bodyLines, low, high).highlighted) {
        ctx.addDecoration(emphasis.range(doc.line(first.number + i).from));
      }
      // Fall through to the core fence styling and CodeMirror language highlighting.
    },
  };
}
