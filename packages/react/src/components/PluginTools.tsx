import {
  t,
  CALLOUT_LABELS,
  CALLOUT_PLUGIN_NAME,
  CODE_BLOCK_PLUGIN_NAME,
  MATH_BLOCK_PLUGIN_NAME,
  MERMAID_BLOCK_PLUGIN_NAME,
  TABLE_EDITING_PLUGIN_NAME,
  TASK_LIST_PLUGIN_NAME,
  getCodeBlockLanguage,
  getEditorTaskProgress,
  hasPlugin,
  insertCallout,
  insertCodeBlock,
  insertTable,
  isCodeBlockSupported,
  setCodeBlockLanguage,
  setTaskCompletion,
  type CalloutKind,
  type ThatsWriteEditorInstance,
  type ThatsWritePlugin,
} from "@thatswrite/core";
import { CircleCheck, CircleDashed, Network, Plus, Sigma, Table2 } from "lucide-react";
import { type FormEvent, useId, useLayoutEffect, useState } from "react";
import { Button, Dialog, Popover } from "react-aria-components";
import { useLocale } from "../hooks/use-locale.js";
import { EditorDialogTrigger, useEditorPopover } from "./EditorDialogTrigger.js";
import { PopoverError } from "./LinkImagePopover.js";

type EditorView = ThatsWriteEditorInstance["view"];
type ToolSection = "callout" | "insert" | "language" | "tasks";

interface PluginToolsProps {
  view: EditorView | null;
  plugins?: readonly ThatsWritePlugin[];
  readOnly: boolean;
}

const kinds = Object.keys(CALLOUT_LABELS) as CalloutKind[];

export function PluginTools({ view, plugins, readOnly }: PluginToolsProps) {
  useLocale();
  const { open, setOpen, triggerRef, scrollRef, returnFocus, restoreFocus } = useEditorPopover();
  const languageId = useId();
  const errorId = useId();
  const [error, setError] = useState<{
    section: ToolSection;
    message: () => string;
    invalid?: boolean;
  } | null>(null);
  const callouts = hasPlugin(plugins, CALLOUT_PLUGIN_NAME);
  const tables = hasPlugin(plugins, TABLE_EDITING_PLUGIN_NAME);
  const math = hasPlugin(plugins, MATH_BLOCK_PLUGIN_NAME);
  const mermaid = hasPlugin(plugins, MERMAID_BLOCK_PLUGIN_NAME);
  const tasks = hasPlugin(plugins, TASK_LIST_PLUGIN_NAME);
  const code = hasPlugin(plugins, CODE_BLOCK_PLUGIN_NAME);
  const hasTools = callouts || tables || tasks || math || mermaid || code;
  const available = !!view && hasTools && (!readOnly || tasks);

  useLayoutEffect(() => {
    if (!open) return;
    if (!available) {
      // The trigger is disabled or gone. Stay in this editor without opening
      // the keyboard, and don't steal focus if the host already moved it.
      const target =
        view?.dom
          .closest(".tw-editor")
          ?.querySelector<HTMLButtonElement>('.tw-mode-btn[aria-pressed="true"]:enabled') ??
        view?.scrollDOM ??
        null;
      returnFocus.current = target;
      if (target && target.ownerDocument.activeElement === target.ownerDocument.body) {
        target.focus({ preventScroll: true });
      }
      setOpen(false);
      setError(null);
      return;
    }
    // Read-only progress removes the input and hides all action buttons.
    const dialog = scrollRef.current;
    if (readOnly && dialog) {
      const { activeElement, body } = dialog.ownerDocument;
      if (activeElement === body || dialog.contains(activeElement)) {
        dialog.focus({ preventScroll: true });
      }
    }
  }, [open, available, readOnly, view]);

  if (!hasTools) return null;

  const progress = tasks && view && open ? getEditorTaskProgress(view) : null;
  const language = code && view && open ? getCodeBlockLanguage(view) : null;

  function feedback(section: ToolSection) {
    return error?.section === section ? <PopoverError id={errorId} feedback={error} /> : null;
  }

  function submitLanguage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Portal events still bubble through the React tree to a host form.
    event.stopPropagation();
    if (!view || readOnly || view.state.readOnly) return;
    if (getCodeBlockLanguage(view) !== language) {
      setError({ section: "language", message: () => t("当前代码块已变化，请确认语言后再提交。") });
      return;
    }
    const input = event.currentTarget.elements.namedItem("language") as HTMLInputElement;
    const name = input.value.trim();
    if ((name && !/^\w[\w.+#-]*$/.test(name)) || !isCodeBlockSupported(name)) {
      setError({
        section: "language",
        invalid: true,
        message: () => t("请填写普通代码语言，例如 ts、python 或 c++。"),
      });
      input.focus({ preventScroll: true });
      return;
    }
    if (language === null) {
      run(
        "language",
        (target) => insertCodeBlock(target, name),
        () => t("请将光标放在普通段落或空行，避免截断现有区块。"),
      );
    } else {
      run(
        "language",
        (target) => name === language || setCodeBlockLanguage(target, name),
        () => t("保留行高亮时需要指定语言。请检查围栏标记。"),
      );
    }
  }

  function run(
    section: ToolSection,
    command: (target: EditorView) => boolean,
    reason: () => string,
  ) {
    if (!view || readOnly) return;
    if (!command(view)) {
      setError({ section, message: reason });
      return;
    }
    returnFocus.current = view.contentDOM;
    setOpen(false);
  }

  return (
    <EditorDialogTrigger
      isOpen={open && available}
      onOpenChange={(next) => {
        returnFocus.current = null;
        setOpen(next);
        setError(null);
      }}
    >
      <Button
        ref={triggerRef}
        aria-haspopup="dialog"
        className="tw-toolbar-btn tw-tools-trigger"
        aria-label={readOnly && tasks ? t("任务进度（只读）") : t("插件工具")}
        isDisabled={!available}
      >
        {readOnly && tasks ? (
          <CircleCheck size={16} aria-hidden="true" />
        ) : (
          <Plus size={16} aria-hidden="true" />
        )}
        <span className="tw-tool-label">{readOnly && tasks ? t("进度") : t("工具")}</span>
      </Button>
      <Popover
        className="tw-popover"
        placement="bottom end"
        offset={8}
        scrollRef={scrollRef}
        restoreFocus={restoreFocus}
      >
        <Dialog
          ref={scrollRef}
          className="tw-popover-dialog tw-tools"
          aria-label={readOnly ? t("任务进度") : t("插件工具")}
        >
          {callouts && (
            <section hidden={readOnly}>
              <div className="tw-tool-heading">
                <span>{t("提示块")}</span>
                <span>{t("应用到当前行或选区")}</span>
              </div>
              <div className="tw-callout-options">
                {kinds.map((kind) => (
                  <button
                    type="button"
                    key={kind}
                    className="tw-tool-option"
                    data-callout={kind}
                    title={`> [!${kind}]`}
                    disabled={readOnly}
                    onClick={() =>
                      run(
                        "callout",
                        (target) => insertCallout(target, kind),
                        () => t("请在普通段落中操作，或完整选中表格、列表等区块。"),
                      )
                    }
                  >
                    <span className="tw-callout-title">{CALLOUT_LABELS[kind]}</span>
                  </button>
                ))}
              </div>
              {feedback("callout")}
            </section>
          )}
          {(tables || math || mermaid) && (
            <section hidden={readOnly}>
              <div className="tw-tool-heading">
                <span>{t("插入")}</span>
              </div>
              {tables && (
                <button
                  type="button"
                  className="tw-tool-option"
                  disabled={readOnly}
                  onClick={() =>
                    run("insert", insertTable, () => t("请将光标移到普通段落或空行，再插入表格。"))
                  }
                >
                  <Table2 size={16} aria-hidden="true" />
                  {t("插入表格")}
                  <span className="tw-tool-hint">{t("Tab 换格，Esc 后 Tab 退出")}</span>
                </button>
              )}
              {math && (
                <button
                  type="button"
                  className="tw-tool-option"
                  disabled={readOnly}
                  onClick={() =>
                    run(
                      "insert",
                      (target) => insertCodeBlock(target, "math"),
                      () => t("请移到普通段落或空行，避免截断现有区块。"),
                    )
                  }
                >
                  <Sigma size={16} aria-hidden="true" />
                  {t("插入公式块")}
                  <span className="tw-tool-hint">LaTeX</span>
                </button>
              )}
              {mermaid && (
                <button
                  type="button"
                  className="tw-tool-option"
                  aria-label={t("插入 Mermaid 图表")}
                  disabled={readOnly}
                  onClick={() =>
                    run(
                      "insert",
                      (target) =>
                        insertCodeBlock(
                          target,
                          "mermaid",
                          `flowchart LR\n  A[${t("开始")}] --> B[${t("完成")}]`,
                        ),
                      () => t("请移到普通段落或空行，避免截断现有区块。"),
                    )
                  }
                >
                  <Network size={16} aria-hidden="true" />
                  {t("插入 Mermaid 图表")}
                  <span className="tw-tool-hint">{t("流程图")}</span>
                </button>
              )}
              {feedback("insert")}
            </section>
          )}
          {code && !readOnly && (
            <section>
              <div className="tw-tool-heading">
                <label htmlFor={languageId}>{t("代码语言")}</label>
                <span>{language === null ? t("留空插入纯文本") : t("保留正文和行高亮")}</span>
              </div>
              <form className="tw-code-language" onSubmit={submitLanguage}>
                <input
                  key={language === null ? "insert" : "change-" + language}
                  id={languageId}
                  aria-invalid={error?.invalid}
                  aria-describedby={error?.section === "language" ? errorId : undefined}
                  className="tw-form-input"
                  name="language"
                  maxLength={64}
                  autoComplete="off"
                  placeholder={t("ts、python、c++")}
                  defaultValue={language ?? ""}
                  onChange={() => setError(null)}
                />
                <button type="submit" className="tw-btn-primary">
                  {language === null ? t("插入代码块") : t("更改语言")}
                </button>
              </form>
              {feedback("language")}
            </section>
          )}
          {progress && (
            <section>
              <div className="tw-tool-heading">
                <span>{t("任务清单")}</span>
                <span>
                  {t("全文已完成 {done} / {total}", { done: progress.done, total: progress.total })}
                </span>
              </div>
              <div className="tw-task-options" hidden={readOnly}>
                <button
                  type="button"
                  className="tw-tool-option"
                  disabled={readOnly || progress.done === progress.total}
                  onClick={() =>
                    run(
                      "tasks",
                      (target) => setTaskCompletion(target, true),
                      () => t("当前行或选区没有未完成的任务。"),
                    )
                  }
                >
                  <CircleCheck size={16} aria-hidden="true" />
                  {t("标为完成")}
                </button>
                <button
                  type="button"
                  className="tw-tool-option"
                  disabled={readOnly || progress.done === 0}
                  onClick={() =>
                    run(
                      "tasks",
                      (target) => setTaskCompletion(target, false),
                      () => t("当前行或选区没有已完成的任务。"),
                    )
                  }
                >
                  <CircleDashed size={16} aria-hidden="true" />
                  {t("重新打开")}
                </button>
              </div>
              <span className="tw-tool-note">
                {readOnly ? t("只读模式不可修改任务") : t("只修改当前行或选区内的任务")}
              </span>
              {feedback("tasks")}
            </section>
          )}
        </Dialog>
      </Popover>
    </EditorDialogTrigger>
  );
}
