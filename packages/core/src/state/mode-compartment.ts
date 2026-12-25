import { Annotation, Compartment, StateEffect, StateField } from "@codemirror/state";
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
 * Tracks whether the user is currently drag-selecting with the pointer.
 * In Live Preview mode, node marker expansion is paused during drag selection
 * to avoid layout jumps while sweeping across formatted spans.
 */
export const pointerSelectingField = StateField.define<boolean>({
  create() {
    return false;
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setPointerSelectingEffect)) {
        return effect.value;
      }
    }
    return value;
  },
});
