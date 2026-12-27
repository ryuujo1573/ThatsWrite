import { defaultKeymap } from "@codemirror/commands";
import { syntaxHighlighting, syntaxTree } from "@codemirror/language";
import {
  Compartment,
  EditorState,
  type StateEffect,
  StateField,
  Transaction,
  type Extension,
} from "@codemirror/state";
import { EditorView, keymap, placeholder as cmPlaceholder, ViewPlugin } from "@codemirror/view";
import { refreshLocale } from "./editor-locale.js";
import { subscribeLocale, t } from "./i18n.js";
import { createMarkdownLanguage } from "./markdown/markdown-language.js";
import { createThreeModeDecorationPlugin } from "./plugins/decoration-engine.js";
import { thatsWriteKeymap } from "./plugins/keymap-and-commands.js";
import { getPluginMarkdownExtensions } from "./plugins/plugin-helpers.js";
import { createPureEditExtension } from "./plugins/pure-edit.js";
import {
  dispatchWithHistory,
  historyExtensions,
  historyInput,
  runHistory,
} from "./state/command-history.js";
import { computeFormatState, isFormatStateEqual } from "./state/format-state.js";
import {
  editorModeField,
  externalValueAnnotation,
  placeholderCompartment,
  pointerSelectingField,
  readOnlyCompartment,
  setEditorModeEffect,
} from "./state/mode-compartment.js";
import { thatsWriteHighlightStyle, thatsWriteTheme } from "./theme/cm-theme.js";
import type {
  EditorMode,
  FormatState,
  ThatsWriteEditorInstance,
  ThatsWriteEditorOptions,
  ThatsWritePlugin,
} from "./types.js";

/**
 * Normalizes CRLF line endings to LF while preserving document content.
 */
function normalizeMarkdown(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

function sameItems<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((item, i) => item === right[i]);
}

function getLanguageResolvers(plugins: readonly ThatsWritePlugin[]) {
  return plugins.flatMap((plugin) => plugin.resolveCodeLanguage ?? []);
}

function accessMode(readOnly: boolean): Extension {
  if (!readOnly) return [];
  return [
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    // Markdown's Enter and Backspace key bindings can dispatch even on a
    // non-editable DOM node. Retain navigation and host-supplied setValue.
    EditorState.transactionFilter.of((tr) =>
      tr.docChanged && !tr.annotation(externalValueAnnotation) && !tr.annotation(Transaction.remote)
        ? []
        : tr,
    ),
  ];
}

// CM ignores native widget keys, and panels sit outside the content DOM.
// Listen on this view only, leaving ordinary typing and native control keys alone.
const widgetHistory = ViewPlugin.define((view) => {
  const platform = view.dom.ownerDocument.defaultView?.navigator.platform ?? "";
  const apple = /Mac|iPad|iPhone|iPod/.test(platform);

  function focusedControl(event: Event) {
    const target = view.root.activeElement;
    return (
      target &&
      target === event.target &&
      target.closest(".cm-editor") === view.dom &&
      target.matches(
        ".cm-content .tw-task-checkbox-wrap > input.tw-task-checkbox[type=checkbox]:enabled, " +
          ".cm-content .tw-table-edit:enabled, " +
          ".cm-panels .tw-table-controls button:enabled",
      )
    );
  }

  function keydown(event: KeyboardEvent) {
    const mod = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (
      !mod ||
      event.defaultPrevented ||
      !event.cancelable ||
      event.altKey ||
      event.isComposing ||
      event.keyCode === 229 ||
      !focusedControl(event)
    ) {
      return;
    }

    const key = event.key.toLowerCase();
    if (key !== "z" && !(key === "y" && !apple && !event.shiftKey)) return;
    if (runHistory(view, key === "y" || event.shiftKey ? "redo" : "undo")) event.preventDefault();
  }

  function beforeinput(event: InputEvent) {
    const action = historyInput(event);
    if (action && focusedControl(event) && runHistory(view, action)) event.preventDefault();
  }

  view.dom.addEventListener("keydown", keydown);
  view.dom.addEventListener("beforeinput", beforeinput);
  return {
    destroy() {
      view.dom.removeEventListener("keydown", keydown);
      view.dom.removeEventListener("beforeinput", beforeinput);
    },
  };
});

/**
 * Creates a framework-agnostic ThatsWrite CodeMirror 6 editor instance.
 * Markdown text is the single source of truth across Pure Edit, Live Preview, and Source modes.
 */
export function createThatsWriteEditor(options: ThatsWriteEditorOptions): ThatsWriteEditorInstance {
  let { ariaLabel, placeholder } = options;
  const contentLabel = () => ariaLabel ?? t("Markdown 富文本编辑器");
  const labelField = StateField.define<string>({
    create: contentLabel,
    update(value, tr) {
      return tr.effects.find((effect) => effect.is(refreshLocale))?.value ?? value;
    },
  });
  const placeholderExtension = () => (placeholder ? cmPlaceholder(placeholder) : []);
  const localeUpdates = ViewPlugin.define((view) => ({
    destroy: subscribeLocale(() => {
      view.dispatch({
        effects: refreshLocale.of(contentLabel()),
        annotations: Transaction.addToHistory.of(false),
      });
    }),
  }));

  const initialMode: EditorMode = options.initialMode ?? "pure";
  const initialDoc = normalizeMarkdown(options.initialValue ?? "");
  const pluginSlot = new Compartment();
  let plugins: readonly ThatsWritePlugin[] = [...(options.plugins ?? [])];
  let grammar = getPluginMarkdownExtensions(plugins);
  let resolvers = getLanguageResolvers(plugins);
  let allowCode = !plugins.some((plugin) => plugin.allowCodeHighlight === false);
  let language = createMarkdownLanguage(grammar, resolvers, allowCode);

  function pluginExtensions(): Extension {
    return [
      historyExtensions(plugins),
      language,
      createThreeModeDecorationPlugin(plugins),
      createPureEditExtension(plugins),
      plugins.flatMap((plugin) => plugin.cmExtensions ?? []),
    ];
  }

  let lastFormatState: FormatState | null = null;
  let lastMode: EditorMode = initialMode;

  const updateListener = EditorView.updateListener.of((update) => {
    if (
      update.docChanged &&
      !update.transactions.every((tr) => tr.annotation(externalValueAnnotation))
    ) {
      options.onChange?.(update.state.doc.toString());
    }

    const currentMode = update.state.field(editorModeField);
    const modeChanged = currentMode !== lastMode;
    if (modeChanged) {
      lastMode = currentMode;
      options.onModeChange?.(currentMode);
    }

    if (
      update.docChanged ||
      update.selectionSet ||
      modeChanged ||
      syntaxTree(update.startState) !== syntaxTree(update.state) ||
      update.transactions.some((tr) => tr.reconfigured)
    ) {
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

  function extensions(mode: EditorMode, readOnly: boolean): Extension {
    return [
      widgetHistory,
      keymap.of([...thatsWriteKeymap, ...defaultKeymap]),
      EditorView.lineWrapping,
      EditorView.perLineTextDirection.of(true),
      EditorView.editorAttributes.compute([editorModeField], (state) => ({
        "data-tw-mode": state.field(editorModeField),
      })),
      labelField,
      localeUpdates,
      EditorView.contentAttributes.compute([labelField], (state) => ({
        "aria-label": state.field(labelField),
        spellcheck: "false",
      })),
      readOnlyCompartment.of(accessMode(readOnly)),
      placeholderCompartment.of(placeholderExtension()),
      editorModeField.init(() => mode),
      pointerSelectingField,
      pluginSlot.of(pluginExtensions()),
      syntaxHighlighting(thatsWriteHighlightStyle, { fallback: true }),
      thatsWriteTheme,
      updateListener,
      focusHandlers,
    ];
  }

  const state = EditorState.create({
    doc: initialDoc,
    extensions: extensions(initialMode, options.readOnly ?? false),
  });

  const view = new EditorView({
    state,
    parent: options.parent,
    dispatchTransactions: dispatchWithHistory,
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
          extensions: extensions(currentMode, currentReadOnly),
        });
        view.setState(freshState);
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
    setPlugins(nextPlugins) {
      if (sameItems(plugins, nextPlugins)) return;
      plugins = [...nextPlugins];
      // A visual-only toggle should not invalidate the incremental Markdown parse.
      const nextGrammar = getPluginMarkdownExtensions(plugins);
      const nextResolvers = getLanguageResolvers(plugins);
      const nextAllowCode = !plugins.some((plugin) => plugin.allowCodeHighlight === false);
      if (
        allowCode !== nextAllowCode ||
        !sameItems(grammar, nextGrammar) ||
        !sameItems(resolvers, nextResolvers)
      ) {
        grammar = nextGrammar;
        resolvers = nextResolvers;
        allowCode = nextAllowCode;
        language = createMarkdownLanguage(grammar, resolvers, allowCode);
      }
      view.dispatch({ effects: pluginSlot.reconfigure(pluginExtensions()) });
    },
    setLabels(labels) {
      if (ariaLabel === labels.ariaLabel && placeholder === labels.placeholder) return;
      const placeholderChanged = placeholder !== labels.placeholder;
      ({ ariaLabel, placeholder } = labels);
      const effects: StateEffect<unknown>[] = [refreshLocale.of(contentLabel())];
      if (placeholderChanged)
        effects.push(placeholderCompartment.reconfigure(placeholderExtension()));
      view.dispatch({ effects, annotations: Transaction.addToHistory.of(false) });
    },
    setReadOnly(nextReadOnly: boolean) {
      if (view.state.readOnly === nextReadOnly) return;
      view.dispatch({
        effects: readOnlyCompartment.reconfigure(accessMode(nextReadOnly)),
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
