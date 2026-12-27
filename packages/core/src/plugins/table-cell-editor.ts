import { isolateHistory } from "@codemirror/commands";
import type { Annotation } from "@codemirror/state";
import { EditorView, runScopeHandlers, ViewPlugin } from "@codemirror/view";
import { subscribeLocale, t } from "../i18n.js";
import { historyInput, runHistory } from "../state/command-history.js";
import { formatCommandAnnotation, pointerSelectingField } from "../state/mode-compartment.js";
import { activeTableField, inputSpan, syncInput } from "./table-preview.js";

type Navigate = (view: EditorView, key: string, shift: boolean) => boolean;

function control(view: EditorView) {
  return view.contentDOM.querySelector<HTMLInputElement>(".tw-table-input");
}

function selection(input: HTMLInputElement) {
  const start = input.selectionStart ?? 0;
  const end = input.selectionEnd ?? start;
  return input.selectionDirection === "backward"
    ? ([end, start] as const)
    : ([start, end] as const);
}

function select(view: EditorView, input: HTMLInputElement) {
  const active = view.state.field(activeTableField);
  if (
    !active ||
    input.hasAttribute("data-composing") ||
    view.state.sliceDoc(active.from, active.to) !== input.value
  )
    return;
  const [start, end] = selection(input);
  const anchor = active.from + start;
  const head = active.from + end;
  const range = view.state.selection.main;
  if (range.anchor !== anchor || range.head !== head)
    view.dispatch({ selection: { anchor, head }, userEvent: "select.table" });
}

// Keep inline Markdown literal in the active cell. Insert only missing escapes,
// mapping both UTF-16 endpoints so a pipe typed mid-string leaves the caret after it.
function write(view: EditorView, input: HTMLInputElement, userEvent: string) {
  const { state } = view;
  const active = state.field(activeTableField);
  if (!active || state.field(pointerSelectingField)) return;
  const { from, to, cell } = active;
  const before = state.sliceDoc(from, to);
  const [start, end] = selection(input);
  let anchor = start,
    head = end;
  let insert = "";
  let escaped = false;
  for (let i = 0; i < input.value.length; i++) {
    const char = input.value[i]!;
    if (char === "|" && !escaped) {
      insert += "\\";
      if (i < start) anchor++;
      if (i < end) head++;
    }
    insert += char;
    escaped = char === "\\" && !escaped;
  }
  if (insert === before) {
    syncInput(view, input);
    return;
  }
  // Without optional outer delimiters, erasing an edge cell would shrink
  // the row. A leading block marker could also terminate the table.
  const line = state.doc.lineAt(from);
  const first = active.column === 0 && !state.sliceDoc(line.from, cell.from).includes("|");
  const prefix = first && /^(?:$|[\s#>+*\x60~<_-]|\d+[.)]|\[)/.test(insert) ? "|" : "";
  const suffix =
    cell.to === line.to && !insert.trim()
      ? "|"
      : escaped && to === cell.to && cell.to < line.to
        ? " "
        : "";
  const offset = from + prefix.length;
  const replacement = prefix + insert + suffix;
  // Localized changes allow CM to group consecutive typing and map unrelated marks.
  let left = 0,
    right = 0;
  while (left < before.length && before[left] === replacement[left]) left++;
  while (
    right < Math.min(before.length, replacement.length) - left &&
    before.at(-1 - right) === replacement.at(-1 - right)
  )
    right++;
  const annotations: Annotation<unknown>[] = [
    formatCommandAnnotation.of(true),
    inputSpan.of({ from: offset, to: offset + insert.length }),
  ];
  // The editor's command history carries exact endpoints when a replacement
  // or added delimiter cannot map back to the caret. Keep plain typing grouped.
  if (userEvent === "input.type.compose.start") annotations.push(isolateHistory.of("before"));
  else if (
    userEvent !== "input.type.compose" &&
    (userEvent === "input.paste" ||
      userEvent === "delete.cut" ||
      !state.selection.main.empty ||
      prefix ||
      suffix ||
      input.value !== insert)
  )
    annotations.push(isolateHistory.of("full"));
  view.dispatch({
    changes: {
      from: from + left,
      to: to - right,
      insert: replacement.slice(left, replacement.length - right),
    },
    selection: { anchor: offset + anchor, head: offset + head },
    userEvent,
    annotations,
  });
}

export function tableCellEditor(navigate: Navigate) {
  const plugin = ViewPlugin.define((view) => {
    const win = view.dom.ownerDocument.defaultView!;
    const lifetime = new win.AbortController();
    const { signal } = lifetime;
    const content = view.contentDOM;
    const unsubscribe = subscribeLocale(() => {
      for (const button of content.querySelectorAll(".tw-table-edit"))
        button.textContent = t("编辑表格");
      const active = view.state.field(activeTableField);
      if (active)
        control(view)?.setAttribute(
          "aria-label",
          t("第 {row} 行第 {column} 列", { row: active.row + 1, column: active.column + 1 }),
        );
    });

    // CM focuses its content after activation, commands and toolbar operations.
    // Wait for widget reconciliation, but stay inside the current user gesture.
    function focusCell() {
      queueMicrotask(() => {
        if (
          signal.aborted ||
          !view.hasFocus ||
          view.state.field(pointerSelectingField) ||
          view.composing ||
          view.compositionStarted
        )
          return;
        const active = view.state.field(activeTableField);
        if (!active) return;
        if (active.paused) {
          const buttons = content.querySelectorAll<HTMLButtonElement>(".tw-table-edit");
          for (const button of buttons) {
            const table = button.closest(".tw-table-grid")!;
            if (view.posAtDOM(table) === active.tableStart) {
              button.focus({ preventScroll: true });
              break;
            }
          }
          return;
        }
        const input = control(view);
        if (!input) return;
        input.focus({ preventScroll: true });
        syncInput(view, input);
        input.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      });
    }
    let leaving = false;
    content.addEventListener(
      "focus",
      () => {
        if (!leaving) focusCell();
      },
      { signal },
    );
    // The contenteditable parent precedes the first native control in the
    // tab order. Start native backwards traversal there to avoid a focus loop.
    function leaveBackwards() {
      leaving = true;
      view.focus();
      leaving = false;
    }
    function historyKey(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      if (!(event.metaKey || event.ctrlKey) || (key !== "z" && key !== "y")) return false;
      event.preventDefault();
      runHistory(view, key === "y" || event.shiftKey ? "redo" : "undo");
      return true;
    }

    content.addEventListener(
      "keydown",
      (event) => {
        if (
          !(event.target instanceof win.HTMLButtonElement) ||
          !event.target.matches(".tw-table-edit") ||
          !view.state.field(activeTableField)?.paused ||
          event.altKey ||
          event.defaultPrevented ||
          !event.cancelable ||
          event.isComposing ||
          event.keyCode === 229
        )
          return;
        if (event.metaKey || event.ctrlKey) historyKey(event);
        else if (event.key === "Tab" && event.shiftKey) leaveBackwards();
      },
      { signal },
    );

    function on<K extends keyof HTMLElementEventMap>(
      name: K,
      run: (event: HTMLElementEventMap[K], input: HTMLInputElement) => void,
    ) {
      content.addEventListener(
        name,
        (event) => {
          const input = event.target;
          if (
            input instanceof win.HTMLInputElement &&
            input.classList.contains("tw-table-input") &&
            content.contains(input) &&
            input.dataset.composing !== "obsolete" &&
            !event.defaultPrevented &&
            !view.state.field(pointerSelectingField) &&
            view.state.field(activeTableField)
          )
            run(event, input);
        },
        { signal },
      );
    }

    for (const name of ["select", "selectionchange", "keyup", "pointerup"] as const) {
      on(name, (_, input) => {
        if (view.root.activeElement === input) select(view, input);
      });
    }
    on("compositionstart", (_, input) => {
      input.dataset.composing = "start";
    });
    on("compositionend", (_, input) => {
      if (!input.hasAttribute("data-composing")) return;
      const started = input.dataset.composing === "start";
      delete input.dataset.composing;
      write(view, input, started ? "input.type.compose.start" : "input.type.compose");
      // A composed replacement ends inside the changed range. Record the
      // committed caret as the selection following this CM history group.
      view.dispatch({ selection: view.state.selection, userEvent: "select.table" });
    });
    on("input", (event, input) => {
      const type = (event as InputEvent).inputType;
      // A browser may apply a non-cancelable native history change after
      // beforeinput. Never send that stale DOM snapshot back as a local edit.
      if (type === "historyUndo" || type === "historyRedo") {
        syncInput(view, input);
        return;
      }
      let reason = "input.type";
      if (input.dataset.composing === "start") reason = "input.type.compose.start";
      else if (input.hasAttribute("data-composing")) reason = "input.type.compose";
      else if (type === "deleteByCut") reason = "delete.cut";
      else if (type === "insertFromPaste") reason = "input.paste";
      else if (type?.startsWith("delete")) reason = "delete";
      const before = view.state.doc;
      write(view, input, reason);
      if (reason === "input.type.compose.start" && before !== view.state.doc)
        input.dataset.composing = "active";
    });
    on("beforeinput", (event, input) => {
      if (event.isComposing || input.hasAttribute("data-composing")) return;
      select(view, input);
      const action = historyInput(event);
      if (action) {
        event.preventDefault();
        runHistory(view, action);
      } else if (event.inputType === "insertLineBreak" || event.inputType === "insertParagraph") {
        event.preventDefault();
        navigate(view, "Enter", false);
      }
    });
    on("paste", (event, input) => {
      const text = event.clipboardData?.getData("text/plain");
      if (!text || input.hasAttribute("data-composing")) return;
      event.preventDefault();
      select(view, input);
      input.setRangeText(
        text.replace(/\r\n?|\n/g, " "),
        input.selectionStart!,
        input.selectionEnd!,
        "end",
      );
      write(view, input, "input.paste");
    });
    on("keydown", (event, input) => {
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        input.hasAttribute("data-composing") ||
        event.altKey ||
        !event.cancelable
      )
        return;
      select(view, input);
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (historyKey(event)) return;
      if (mod && ["b", "i", "e", "s"].includes(key) && (key !== "s" || event.shiftKey)) {
        if (runScopeHandlers(view, event, "editor")) event.preventDefault();
      } else if (key === "enter") {
        event.preventDefault();
        navigate(view, mod ? "exit" : "Enter", event.shiftKey);
      } else if (!mod && ["Tab", "Escape", "ArrowUp", "ArrowDown"].includes(event.key)) {
        if (event.shiftKey && event.key !== "Tab") return;
        if (navigate(view, event.key, event.shiftKey || event.key === "ArrowUp"))
          event.preventDefault();
        else if (event.key === "Tab" && event.shiftKey) leaveBackwards();
      }
    });
    return {
      update(update) {
        const active = update.state.field(activeTableField);
        const previous = update.startState.field(activeTableField, false);
        if (active === previous && !update.selectionSet) return;
        // An external reset or history transaction supersedes a native IME
        // session. Retire the stale control before its final input can fire.
        if (
          previous &&
          active &&
          update.docChanged &&
          update.transactions.some((tr) => tr.docChanged && !tr.annotation(inputSpan)) &&
          update.startState.sliceDoc(previous.from, previous.to) !==
            update.state.sliceDoc(active.from, active.to)
        ) {
          const input = control(view);
          if (input?.hasAttribute("data-composing")) input.dataset.composing = "obsolete";
        }
        const focused = view.root.activeElement;
        if (focused?.matches(".tw-table-input") && content.contains(focused)) {
          // If the old control is removed, keep keyboard focus on the editor.
          queueMicrotask(() => {
            if (
              signal.aborted ||
              focused.isConnected ||
              view.root.activeElement !== content.ownerDocument.body
            )
              return;
            view.focus();
          });
        }
        if (active && view.hasFocus) focusCell();
      },
      destroy() {
        unsubscribe();
        lifetime.abort();
      },
    };
  });
  return [
    plugin,
    EditorView.updateListener.of((update) => {
      if (!update.state.field(activeTableField) || update.state.field(pointerSelectingField))
        return;
      const input = control(update.view);
      if (input) syncInput(update.view, input);
    }),
  ];
}
