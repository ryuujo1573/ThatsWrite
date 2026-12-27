import { type EditorView, WidgetType } from "@codemirror/view";
import { bindWidgetLocale, unbindWidgetLocale } from "../editor-locale.js";
import { t } from "../i18n.js";
import { createFencePreviewField } from "./block-preview.js";
import { bindPreviewActivation, unbindPreviewActivation } from "./preview-activation.js";
import type { ThatsWritePlugin } from "../types.js";

export const MATH_BLOCK_PLUGIN_NAME = "math-block";

const MAX_SOURCE_LENGTH = 4096;
const UNTRUSTED_MARKER = "tw-math-untrusted";

/** Mount the fence body in a dedicated content element. Cleanup is synchronous and idempotent. */
export function mountMathBlock(container: HTMLElement, source: string): () => void {
  return mountContent(container, source);
}

function mountContent(container: HTMLElement, source: string, onRender?: () => void): () => void {
  // A new mount owns a new node, so an old import or cleanup cannot touch its successor.
  const slot = container.ownerDocument.createElement("span");
  slot.textContent = source;
  container.replaceChildren(slot);

  async function renderMath() {
    try {
      const { render } = await import("katex");
      if (slot.parentNode !== container) return;
      const staging = container.ownerDocument.createElement("div");
      render(source, staging, {
        output: "mathml",
        displayMode: true,
        trust: false,
        throwOnError: true,
        strict: "ignore",
        maxExpand: 500,
        maxSize: 20,
        errorColor: UNTRUSTED_MARKER,
      });
      // KaTeX marks denied commands with errorColor even with throwOnError enabled.
      if (staging.querySelector(`[mathcolor="${UNTRUSTED_MARKER}"]`)) return;
      const math = staging.querySelector("math");
      if (!math) return;
      slot.replaceChildren(math);
    } catch {
      // Keep the exact, readable source on parse errors or failed chunk loads.
      return;
    }
    onRender?.();
  }

  if (source.length <= MAX_SOURCE_LENGTH && source.trim()) void renderMath();
  return () => slot.remove();
}

const cleanups = new WeakMap<HTMLElement, () => void>();

class MathBlockWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly kind: "editable" | "readonly" | "preview",
  ) {
    super();
  }

  override eq(other: MathBlockWidget): boolean {
    return this.kind === other.kind && this.source === other.source;
  }

  override toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const block = doc.createElement("div");
    block.className = "tw-math-block";
    const content = doc.createElement("div");
    content.className = "tw-math-content";
    block.appendChild(content);
    const unmount = mountContent(content, this.source, () => view.requestMeasure());

    if (this.kind === "editable") {
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "tw-math-edit";
      bindWidgetLocale(block, () => {
        button.textContent = t("编辑");
        button.setAttribute("aria-label", t("编辑公式源码"));
      });
      block.appendChild(button);
      bindPreviewActivation(view, block, content, (target, touch) => {
        if (touch && !button.contains(target)) return;
        // A preceding edit may have moved this widget without replacing its DOM.
        const opening = view.state.doc.lineAt(view.posAtDOM(block));
        return { anchor: opening.to + 1 };
      });
    } else if (this.kind === "preview") {
      block.classList.add("tw-math-preview");
    }
    cleanups.set(block, unmount);
    return block;
  }

  override destroy(dom: HTMLElement): void {
    unbindWidgetLocale(dom);
    unbindPreviewActivation(dom);
    cleanups.get(dom)?.();
    cleanups.delete(dom);
  }
}

const mathField = createFencePreviewField("math", (source, readOnly) => ({
  widget: new MathBlockWidget(source, readOnly ? "readonly" : "editable"),
  livePreview: () => new MathBlockWidget(source, "preview"),
}));

export function mathBlockPlugin(): ThatsWritePlugin {
  return { name: MATH_BLOCK_PLUGIN_NAME, cmExtensions: [mathField] };
}
