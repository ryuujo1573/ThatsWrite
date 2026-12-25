import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, placeholder as cmPlaceholder } from "@codemirror/view";
import { createMarkdownLanguage } from "./markdown/markdown-language.js";
import { createThreeModeDecorationPlugin } from "./plugins/decoration-engine.js";
import { thatsWriteKeymap } from "./plugins/keymap-and-commands.js";
import { getPluginMarkdownExtensions } from "./plugins/plugin-helpers.js";
import { createPureEditExtension } from "./plugins/pure-edit.js";
import { computeFormatState, isFormatStateEqual } from "./state/format-state.js";
import {
  editorModeField,
  externalValueAnnotation,
  placeholderCompartment,
  pointerSelectingField,
  readOnlyCompartment,
  setEditorModeEffect,
} from "./state/mode-compartment.js";
import { thatsWriteTheme } from "./theme/cm-theme.js";
import type {
  EditorMode,
  FormatState,
  ThatsWriteEditorInstance,
  ThatsWriteEditorOptions,
} from "./types.js";

/**
 * Normalizes CRLF line endings to LF while preserving document content.
 */
function normalizeMarkdown(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

/**
 * Creates a framework-agnostic ThatsWrite CodeMirror 6 editor instance.
 * Markdown text is the single source of truth across Pure Edit, Live Preview, and Source modes.
 */
export function createThatsWriteEditor(options: ThatsWriteEditorOptions): ThatsWriteEditorInstance {
  const initialMode: EditorMode = options.initialMode ?? "pure";
  const initialDoc = normalizeMarkdown(options.initialValue ?? "");
  const readOnly = options.readOnly ?? false;

  const plugins = options.plugins ?? [];
  const pluginMarkdownExts = getPluginMarkdownExtensions(plugins);
  const pluginCmExts = plugins.flatMap((p) => p.cmExtensions ?? []);

  let lastFormatState: FormatState | null = null;
  let lastMode: EditorMode = initialMode;

  const updateListener = EditorView.updateListener.of((update) => {
    if (update.docChanged && !update.transactions.every((tr) => tr.annotation(externalValueAnnotation))) {
      options.onChange?.(update.state.doc.toString());
    }

    const currentMode = update.state.field(editorModeField);
    const modeChanged = currentMode !== lastMode;
    if (modeChanged) {
      lastMode = currentMode;
      options.onModeChange?.(currentMode);
    }

    if (update.docChanged || update.selectionSet || modeChanged) {
      const nextFormat = computeFormatState(update.state, plugins);
      if (!lastFormatState || !isFormatStateEqual(lastFormatState, nextFormat)) {
        lastFormatState = nextFormat;
        options.onFormatStateChange?.(nextFormat);
      }
    }
  });

  const focusHandlers = EditorView.domEventHandlers({
    focus() {
      options.onFocus?.();
    },
    blur() {
      options.onBlur?.();
    },
  });

  const baseExtensions: Extension[] = [
    history(),
    keymap.of([...thatsWriteKeymap, ...defaultKeymap, ...historyKeymap]),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({
      "aria-label": options.ariaLabel ?? "Markdown 富文本编辑器",
      spellcheck: "false",
    }),
    readOnlyCompartment.of([
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
    ]),
    placeholderCompartment.of(options.placeholder ? cmPlaceholder(options.placeholder) : []),
    editorModeField.init(() => initialMode),
    pointerSelectingField,
    createMarkdownLanguage(pluginMarkdownExts),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    createThreeModeDecorationPlugin(plugins),
    createPureEditExtension(plugins),
    thatsWriteTheme,
    updateListener,
    focusHandlers,
    ...pluginCmExts,
  ];

  const state = EditorState.create({
    doc: initialDoc,
    extensions: baseExtensions,
  });

  const view = new EditorView({
    state,
    parent: options.parent,
  });

  // Emit initial format state
  lastFormatState = computeFormatState(view.state, plugins);
  options.onFormatStateChange?.(lastFormatState);

  return {
    view,
    getValue() {
      return view.state.doc.toString();
    },
    setValue(markdown: string, setOptions?: { resetHistory?: boolean }) {
      const normalized = normalizeMarkdown(markdown);
      if (normalized === view.state.doc.toString() && !setOptions?.resetHistory) {
        return;
      }
      if (setOptions?.resetHistory) {
        const currentMode = view.state.field(editorModeField);
        const currentReadOnly = view.state.readOnly;
        const freshState = EditorState.create({
          doc: normalized,
          extensions: baseExtensions,
        });
        view.setState(freshState);
        if (currentMode !== initialMode) {
          view.dispatch({ effects: setEditorModeEffect.of(currentMode) });
        }
        if (currentReadOnly !== readOnly) {
          view.dispatch({
            effects: readOnlyCompartment.reconfigure([
              EditorState.readOnly.of(currentReadOnly),
              EditorView.editable.of(!currentReadOnly),
            ]),
          });
        }
        const nextFormat = computeFormatState(view.state, plugins);
        if (!lastFormatState || !isFormatStateEqual(lastFormatState, nextFormat)) {
          lastFormatState = nextFormat;
          options.onFormatStateChange?.(nextFormat);
        }
        return;
      }
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: normalized },
        annotations: externalValueAnnotation.of(true),
      });
    },
    getMode() {
      return view.state.field(editorModeField);
    },
    setMode(mode: EditorMode) {
      if (view.state.field(editorModeField) === mode) return;
      // Dispatching a StateEffect keeps doc, selection, and undo history intact
      view.dispatch({
        effects: setEditorModeEffect.of(mode),
      });
    },
    setReadOnly(nextReadOnly: boolean) {
      view.dispatch({
        effects: readOnlyCompartment.reconfigure([
          EditorState.readOnly.of(nextReadOnly),
          EditorView.editable.of(!nextReadOnly),
        ]),
      });
    },
    getFormatState() {
      return computeFormatState(view.state, plugins);
    },
    focus() {
      view.focus();
    },
    destroy() {
      view.destroy();
    },
  };
}
