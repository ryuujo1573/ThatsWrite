import { Annotation, Compartment, StateEffect, StateField, Transaction } from "@codemirror/state";
import type { EditorMode } from "../types.js";

export const setEditorModeEffect = StateEffect.define<EditorMode>();
export const setPointerSelectingEffect = StateEffect.define<boolean>();

/**
 * Marks transactions created by toolbar / shortcut formatting commands so that
 * Pure Edit's minimal-escape filter never escapes programmatic formatting.
 */
export const formatCommandAnnotation = Annotation.define<boolean>();

/**
 * Marks transactions created by external `setValue()` calls.
 */
export const externalValueAnnotation = Annotation.define<boolean>();

export const readOnlyCompartment = new Compartment();
export const placeholderCompartment = new Compartment();

export function createEditorModeField(initialMode: EditorMode) {
  return StateField.define<EditorMode>({
    create() {
      return initialMode;
    },
    update(value, tr) {
      for (const effect of tr.effects) {
        if (effect.is(setEditorModeEffect)) {
          return effect.value;
        }
      }
      return value;
    },
  });
}

export const editorModeField = createEditorModeField("pure");

/**
 * Decide before block decorations are computed so the first drag transaction
 * cannot change the geometry underneath the native selection.
 */
export const pointerSelectingField = StateField.define<boolean>({
  create() {
    return false;
  },
  update(value, tr) {
    if (tr.docChanged || tr.reconfigured || tr.effects.some((e) => e.is(setEditorModeEffect))) {
      return false;
    }
    if (tr.startState.readOnly || tr.startState.field(editorModeField) === "source") return false;
    for (const effect of tr.effects) {
      if (effect.is(setPointerSelectingEffect)) {
        return effect.value;
      }
    }
    if (!tr.selection) return value;
    // Native selection handles can report plain "select" without a pointer
    // event. Keyboard movement requests scrolling, widget commands set no tag.
    const native = tr.annotation(Transaction.userEvent) === "select" && !tr.scrollIntoView;
    return (tr.isUserEvent("select.pointer") || native) && (value || !tr.selection.main.empty);
  },
});
