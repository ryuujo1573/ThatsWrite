import { syntaxTree } from "@codemirror/language";
import { type EditorState, StateField } from "@codemirror/state";
import { type EditorView, type Panel, showPanel } from "@codemirror/view";
import { t, subscribeLocale } from "../i18n.js";
import { editorModeField, pointerSelectingField } from "../state/mode-compartment.js";

interface Controls {
  first: boolean;
  last: boolean;
  needsParagraph: boolean;
}

type Action = "previous" | "next" | "append" | "exit" | "paragraph";

function plain(event: MouseEvent) {
  return (
    event.button === 0 &&
    !event.defaultPrevented &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

export function createTableControls(
  inspect: (state: EditorState) => Controls | null,
  run: (view: EditorView, action: Action) => boolean,
) {
  const field = StateField.define<Controls | null>({
    create: inspect,
    update(previous, tr) {
      const { state, startState } = tr;
      // Match the block preview's drag freeze. Moving the panel would shift
      // the native selection handles under the user's finger.
      if (state.field(pointerSelectingField, false)) return previous;
      if (
        tr.selection ||
        tr.docChanged ||
        tr.reconfigured ||
        startState.field(pointerSelectingField, false) ||
        state.field(editorModeField) !== startState.field(editorModeField) ||
        syntaxTree(state) !== syntaxTree(startState)
      )
        return inspect(state);
      return previous;
    },
    provide: (value) => showPanel.from(value, (controls) => (controls ? panel : null)),
  });

  function panel(view: EditorView): Panel {
    const doc = view.dom.ownerDocument;
    const win = doc.defaultView!;
    const dom = doc.createElement("div");
    dom.className = "tw-table-controls";
    dom.setAttribute("role", "group");

    function button(name: string) {
      const element = dom.appendChild(doc.createElement("button"));
      element.type = "button";
      element.className = "tw-table-" + name;
      return element;
    }
    const previous = button("previous");
    const next = button("next");
    const exit = button("exit");

    function actionFor(target: HTMLButtonElement): Action | null {
      const controls = view.state.field(field, false);
      if (!controls || view.contentDOM.querySelector(".tw-table-input[data-composing]"))
        return null;
      if (target === previous) return "previous";
      if (target === next) return controls.last ? "append" : "next";
      if (target === exit) return controls.needsParagraph ? "paragraph" : "exit";
      return null;
    }
    function refresh() {
      dom.setAttribute("aria-label", t("表格操作"));
      const back = t("上格");
      if (previous.textContent !== back) previous.textContent = back;
      const controls = view.state.field(field)!;
      previous.disabled = controls.first;
      const forward = controls.last ? t("加行") : t("下格");
      const leave = controls.needsParagraph ? t("另起一段") : t("退出");
      if (next.textContent !== forward) next.textContent = forward;
      if (exit.textContent !== leave) exit.textContent = leave;
    }
    refresh();
    const unsubscribe = subscribeLocale(refresh);

    const lifetime = new win.AbortController();
    const { signal } = lifetime;
    let tracking: AbortController | undefined;
    let press: { target: EventTarget | null; ready: boolean } | undefined;
    function cancel() {
      if (press) press.ready = false;
      tracking?.abort();
    }
    function start(down: PointerEvent) {
      cancel();
      press = { target: down.target, ready: false };
      if (
        !plain(down) ||
        !down.isPrimary ||
        view.compositionStarted ||
        view.composing ||
        view.contentDOM.querySelector(".tw-table-input[data-composing]")
      )
        return;
      const gesture = press;
      tracking = new win.AbortController();
      const watch = { signal: tracking.signal, passive: true, capture: true };
      const moved = (event: PointerEvent) =>
        Math.hypot(down.clientX - event.clientX, down.clientY - event.clientY) > 8;
      // Only observe a press. Leave native scrolling, selection and zoom alone.
      win.addEventListener("pointerdown", cancel, watch);
      win.addEventListener("pointercancel", cancel, watch);
      win.addEventListener("contextmenu", cancel, watch);
      win.addEventListener("scroll", cancel, watch);
      win.addEventListener("blur", cancel, { ...watch, capture: false });
      win.addEventListener(
        "pointermove",
        (event) => {
          if (down.pointerId === event.pointerId && moved(event)) cancel();
        },
        watch,
      );
      win.addEventListener(
        "pointerup",
        (up) => {
          gesture.ready =
            down.pointerId === up.pointerId &&
            plain(up) &&
            !moved(up) &&
            (down.pointerType !== "touch" || up.timeStamp - down.timeStamp < 500);
          tracking?.abort();
        },
        watch,
      );
    }

    dom.addEventListener("pointerdown", start, { signal, passive: true });
    view.contentDOM.addEventListener("compositionstart", cancel, { signal });
    dom.addEventListener(
      "mousedown",
      (event) => {
        // Don't blur the composing editor or dismiss the virtual keyboard.
        if (
          plain(event) &&
          (view.hasFocus ||
            view.root.activeElement?.matches(".tw-table-input") ||
            view.compositionStarted ||
            view.composing)
        ) {
          event.preventDefault();
        }
      },
      { signal },
    );
    dom.addEventListener(
      "click",
      (event) => {
        const prior = press;
        press = undefined;
        tracking?.abort();
        const button = event.target;
        if (
          !(button instanceof win.HTMLButtonElement) ||
          button.disabled ||
          !plain(event) ||
          event.detail > 1 ||
          !view.dom.contains(dom)
        )
          return;
        const keyboard =
          !event.detail && !(event as PointerEvent).pointerType && button.matches(":focus");
        if (!keyboard && prior && (!prior.ready || prior.target !== button)) return;
        const action = actionFor(button);
        if (!action || !run(view, action)) return;
        // A keyboard user may want to keep traversing from the same button.
        if (keyboard && button.isConnected && !button.disabled) return;
        if (!view.hasFocus) view.focus();
      },
      { signal },
    );

    return {
      dom,
      top: true,
      update(update) {
        if (update.state.field(field) !== update.startState.field(field)) {
          cancel();
          refresh();
        }
      },
      destroy() {
        cancel();
        unsubscribe();
        lifetime.abort();
      },
    };
  }
  return field;
}
