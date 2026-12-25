import { EditorView } from "@codemirror/view";

type Target = { anchor: number; head?: number };
const bindings = new WeakMap<HTMLElement, AbortController>();
const tapSlop = 8; // CSS pixels
const longPress = 500; // ms

function plainClick(event: MouseEvent) {
  return (
    event.button === 0 &&
    !event.defaultPrevented &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey
  );
}

/** Observe gestures without capturing pointers or canceling native selection, pan or zoom. */
export function bindPreviewActivation(
  view: EditorView,
  block: HTMLElement,
  scroll: HTMLElement,
  locate: (target: Element, touch: boolean) => Target | undefined,
) {
  const win = block.ownerDocument.defaultView!;
  const binding = new win.AbortController();
  bindings.set(block, binding);
  const options = { signal: binding.signal, passive: true };
  let tracking: AbortController | undefined;
  let press: { type: string; left: number; valid: boolean } | undefined;
  binding.signal.addEventListener("abort", () => tracking?.abort());

  function cancel() {
    if (press) press.valid = false;
    tracking?.abort();
  }

  function start(down: PointerEvent) {
    cancel();
    press = { type: down.pointerType, left: scroll.scrollLeft, valid: false };
    if (!down.isPrimary || !plainClick(down) || view.composing || view.compositionStarted) return;
    const gesture = press;
    tracking = new win.AbortController();
    const watch = { capture: true, passive: true, signal: tracking.signal };
    const moved = (event: PointerEvent) =>
      Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) > tapSlop;
    // Listen only for this press. Another finger may land outside the widget.
    win.addEventListener("pointerdown", cancel, watch);
    win.addEventListener("pointercancel", cancel, watch);
    win.addEventListener(
      "scroll",
      (event) => {
        const target = event.target;
        if (
          target === win ||
          target === scroll ||
          (target instanceof win.Node && target.contains(block))
        )
          cancel();
      },
      watch,
    );
    win.addEventListener("contextmenu", cancel, watch);
    win.addEventListener("blur", cancel, { ...watch, capture: false });
    win.addEventListener(
      "pointermove",
      (event) => {
        if (event.pointerId === down.pointerId && moved(event)) cancel();
      },
      watch,
    );
    win.addEventListener(
      "pointerup",
      (up) => {
        gesture.valid =
          up.pointerId === down.pointerId &&
          plainClick(up) &&
          !moved(up) &&
          (down.pointerType !== "touch" || up.timeStamp - down.timeStamp < longPress);
        tracking?.abort();
      },
      watch,
    );
  }

  function click(event: MouseEvent) {
    const prior = press;
    press = undefined;
    tracking?.abort();
    if (
      !plainClick(event) ||
      event.detail > 1 ||
      view.state.readOnly ||
      !view.state.facet(EditorView.editable) ||
      view.composing ||
      view.compositionStarted ||
      !view.contentDOM.contains(block)
    )
      return;

    // Keyboard and accessibility clicks have no pointer sequence. Older browsers
    // deliver a MouseEvent for physical clicks, so retain the corresponding down type.
    const element = event.target as Element;
    const type = (event as PointerEvent).pointerType;
    const control = element.closest("button");
    const physical = Boolean(type || event.detail || (prior && !control));
    // Scroll events can be delivered after the compatibility click.
    if (physical && prior && (!prior.valid || prior.left !== scroll.scrollLeft)) return;
    const selection = block.ownerDocument.getSelection();
    if (
      !control &&
      selection?.rangeCount &&
      !selection.isCollapsed &&
      selection.getRangeAt(0).intersectsNode(block)
    )
      return;
    const touch = physical && (type || prior?.type) === "touch";
    const target = locate(element, touch);
    if (!target) return;
    view.dispatch({ selection: target, scrollIntoView: true });
    const { anchor, head } = view.state.selection.main;
    if (anchor === target.anchor && head === (target.head ?? target.anchor) && !view.hasFocus) {
      view.focus();
    }
  }

  block.addEventListener("pointerdown", start, options);
  // Keep a plain mouse press from moving CM's selection to the table boundary
  // before click. Leave touch compatibility events and word-only Android
  // compositions alone. A changed composition must not lose focus to a button.
  block.addEventListener(
    "mousedown",
    (event) => {
      if (!plainClick(event)) return;
      const target = event.target as Element;
      if (view.composing) {
        event.preventDefault();
        return;
      }
      if (view.compositionStarted || press?.type === "touch") return;
      const cell = target.closest("td, th");
      if (cell && scroll.contains(cell)) event.preventDefault();
    },
    { signal: binding.signal },
  );
  block.addEventListener("click", click, options);
}

export function unbindPreviewActivation(block: HTMLElement) {
  bindings.get(block)?.abort();
  bindings.delete(block);
}
