import { isolateHistory } from "@codemirror/commands";
import { EditorState, Prec, StateField, Transaction } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { externalValueAnnotation, type ThatsWritePlugin } from "@thatswrite/core";
import { YSyncConfig, ySync, ySyncAnnotation, ySyncFacet, type YRange } from "y-codemirror.next";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { presence } from "./presence.js";
import "./cursors.css";

// Run before ySync so the old selection still refers to the old Y.Text.
const localHistory = ViewPlugin.define((view) => {
  const sync = view.state.facet(ySyncFacet);
  const manager = new Y.UndoManager(sync.ytext, { trackedOrigins: new Set([sync]) });
  const selections = new WeakMap<object, YRange>();
  let before: YRange;
  let splitNext = false;
  manager.on("stack-item-added", ({ stackItem }) => selections.set(stackItem, before));
  return {
    update(update: ViewUpdate) {
      if (!update.docChanged) return;
      if (update.transactions.some((tr) => tr.annotation(ySyncAnnotation) === sync)) {
        manager.stopCapturing();
        return;
      }
      before = sync.toYRange(update.startState.selection.main);
      const isolation = update.transactions.map((tr) => tr.annotation(isolateHistory));
      if (splitNext || isolation.includes("before") || isolation.includes("full")) {
        manager.stopCapturing();
      }
      splitNext = isolation.includes("after") || isolation.includes("full");
    },
    replay(action: "undo" | "redo") {
      if (
        manager.doc.isDestroyed ||
        view.state.readOnly ||
        !view.state.facet(EditorView.editable) ||
        view.composing ||
        view.compositionStarted
      )
        return false;
      before = sync.toYRange(view.state.selection.main);
      const item = manager[action]();
      if (!item) return false;
      const range = selections.get(item);
      if (range) {
        view.dispatch({ selection: sync.fromYRange(range), scrollIntoView: true });
      }
      return true;
    },
    destroy() {
      manager.destroy();
    },
  };
});

export function undo(view: EditorView): boolean {
  return view.plugin(localHistory)?.replay("undo") ?? false;
}

export function redo(view: EditorView): boolean {
  return view.plugin(localHistory)?.replay("redo") ?? false;
}

/** Mount one plugin per editing session after the initial document sync. */
export function createCollaborationPlugin(doc: Y.Doc, awareness: Awareness): ThatsWritePlugin {
  if (awareness.doc !== doc || doc.isDestroyed) throw new Error("Invalid collaboration session");
  const text = doc.getText("markdown");
  const sync = new YSyncConfig(text, awareness);
  const initialDocument = StateField.define<null>({
    create(state) {
      // ySync assumes identical offsets. Never seed or overwrite the room from the editor.
      if (
        doc.isDestroyed ||
        text.length !== state.doc.length ||
        text.toString() !== state.doc.toString()
      ) {
        throw new Error("Editor and collaborative Markdown must match at mount");
      }
      return null;
    },
    update: () => null,
  });
  // CM runs transaction filters in reverse precedence order. Annotate before
  // Pure Edit sees the incoming delta, including deltas from Y.UndoManager.
  const incoming = Prec.lowest(
    EditorState.transactionFilter.of((tr) => {
      if (!tr.docChanged) return tr;
      if (doc.isDestroyed) return [];
      if (tr.annotation(ySyncAnnotation) === sync)
        return [
          tr,
          { annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)] },
        ];
      // A stale React value must never replace the shared text.
      return tr.annotation(externalValueAnnotation) ? [] : tr;
    }),
  );
  return {
    name: "collaboration",
    history: { undo, redo },
    cmExtensions: [
      initialDocument,
      incoming,
      ySyncFacet.of(sync),
      localHistory,
      ySync,
      presence(sync, awareness),
    ],
  };
}
