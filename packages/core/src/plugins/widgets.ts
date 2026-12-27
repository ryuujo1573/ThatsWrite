import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { EditorView, WidgetType } from "@codemirror/view";
import { bindWidgetLocale, unbindWidgetLocale } from "../editor-locale.js";
import { t } from "../i18n.js";
import { formatCommandAnnotation } from "../state/mode-compartment.js";
import { isSafeUrl } from "../types.js";

function applyTaskChange(view: EditorView, label: HTMLLabelElement, checkbox: HTMLInputElement) {
  const { state } = view;
  if (
    checkbox.disabled ||
    state.readOnly ||
    !state.facet(EditorView.editable) ||
    view.composing ||
    !label.isConnected ||
    checkbox.parentNode !== label ||
    !view.contentDOM.contains(label) ||
    EditorView.findFromDOM(label) !== view
  ) {
    return;
  }

  // Only the current CM widget and its matching GFM marker may authorize a write.
  const from = view.posAtDOM(label);
  const marker = syntaxTree(state).resolve(from + 1);
  if (marker.name !== "TaskMarker" || marker.from !== from || marker.to !== from + 3) return;
  const raw = state.doc.sliceString(from, marker.to);
  if (raw.toLowerCase() !== (checkbox.defaultChecked ? "[x]" : "[ ]")) return;
  view.dispatch({
    changes: { from: from + 1, to: from + 2, insert: checkbox.checked ? "x" : " " },
    selection: state.selection,
    annotations: [formatCommandAnnotation.of(true), isolateHistory.of("full")],
  });
}

export class TaskCheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly markerFrom: number,
    readonly markerTo: number,
    readonly readOnly: boolean,
    readonly text: string,
    readonly lineNumber: number,
  ) {
    super();
  }

  private taskName(): string {
    return this.text
      ? t("任务 {text}", { text: this.text })
      : t("第 {n} 行任务", { n: this.lineNumber });
  }

  private sync(checkbox: HTMLInputElement, view: EditorView) {
    // defaultChecked mirrors the last rendered marker, including on host form reset.
    if (checkbox.defaultChecked !== this.checked) checkbox.defaultChecked = this.checked;
    if (checkbox.checked !== this.checked) checkbox.checked = this.checked;
    const disabled = this.readOnly || !view.state.facet(EditorView.editable);
    if (checkbox.disabled !== disabled) checkbox.disabled = disabled;
  }

  // The accessible name depends on the text after the marker. Let CM check it
  // on redraw even when the marker itself didn't change.
  override updateDOM(dom: HTMLElement, view: EditorView, previous: this): boolean {
    if (this.markerFrom !== previous.markerFrom || this.markerTo !== previous.markerTo)
      return false;
    const checkbox = dom.querySelector<HTMLInputElement>(".tw-task-checkbox");
    if (!checkbox || this.text !== previous.text) return false;
    const name = this.taskName();
    if (checkbox.getAttribute("aria-label") !== name) checkbox.setAttribute("aria-label", name);
    this.sync(checkbox, view);
    return true;
  }

  override toDOM(view: EditorView): HTMLElement {
    const label = view.dom.ownerDocument.createElement("label");
    label.className = "tw-task-checkbox-wrap";

    const checkbox = label.ownerDocument.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "tw-task-checkbox";
    checkbox.setAttribute("aria-label", this.taskName());
    this.sync(checkbox, view);

    // Label clicks, Space and assistive activation all produce one native change.
    checkbox.addEventListener("change", (event) => {
      event.stopPropagation();
      if (checkbox.checked === checkbox.defaultChecked) return;
      applyTaskChange(view, label, checkbox);
      // An accepted change synchronously updates defaultChecked in updateDOM.
      if (checkbox.checked !== checkbox.defaultChecked) checkbox.checked = checkbox.defaultChecked;
    });

    label.appendChild(checkbox);
    return label;
  }
}

export class BulletMarkerWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  override toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "tw-bullet-dot";
    span.setAttribute("aria-hidden", "true");
    span.textContent = "•";
    return span;
  }
}

export class HorizontalRuleWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  override toDOM(): HTMLElement {
    const hr = document.createElement("hr");
    hr.className = "tw-hr";
    return hr;
  }
}

export class ImagePreviewWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super();
  }

  override eq(other: ImagePreviewWidget): boolean {
    return other.src === this.src && other.alt === this.alt;
  }

  override toDOM(): HTMLElement {
    const figure = document.createElement("span");
    figure.className = "tw-image-card";

    if (!isSafeUrl(this.src, { allowDataImage: true })) {
      const blocked = document.createElement("span");
      blocked.className = "tw-image-fallback";
      bindWidgetLocale(figure, () => {
        blocked.textContent = this.alt
          ? t("已阻止不安全的图片链接：{alt}", { alt: this.alt })
          : t("已阻止不安全的图片链接");
      });
      figure.appendChild(blocked);
      return figure;
    }

    const img = document.createElement("img");
    img.className = "tw-image-el";
    img.src = this.src;
    img.alt = this.alt;
    img.loading = "lazy";
    img.decoding = "async";

    const failure = () =>
      this.alt ? t("图片加载失败：{alt}", { alt: this.alt }) : t("图片加载失败");
    bindWidgetLocale(figure, () => {
      const fallback = figure.querySelector(".tw-image-fallback");
      if (fallback) fallback.textContent = failure();
    });
    img.addEventListener("error", () => {
      figure.classList.add("tw-image-error");
      img.remove();
      const fallback = document.createElement("span");
      fallback.className = "tw-image-fallback";
      fallback.textContent = failure();
      figure.appendChild(fallback);
    });

    figure.appendChild(img);
    if (this.alt) {
      const caption = document.createElement("span");
      caption.className = "tw-image-caption";
      caption.textContent = this.alt;
      figure.appendChild(caption);
    }
    return figure;
  }

  override destroy(dom: HTMLElement) {
    unbindWidgetLocale(dom);
  }
}
