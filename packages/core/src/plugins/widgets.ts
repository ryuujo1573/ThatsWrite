import { type EditorView, WidgetType } from "@codemirror/view";
import { formatCommandAnnotation } from "../state/mode-compartment.js";
import { isSafeUrl } from "../types.js";

export class TaskCheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly markerFrom: number,
    readonly markerTo: number,
    readonly readOnly: boolean,
  ) {
    super();
  }

  override eq(other: TaskCheckboxWidget): boolean {
    return (
      other.checked === this.checked &&
      other.markerFrom === this.markerFrom &&
      other.markerTo === this.markerTo &&
      other.readOnly === this.readOnly
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const label = document.createElement("span");
    label.className = "tw-task-checkbox-wrap";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "tw-task-checkbox";
    checkbox.checked = this.checked;
    checkbox.disabled = this.readOnly;
    checkbox.setAttribute("aria-label", this.checked ? "已完成任务" : "未完成任务");

    checkbox.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });

    checkbox.addEventListener("change", (event) => {
      event.stopPropagation();
      if (this.readOnly) return;
      const nextInsert = this.checked ? "[ ]" : "[x]";
      view.dispatch({
        changes: { from: this.markerFrom, to: this.markerTo, insert: nextInsert },
        annotations: formatCommandAnnotation.of(true),
      });
    });

    label.appendChild(checkbox);
    return label;
  }

  override ignoreEvent(event: Event): boolean {
    return event.type === "mousedown" || event.type === "click" || event.type === "change";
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
      blocked.textContent = `已阻止不安全的图片链接${this.alt ? `：${this.alt}` : ""}`;
      figure.appendChild(blocked);
      return figure;
    }

    const img = document.createElement("img");
    img.className = "tw-image-el";
    img.src = this.src;
    img.alt = this.alt;
    img.loading = "lazy";
    img.decoding = "async";

    img.addEventListener("error", () => {
      figure.classList.add("tw-image-error");
      img.remove();
      const fallback = document.createElement("span");
      fallback.className = "tw-image-fallback";
      fallback.textContent = this.alt ? `图片加载失败：${this.alt}` : "图片加载失败";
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
}
