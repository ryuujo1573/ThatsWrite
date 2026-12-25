import {
  CALLOUT_LABELS,
  CALLOUT_PLUGIN_NAME,
  CODE_BLOCK_PLUGIN_NAME,
  MATH_BLOCK_PLUGIN_NAME,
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
import { CircleCheck, CircleDashed, Plus, Sigma, Table2 } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { Button, Dialog, DialogTrigger, Popover } from "react-aria-components";

type EditorView = ThatsWriteEditorInstance["view"];

interface PluginToolsProps {
  view: EditorView | null;
  plugins?: readonly ThatsWritePlugin[];
  readOnly: boolean;
}

const kinds = Object.keys(CALLOUT_LABELS) as CalloutKind[];

export function PluginTools({ view, plugins, readOnly }: PluginToolsProps) {
  const [open, setOpen] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const languageId = useId();
  const [message, setMessage] = useState("");
  const callouts = hasPlugin(plugins, CALLOUT_PLUGIN_NAME);
  const tables = hasPlugin(plugins, TABLE_EDITING_PLUGIN_NAME);
  const math = hasPlugin(plugins, MATH_BLOCK_PLUGIN_NAME);
  const tasks = hasPlugin(plugins, TASK_LIST_PLUGIN_NAME);
  const code = hasPlugin(plugins, CODE_BLOCK_PLUGIN_NAME);
  if (!callouts && !tables && !tasks && !math && !code) return null;

  const progress = tasks && view && open ? getEditorTaskProgress(view) : null;
  const language = code && view && open ? getCodeBlockLanguage(view) : null;

  function submitLanguage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Portal events still bubble through the React tree to a host form.
    event.stopPropagation();
    if (!view || readOnly || view.state.readOnly) return;
    if (getCodeBlockLanguage(view) !== language) {
      setMessage("当前代码块已变化，请确认语言后再提交。");
      return;
    }
    const input = event.currentTarget.elements.namedItem("language") as HTMLInputElement;
    const name = input.value.trim();
    if ((name && !/^\w[\w.+#-]*$/.test(name)) || !isCodeBlockSupported(name)) {
      setMessage("请填写普通代码语言，例如 ts、python 或 c++。");
      return;
    }
    if (language === null) {
      run(
        (target) => insertCodeBlock(target, name),
        "请将光标放在普通段落或空行，避免截断现有区块。",
      );
    } else {
      run(
        (target) => name === language || setCodeBlockLanguage(target, name),
        "保留行高亮时需要指定语言。请检查围栏标记。",
      );
    }
  }

  function run(command: (target: EditorView) => boolean, reason: string) {
    if (!view || readOnly) return;
    if (!command(view)) {
      setMessage(reason);
      return;
    }
    returnFocus.current = view.contentDOM;
    setOpen(false);
  }

  return (
    <DialogTrigger
      isOpen={open}
      onOpenChange={(next) => {
        returnFocus.current = null;
        setOpen(next);
        setMessage("");
      }}
    >
      <Button
        className="tw-toolbar-btn tw-tools-trigger"
        aria-label="插件工具"
        isDisabled={!view || (readOnly && !tasks)}
      >
        <Plus size={16} aria-hidden="true" />
        <span className="tw-tool-label">工具</span>
      </Button>
      <Popover className="tw-popover" placement="bottom end" offset={8} restoreFocus={returnFocus}>
        <Dialog className="tw-popover-dialog tw-tools" aria-label="插件工具">
          {callouts && (
            <section>
              <div className="tw-tool-heading">
                <span>提示块</span>
                <span>应用到当前行或选区</span>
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
                        (target) => insertCallout(target, kind),
                        "请在普通段落中操作，或完整选中表格、列表等区块。",
                      )
                    }
                  >
                    <span className="tw-callout-title">{CALLOUT_LABELS[kind]}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
          {(tables || math) && (
            <section>
              <div className="tw-tool-heading">
                <span>插入</span>
              </div>
              {tables && (
                <button
                  type="button"
                  className="tw-tool-option"
                  disabled={readOnly}
                  onClick={() => run(insertTable, "请将光标移到普通段落或空行，再插入表格。")}
                >
                  <Table2 size={16} aria-hidden="true" />
                  插入表格
                  <span className="tw-tool-hint">Tab 换格，Esc 后 Tab 退出</span>
                </button>
              )}
              {math && (
                <button
                  type="button"
                  className="tw-tool-option"
                  disabled={readOnly}
                  onClick={() =>
                    run(
                      (target) => insertCodeBlock(target, "math"),
                      "请移到普通段落或空行，避免截断现有区块。",
                    )
                  }
                >
                  <Sigma size={16} aria-hidden="true" />
                  插入公式块
                  <span className="tw-tool-hint">LaTeX</span>
                </button>
              )}
            </section>
          )}
          {code && !readOnly && (
            <section>
              <div className="tw-tool-heading">
                <label htmlFor={languageId}>代码语言</label>
                <span>{language === null ? "留空插入纯文本" : "保留正文和行高亮"}</span>
              </div>
              <form className="tw-code-language" onSubmit={submitLanguage}>
                <input
                  key={language === null ? "insert" : "change-" + language}
                  id={languageId}
                  className="tw-form-input"
                  name="language"
                  maxLength={64}
                  autoComplete="off"
                  placeholder="ts、python、c++"
                  defaultValue={language ?? ""}
                  onChange={() => setMessage("")}
                />
                <button type="submit" className="tw-btn-primary">
                  {language === null ? "插入代码块" : "更改语言"}
                </button>
              </form>
            </section>
          )}
          {progress && (
            <section>
              <div className="tw-tool-heading">
                <span>任务清单</span>
                <span>
                  全文已完成 {progress.done} / {progress.total}
                </span>
              </div>
              <div className="tw-task-options">
                <button
                  type="button"
                  className="tw-tool-option"
                  disabled={readOnly || progress.done === progress.total}
                  onClick={() =>
                    run(
                      (target) => setTaskCompletion(target, true),
                      "当前行或选区没有未完成的任务。",
                    )
                  }
                >
                  <CircleCheck size={16} aria-hidden="true" />
                  标为完成
                </button>
                <button
                  type="button"
                  className="tw-tool-option"
                  disabled={readOnly || progress.done === 0}
                  onClick={() =>
                    run(
                      (target) => setTaskCompletion(target, false),
                      "当前行或选区没有已完成的任务。",
                    )
                  }
                >
                  <CircleDashed size={16} aria-hidden="true" />
                  重新打开
                </button>
              </div>
              <span className="tw-tool-note">
                {readOnly ? "只读模式不可修改任务" : "只修改当前行或选区内的任务"}
              </span>
            </section>
          )}
          {message && (
            <p className="tw-form-error" role="status">
              {message}
            </p>
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
