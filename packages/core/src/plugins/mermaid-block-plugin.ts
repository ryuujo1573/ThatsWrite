import { type EditorView, WidgetType } from "@codemirror/view";
import { bindWidgetLocale, unbindWidgetLocale } from "../editor-locale.js";
import { subscribeLocale, t } from "../i18n.js";
import { createFencePreviewField } from "./block-preview.js";
import { renderMermaid } from "./mermaid-renderer.js";
import { bindPreviewActivation, unbindPreviewActivation } from "./preview-activation.js";
import type { ThatsWritePlugin } from "../types.js";

export const MERMAID_BLOCK_PLUGIN_NAME = "mermaid-block";

const MAX_SOURCE_LENGTH = 16_384;
const PREVIEW_DELAY = 150;
const cleanups = new WeakMap<Element, () => void>();

/** The read-only pane can receive a new source on every keystroke. */
export function mountMermaidBlock(container: HTMLElement, source: string): () => void {
  return mountContent(container, source, true);
}

function createImageSizing(content: HTMLElement, view?: EditorView) {
  let image: HTMLImageElement | undefined;
  let button: HTMLButtonElement | undefined;
  let resize: ResizeObserver | undefined;
  let manual = false;

  function setFit(fit: boolean) {
    if (fit) content.dataset.fit = "true";
    else delete content.dataset.fit;
    if (button) {
      button.textContent = fit ? t("原始尺寸") : t("适应宽度");
      button.setAttribute("aria-pressed", String(fit));
    }
    if (button && !fit) {
      content.tabIndex = 0;
      content.setAttribute("role", "region");
      content.setAttribute("aria-label", t("Mermaid 图表，横向滚动"));
    } else {
      content.removeAttribute("tabindex");
      content.removeAttribute("role");
      content.removeAttribute("aria-label");
    }
  }

  function toggle() {
    manual = true;
    setFit(content.dataset.fit !== "true");
    view?.requestMeasure();
  }

  function update() {
    const width = image ? content.clientWidth : 0;
    const naturalWidth = image?.naturalWidth ?? 0;
    const wide = width > 0 && naturalWidth > width;
    // Avoid clipping the last node when a diagram is only slightly wider than
    // a pane. Keep labels at natural size when fitting would shrink them a lot.
    const autoFit = wide && width >= naturalWidth * 0.8;
    if (wide === !!button) {
      if (wide && !manual && autoFit !== (content.dataset.fit === "true")) setFit(autoFit);
      return;
    }
    if (wide) {
      button = content.ownerDocument.createElement("button");
      button.type = "button";
      button.className = "tw-mermaid-fit";
      button.addEventListener("click", toggle);
      content.after(button);
    } else {
      button?.removeEventListener("click", toggle);
      button?.remove();
      button = undefined;
    }
    manual = false;
    setFit(autoFit);
  }

  function setImage(next?: HTMLImageElement) {
    image = next;
    const Observer = content.ownerDocument.defaultView?.ResizeObserver;
    if (image && Observer && !resize) {
      resize = new Observer(() => {
        if (!image) return;
        update();
        view?.requestMeasure();
      });
      resize.observe(content);
    } else if (!image) {
      resize?.disconnect();
      resize = undefined;
    }
    update();
  }

  function localize() {
    if (image) image.alt = t("Mermaid 图表");
    if (button) setFit(content.dataset.fit === "true");
  }
  return { setImage, localize };
}

function mountContent(
  container: HTMLElement,
  source: string,
  debounce: boolean,
  view?: EditorView,
) {
  cleanups.get(container)?.();
  const doc = container.ownerDocument;
  const slot = doc.createElement("div");
  const literal = slot.appendChild(doc.createElement("span"));
  literal.textContent = source;
  container.replaceChildren(slot);
  const { setImage, localize } = createImageSizing(container, view);
  let localizeError: (() => void) | undefined;
  const unsubscribe = subscribeLocale(() => {
    localize();
    localizeError?.();
    view?.requestMeasure();
  });

  function fallback(message: () => string) {
    setImage();
    const hint = doc.createElement("div");
    hint.setAttribute("role", "status");
    localizeError = () => {
      hint.textContent = message();
    };
    localizeError();
    slot.replaceChildren(hint, literal);
  }

  let theme: boolean | undefined;
  let pending: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let visibility: IntersectionObserver | undefined;
  const themes = new MutationObserver(refresh);

  function cancel() {
    clearTimeout(timer);
    pending?.abort();
    pending = undefined;
  }

  async function render(dark: boolean, signal: AbortSignal) {
    const stale = () => signal.aborted || slot.parentNode !== container;
    try {
      const url = await renderMermaid(source, doc, dark, signal);
      if (stale()) return;
      if (!/^data:image\/svg\+xml(?:;[^,]*)?,./i.test(url)) throw new Error("Invalid SVG URL");
      const image = doc.createElement("img");
      image.className = "tw-mermaid-image";
      image.draggable = false;
      image.src = url;
      // Decode before swapping in the image so CM measures its intrinsic size.
      await image.decode?.();
      if (stale()) return;
      localizeError = undefined;
      image.alt = t("Mermaid 图表");
      slot.replaceChildren(image);
      setImage(image);
    } catch {
      if (stale()) return;
      fallback(() => t("图表预览失败，已显示源码"));
    }
    pending = undefined;
    view?.requestMeasure();
  }

  function refresh() {
    const host = container.closest('[data-theme="dark"], [data-theme="light"], .dark');
    const dark = !!host && host.getAttribute("data-theme") !== "light";
    if (dark === theme || slot.parentNode !== container) return;
    cancel();
    theme = dark;
    pending = new AbortController();
    const { signal } = pending;
    if (debounce) timer = setTimeout(() => void render(dark, signal), PREVIEW_DELAY);
    else void render(dark, signal);
  }

  function setVisible(visible: boolean) {
    themes.disconnect();
    if (!visible || slot.parentNode !== container) {
      if (pending) theme = undefined;
      cancel();
      return;
    }
    // Observe ancestors only. Edits to the document subtree cannot change our theme.
    for (let node: Element | null = container; node; node = node.parentElement) {
      themes.observe(node, { attributes: true, attributeFilter: ["class", "data-theme"] });
    }
    refresh();
  }

  function cleanup() {
    if (cleanups.get(container) !== cleanup) return;
    cleanups.delete(container);
    unsubscribe();
    visibility?.disconnect();
    themes.disconnect();
    cancel();
    setImage();
    slot.remove();
  }
  cleanups.set(container, cleanup);

  const Observer = doc.defaultView?.IntersectionObserver;
  if (source.length > MAX_SOURCE_LENGTH)
    fallback(() => t("图表源码超过 {n} 个 UTF-16 码元", { n: MAX_SOURCE_LENGTH }));
  else if (!source.trim()) fallback(() => t("图表源码为空"));
  else if (Observer) {
    visibility = new Observer((entries) => setVisible(!!entries.at(-1)?.isIntersecting));
    visibility.observe(container);
  } else {
    // CodeMirror calls toDOM before attaching the widget to its themed ancestors.
    queueMicrotask(() => setVisible(true));
  }
  return cleanup;
}

class MermaidBlockWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly kind: "editable" | "readonly" | "preview",
  ) {
    super();
  }

  override eq(other: MermaidBlockWidget) {
    return this.source === other.source && this.kind === other.kind;
  }

  override toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const block = doc.createElement("div");
    block.className = "tw-mermaid-block";
    const content = block.appendChild(doc.createElement("div"));
    content.className = "tw-mermaid-content";
    mountContent(content, this.source, this.kind === "preview", view);
    if (this.kind === "editable") {
      const button = block.appendChild(doc.createElement("button"));
      button.type = "button";
      button.className = "tw-mermaid-edit";
      bindWidgetLocale(block, () => {
        button.textContent = t("编辑");
        button.setAttribute("aria-label", t("编辑 Mermaid 图表源码"));
      });
      bindPreviewActivation(view, block, content, (target, touch) => {
        if (target.closest(".tw-mermaid-fit") || (touch && !button.contains(target))) return;
        const opening = view.state.doc.lineAt(view.posAtDOM(block));
        return { anchor: opening.to + 1 };
      });
    } else if (this.kind === "preview") {
      block.classList.add("tw-mermaid-preview");
    }
    return block;
  }

  override destroy(dom: HTMLElement) {
    unbindWidgetLocale(dom);
    unbindPreviewActivation(dom);
    cleanups.get(dom.firstElementChild!)?.();
  }
}

const mermaidField = createFencePreviewField("mermaid", (source, readOnly) => ({
  widget: new MermaidBlockWidget(source, readOnly ? "readonly" : "editable"),
  livePreview: () => new MermaidBlockWidget(source, "preview"),
}));

export function mermaidBlockPlugin(): ThatsWritePlugin {
  return { name: MERMAID_BLOCK_PLUGIN_NAME, cmExtensions: [mermaidField] };
}
