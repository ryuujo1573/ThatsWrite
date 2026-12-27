import {
  history,
  historyKeymap,
  invertedEffects,
  isolateHistory,
  redo,
  undo,
} from "@codemirror/commands";
import {
  type ChangeDesc,
  type EditorSelection,
  type Extension,
  Facet,
  Prec,
  StateEffect,
  Transaction,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { ThatsWritePlugin } from "../types.js";
import { formatCommandAnnotation } from "./mode-compartment.js";

// When CM inverts a history event again, it can only map a selection through
// the edit. A caret inside the inserted text cannot map back to a selected
// range. Carry both endpoints with the event, including across further inversions.
const commandSelection = StateEffect.define<{
  start: EditorSelection;
  target: EditorSelection;
  changes: ChangeDesc;
}>({
  map({ start, target, changes }, mapping) {
    // A non-history edit maps the two sides in different document coordinates.
    const mapped = changes.mapDesc(mapping);
    if (mapped.empty) return undefined;
    return {
      start: start.map(mapping),
      target: target.map(mapping.mapDesc(changes, true)),
      changes: mapped,
    };
  },
});

// This belongs to the editor, so recorded actions remain invertible even
// after their plugin is removed. Normal typing keeps CM's history grouping.
const commandHistory = invertedEffects.of((tr) => {
  const effect = tr.effects.find((item) => item.is(commandSelection));
  if (effect) {
    const { start, target } = effect.value;
    return [
      commandSelection.of({ start: target, target: start, changes: tr.changes.invertedDesc }),
    ];
  }
  if (
    !tr.docChanged ||
    !tr.selection ||
    !tr.annotation(formatCommandAnnotation) ||
    tr.annotation(isolateHistory) !== "full"
  )
    return [];
  return [
    commandSelection.of({
      start: tr.newSelection,
      target: tr.startState.selection,
      changes: tr.changes.invertedDesc,
    }),
  ];
});

type HistoryAction = "undo" | "redo";
const provider = Facet.define<NonNullable<ThatsWritePlugin["history"]>>();
const local = { undo, redo };

// Resolve at event time. Widgets can outlive a plugin reconfiguration.
export function runHistory(view: EditorView, action: HistoryAction): boolean {
  if (
    view.state.readOnly ||
    !view.state.facet(EditorView.editable) ||
    view.composing ||
    view.compositionStarted
  )
    return false;
  const commands = view.state.facet(provider)[0];
  if (!commands) return local[action](view);
  commands[action](view);
  return true; // The provider owns the event even when its stack is empty.
}

export function historyInput(event: InputEvent): HistoryAction | null {
  if (event.isComposing || event.defaultPrevented) return null;
  if (event.inputType === "historyUndo") return "undo";
  if (event.inputType === "historyRedo") return "redo";
  return null;
}

// A provider owns the shortcut even when its stack is empty. Letting CM
// try another binding or the browser's DOM history can replay stale text.
const replay = (action: HistoryAction) => (view: EditorView) => {
  runHistory(view, action);
  return true;
};
const providerKeys = Prec.highest([
  keymap.of([
    { key: "Mod-z", run: replay("undo"), shift: replay("redo") },
    { key: "Mod-y", run: replay("redo") },
  ]),
  EditorView.domEventHandlers({
    beforeinput(event, view) {
      const action = historyInput(event);
      if (!action) return false;
      runHistory(view, action);
      return true;
    },
  }),
]);

// Keep a single field across ordinary plugin changes. Dropping the field
// at a provider boundary prevents raw CM undo/redo from reaching old edits.
const nativeHistory = [history(), commandHistory, keymap.of(historyKeymap)];
export function historyExtensions(plugins: readonly ThatsWritePlugin[]): Extension {
  const commands = plugins.find((plugin) => plugin.history)?.history;
  return commands ? [provider.of(commands), providerKeys] : nativeHistory;
}

// CM history transactions bypass filters. Add any needed correction before
// drawing, so observers receive a single update with the final selection.
export function dispatchWithHistory(transactions: readonly Transaction[], view: EditorView) {
  const tr = transactions.at(-1);
  if (tr?.docChanged && (tr.isUserEvent("undo") || tr.isUserEvent("redo"))) {
    const restoration = tr.effects.find((item) => item.is(commandSelection));
    const target = restoration?.value.target;
    const selection = target && !tr.newSelection.eq(target) ? target : undefined;

    // A native checkbox can have focus while the text caret is many pages
    // away. Follow the control when replaying its edit, keeping the caret.
    const active = view.root.activeElement;
    const label = active?.matches("input.tw-task-checkbox:enabled") ? active.parentElement : null;
    const task =
      label && label.closest(".cm-editor") === view.dom && view.contentDOM.contains(label)
        ? transactions.reduce((pos, step) => step.changes.mapPos(pos), view.posAtDOM(label))
        : null;
    if (selection || task !== null) {
      const correction = tr.state.update({
        selection,
        scrollIntoView: task === null,
        effects: task !== null ? EditorView.scrollIntoView(task) : [],
        annotations: Transaction.addToHistory.of(false),
        filter: false,
      });
      view.update([...transactions, correction]);
      return;
    }
  }
  view.update(transactions);
}
