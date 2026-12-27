import {
  t,
  createThatsWriteEditor,
  EMPTY_FORMAT_STATE,
  HIGHLIGHT_PLUGIN_NAME,
  hasPlugin,
  type EditorMode,
  type FormatState,
  type ThatsWriteEditorInstance,
  type ThatsWritePlugin,
} from "@thatswrite/core";
import { Info } from "lucide-react";
import {
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useReducer,
  useRef,
  useState,
} from "react";
import { useLocale } from "../hooks/use-locale.js";
import { DEFAULT_MODE_STORAGE_KEY, useModeStorage } from "../hooks/use-mode-storage.js";
import { Toolbar } from "./Toolbar.js";

type EditorView = ThatsWriteEditorInstance["view"];

export const DEFAULT_HINT_STORAGE_KEY = "thatswrite:mode-hint-dismissed";

function readHintDismissed(key: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeHintDismissed(key: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, "1");
  } catch {
    // Ignore storage errors
  }
}

export interface ThatsWriteEditorProps {
  /** Active instance for host commands. Cleared when the editor unmounts. */
  ref?: Ref<ThatsWriteEditorInstance | null>;
  value?: string;
  defaultValue?: string;
  onChange?: (markdown: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  mode?: EditorMode;
  defaultMode?: EditorMode;
  onModeChange?: (mode: EditorMode) => void;
  storageKey?: string;
  hintStorageKey?: string;
  showModeHint?: boolean;
  showToolbar?: boolean;
  plugins?: readonly ThatsWritePlugin[];
  className?: string;
  ariaLabel?: string;
}

/**
 * React 19 Markdown-SSOT WYSIWYG editor with Pure Edit / Live Preview / Source modes.
 * Defaults to strict CommonMark + GFM when `plugins` is omitted or empty.
 */
export function ThatsWriteEditor({
  ref,
  value,
  defaultValue = "",
  onChange,
  readOnly = false,
  placeholder,
  mode: controlledMode,
  defaultMode = "pure",
  onModeChange,
  storageKey = DEFAULT_MODE_STORAGE_KEY,
  hintStorageKey = DEFAULT_HINT_STORAGE_KEY,
  showModeHint = true,
  showToolbar = true,
  plugins,
  className,
  ariaLabel,
}: ThatsWriteEditorProps) {
  useLocale();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<ThatsWriteEditorInstance | null>(null);
  const [editorView, setEditorView] = useState<EditorView | null>(null);
  useImperativeHandle<ThatsWriteEditorInstance | null, ThatsWriteEditorInstance | null>(
    ref,
    () => instanceRef.current,
    [editorView],
  );
  const [formatState, setFormatState] = useState<FormatState>(EMPTY_FORMAT_STATE);
  const [hasFocused, setHasFocused] = useState(false);
  const [hintDismissed, setHintDismissed] = useState<boolean>(() =>
    readHintDismissed(hintStorageKey),
  );

  const [activeMode, setActiveMode] = useModeStorage({
    storageKey,
    defaultMode,
    controlledMode,
    onModeChange,
  });

  const showHighlight = hasPlugin(plugins, HIGHLIGHT_PLUGIN_NAME);

  // Keep latest values in refs so callbacks/props stay fresh without unwanted re-mounts
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Popovers read CM state. Prop updates can change available commands or
  // document content after render without changing formatting.
  const [, refreshToolbar] = useReducer((n: number) => n + 1, 0);

  const latestValueRef = useRef(value ?? defaultValue);
  if (value !== undefined) {
    latestValueRef.current = value;
  }

  const latestModeRef = useRef(activeMode);
  latestModeRef.current = activeMode;

  const latestReadOnlyRef = useRef(readOnly);
  latestReadOnlyRef.current = readOnly;

  const latestPlaceholderRef = useRef(placeholder);
  latestPlaceholderRef.current = placeholder;

  const latestAriaLabelRef = useRef(ariaLabel);
  latestAriaLabelRef.current = ariaLabel;

  const latestPluginsRef = useRef(plugins);
  latestPluginsRef.current = plugins;

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    const instance = createThatsWriteEditor({
      parent,
      initialValue: latestValueRef.current,
      initialMode: latestModeRef.current,
      readOnly: latestReadOnlyRef.current,
      placeholder: latestPlaceholderRef.current,
      ariaLabel: latestAriaLabelRef.current,
      plugins: latestPluginsRef.current,
      onChange(markdown) {
        latestValueRef.current = markdown;
        onChangeRef.current?.(markdown);
      },
      onFormatStateChange(nextState) {
        setFormatState(nextState);
      },
      onFocus() {
        setHasFocused(true);
      },
    });

    instanceRef.current = instance;
    setEditorView(instance.view);

    return () => {
      latestValueRef.current = instance.getValue();
      instance.destroy();
      instanceRef.current = null;
      setEditorView(null);
    };
  }, []);

  useEffect(() => {
    const instance = instanceRef.current;
    if (!instance) return;
    const before = instance.view.state;
    instance.setPlugins(plugins ?? []);
    if (instance.view.state !== before) refreshToolbar();
  }, [plugins]);

  useEffect(() => {
    instanceRef.current?.setLabels({ ariaLabel, placeholder });
  }, [ariaLabel, placeholder]);

  // Sync controlled `value`
  useEffect(() => {
    if (value === undefined) return;
    const instance = instanceRef.current;
    if (!instance) return;
    if (instance.getValue() !== value) {
      instance.setValue(value);
      refreshToolbar();
    }
  }, [value]);

  // Sync active mode (preserving document, selection, and undo history)
  useEffect(() => {
    const instance = instanceRef.current;
    if (!instance) return;
    if (instance.getMode() !== activeMode) {
      instance.setMode(activeMode);
    }
  }, [activeMode]);

  // Sync readOnly state
  useEffect(() => {
    const instance = instanceRef.current;
    if (!instance) return;
    instance.setReadOnly(readOnly);
  }, [readOnly]);

  // Re-check hint dismissed if hintStorageKey changes
  useEffect(() => {
    setHintDismissed(readHintDismissed(hintStorageKey));
  }, [hintStorageKey]);

  const handleModeSelect = useCallback(
    (nextMode: EditorMode) => {
      setActiveMode(nextMode);
      instanceRef.current?.focus();
    },
    [setActiveMode],
  );

  const handleDismissHint = useCallback(() => {
    setHintDismissed(true);
    writeHintDismissed(hintStorageKey);
  }, [hintStorageKey]);

  const shouldShowHint = showModeHint && !readOnly && hasFocused && !hintDismissed;
  const rootClassName = className ? `tw-editor ${className}` : "tw-editor";

  return (
    <div
      className={rootClassName}
      data-mode={activeMode}
      data-readonly={readOnly ? "true" : "false"}
    >
      {showToolbar ? (
        <Toolbar
          editorView={editorView}
          plugins={plugins}
          formatState={formatState}
          mode={activeMode}
          readOnly={readOnly}
          showHighlight={showHighlight}
          onModeChange={handleModeSelect}
        />
      ) : null}

      {shouldShowHint ? (
        <div className="tw-mode-hint" role="status" aria-live="polite">
          <span className="tw-mode-hint-text">
            <Info size={14} aria-hidden="true" />
            <span>{t("可在此切换编辑模式：纯编辑 / 实时预览 / 源代码")}</span>
          </span>
          <button type="button" className="tw-mode-hint-dismiss" onClick={handleDismissHint}>
            {t("知道了")}
          </button>
        </div>
      ) : null}

      <div ref={containerRef} className="tw-editor-body" />
    </div>
  );
}
