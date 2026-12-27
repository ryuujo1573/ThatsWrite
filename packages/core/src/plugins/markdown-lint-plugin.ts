import { isolateHistory } from "@codemirror/commands";
import { language } from "@codemirror/language";
import {
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  findClusterBreak,
} from "@codemirror/state";
import { EditorView, type Panel, showPanel } from "@codemirror/view";
import type { Configuration } from "markdownlint";
import { subscribeLocale, t } from "../i18n.js";
import { documentSnapshot } from "../markdown/document-snapshot.js";
import { formatCommandAnnotation, pointerSelectingField } from "../state/mode-compartment.js";
import type { ThatsWritePlugin } from "../types.js";
import { ruleSummary } from "./markdown-lint-rules.js";
import type {
  FormatEdit,
  FormatLine,
  LintIssue,
  LintRequest,
  LintResponse,
} from "./markdown-lint-worker.js";

export const MARKDOWN_LINT_PLUGIN_NAME = "markdown-lint";

export interface MarkdownLintOptions {
  /** Structured-cloneable markdownlint rule configuration. No file or URL resolution. */
  config?: Configuration;
  /** Idle time after edits, in milliseconds. Defaults to 400. */
  delay?: number;
}

// Lezer's base grammar does not recognize front matter. Fail closed on
// ambiguous/unclosed headers, including a leading BOM.
function headerEnd(state: EditorState) {
  const { doc } = state;
  const first = doc
    .line(1)
    .text.trimEnd()
    .replace(/^\uFEFF/, "");
  if (first !== "---" && first !== "+++" && first !== "{")
    return doc.line(1).text.startsWith("\uFEFF") ? 1 : 0;
  for (let n = 2; n <= doc.lines; n++) {
    const text = doc.line(n).text.trimEnd();
    if (first === "{" ? text === "}" : text === first || text === "...") return n;
  }
  return doc.lines;
}

function formatScope(state: EditorState) {
  const { doc } = state;
  const { tree } = documentSnapshot(state);
  const scope = Array<FormatLine>(doc.lines + 1).fill("locked");
  const firstBody = headerEnd(state) + 1;
  for (let n = firstBody; n <= doc.lines; n++) {
    if (/^ *$/.test(doc.line(n).text)) scope[n] = "blank";
  }
  for (let block = tree.topNode.firstChild; block; block = block.nextSibling) {
    const first = doc.lineAt(block.from).number;
    const last = doc.lineAt(block.to).number;
    scope.fill("locked", first, last + 1);
    if (first < firstBody) continue;
    scope[first] = "block";
    if (block.name === "Paragraph" && !block.firstChild) {
      scope.fill("continued", first, last + 1);
      scope[first] = "text";
    } else if (
      /^ATXHeading[1-6]$/.test(block.name) &&
      block.firstChild?.name === "HeaderMark" &&
      !block.firstChild.nextSibling
    ) {
      scope[first] = "heading";
    } else if (block.name === "BulletList" || block.name === "OrderedList") {
      // Altering indentation on a multi-line item can detach its children.
      const items: number[] = [];
      for (let item = block.firstChild; item; item = item.nextSibling) {
        const line = doc.lineAt(item.from);
        const content = item.firstChild?.nextSibling;
        if (
          item.name !== "ListItem" ||
          /^\s/.test(line.text) ||
          item.to > line.to ||
          content?.name !== "Paragraph" ||
          content.firstChild ||
          content.nextSibling
        ) {
          items.length = 0;
          break;
        }
        items.push(line.number);
      }
      for (const n of items) scope[n] = n === first ? "list" : "item";
    }
  }
  // Protect literal extension markers even when their opt-in parser is off.
  for (let n = firstBody; n <= doc.lines; n++) {
    if (scope[n] !== "block" && /==|\[\[|\{\.|\[![A-Za-z]|\|/.test(doc.line(n).text))
      scope[n] = "locked";
  }
  return scope;
}

// Only offer changes in plain top-level paragraphs and ATX headings. Use the
// editor's actual grammar, including installed extensions, not a partial tree.
function eligibleFixes(state: EditorState, issues: LintIssue[]) {
  const edits = new Map<LintIssue, ChangeSpec>();
  if (!issues.some((issue) => issue.fix)) return edits;
  const { tree } = documentSnapshot(state);
  const header = headerEnd(state);
  let block = tree.topNode.firstChild;
  for (const issue of issues) {
    if (!issue.fix || issue.line <= header) continue;
    const line = state.doc.line(issue.line);
    while (block && block.to <= line.from) block = block.nextSibling;
    if (!block || block.from > line.from || block.to < line.to) continue;
    const plain = block.name === "Paragraph" && !block.firstChild;
    const heading =
      /^ATXHeading[1-6]$/.test(block.name) &&
      block.firstChild?.name === "HeaderMark" &&
      !block.firstChild.nextSibling;
    if (!plain && !heading) continue;
    const { offset, remove, insert } = issue.fix;
    // A heading can split prose. Never remove an intentional line break or
    // reveal a trailing backslash that would introduce one.
    if (issue.rule === "MD018" && (!plain || block.from !== line.from || block.to !== line.to))
      continue;
    if (issue.rule === "MD019" && !heading) continue;
    if (
      issue.rule === "MD009" &&
      (line.text[offset - 1] === "\\" || (remove >= 2 && block.to > line.to))
    )
      continue;
    if (issue.rule === "MD047" && line.to !== state.doc.length) continue;
    const from = line.from + offset;
    edits.set(issue, { from, to: from + remove, insert });
  }
  return edits;
}

function previewText(state: EditorState, edits: FormatEdit[]) {
  const rows: string[] = [];
  const visible = (value: string) => value.replaceAll(" ", "␠").replaceAll("\n", "↵") || "∅";
  for (let i = 0; i < edits.length;) {
    const line = state.doc.line(edits[i]!.line);
    const rules = new Set<string>();
    let cursor = line.from;
    let after = "";
    let before = line.text;
    while (edits[i]?.line === line.number) {
      const edit = edits[i++]!;
      rules.add(edit.rule);
      if (edit.from < line.from) before = "\n" + before; // MD012 removes the preceding newline.
      else after += state.doc.sliceString(cursor, edit.from) + edit.insert;
      cursor = edit.to;
    }
    after += state.doc.sliceString(cursor, line.to);
    rows.push(
      [t("第 {n} 行", { n: line.number }), ...rules].join(" · "),
      "− " + visible(before),
      "+ " + visible(after),
      "",
    );
  }
  return rows.join("\n");
}

function lintPanel(view: EditorView, options: MarkdownLintOptions): Panel {
  const doc = view.dom.ownerDocument;
  const dom = doc.createElement("div");
  dom.className = "tw-markdown-lint";
  const toggle = dom.appendChild(doc.createElement("button"));
  toggle.type = "button";
  const status = toggle.appendChild(doc.createElement("span"));
  status.setAttribute("role", "status");
  const format = dom.appendChild(doc.createElement("button"));
  format.type = "button";
  const body = dom.appendChild(doc.createElement("div"));
  body.hidden = true;
  const pageSize = 25;
  let visible = pageSize;
  let version = 0;
  let destroyed = false;
  let composing = false;
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let issues: LintIssue[] | null | undefined;
  let preview: LintResponse["preview"];
  let formatting = false;

  function busy() {
    return composing || view.compositionStarted || view.composing;
  }

  function writable() {
    return !view.state.readOnly && view.state.facet(EditorView.editable);
  }

  function button(label: string, run: () => void) {
    const element = doc.createElement("button");
    element.type = "button";
    element.textContent = label;
    const revision = version;
    element.onclick = () => {
      if (
        destroyed ||
        !body.contains(element) ||
        version !== revision ||
        busy() ||
        view.state.field(pointerSelectingField, false)
      )
        return;
      run();
    };
    return element;
  }

  function locate(issue: LintIssue) {
    const line = view.state.doc.line(issue.line);
    const start = Math.min(line.length, issue.column - 1);
    const end = Math.min(line.length, start + (issue.length ?? line.length));
    // MD047 can report just the final UTF-16 code unit of an emoji.
    const anchor =
      start < end ? line.from + findClusterBreak(line.text, start + 1, false) : line.from + start;
    const head = start < end ? line.from + findClusterBreak(line.text, end - 1) : anchor;
    view.dispatch({ selection: { anchor, head }, scrollIntoView: true });
    view.focus();
  }

  function fix(changes: ChangeSpec[]) {
    if (!writable() || !changes.length) return;
    const { state } = view;
    const batch = state.changes(changes);
    // Keep a caret with the text after an inserted separator, but before a
    // final newline. Non-empty ranges preserve their direction and contents.
    const selection = EditorSelection.create(
      state.selection.ranges.map((range) =>
        range.map(batch, range.from === state.doc.length ? -1 : 1),
      ),
      state.selection.mainIndex,
    );
    view.dispatch({
      changes: batch,
      selection,
      annotations: [formatCommandAnnotation.of(true), isolateHistory.of("full")],
      userEvent: "input.format",
    });
    view.focus();
  }

  function showPreview({ edits, skipped }: NonNullable<LintResponse["preview"]>) {
    const note = body.appendChild(doc.createElement("p"));
    note.setAttribute("role", "status");
    note.textContent = edits.length
      ? t("预览 {n} 处修改，确认后才会更改文档。", { n: edits.length })
      : t("没有可安全应用的格式修改。");
    if (skipped) note.textContent += " " + t("已跳过 {n} 处受保护或不兼容的修复。", { n: skipped });
    const cancel = button(t("取消"), () => {
      preview = undefined;
      render();
      format.focus();
    });
    body.append(cancel);
    if (!edits.length) return;
    body.append(button(t("确认格式化"), () => fix(edits)));
    const legend = body.appendChild(doc.createElement("p"));
    legend.textContent = t("− 修改前，+ 修改后。␠ 表示空格，↵ 表示换行，∅ 表示删除。");
    const diff = body.appendChild(doc.createElement("pre"));
    diff.tabIndex = 0;
    diff.textContent = previewText(view.state, edits);
  }

  function render() {
    format.textContent = t("格式化文档");
    format.hidden = !writable();
    format.disabled = !issues || !!preview || formatting;
    toggle.setAttribute("aria-expanded", String(!body.hidden));
    const summary = formatting
      ? t("正在生成格式化预览…")
      : issues === undefined
        ? t("正在检查 Markdown…")
        : issues === null
          ? t("Markdown 检查失败")
          : issues.length
            ? t("Markdown 有 {n} 个问题", { n: issues.length })
            : t("Markdown 未发现问题");
    // Avoid repeated live-region announcements on every keystroke.
    if (status.textContent !== summary) status.textContent = summary;
    body.replaceChildren();
    if (body.hidden || issues === undefined || formatting) return;
    if (preview) return showPreview(preview);
    if (issues === null) {
      body.append(button(t("重新检查"), schedule));
      return;
    }
    const edits = writable() ? eligibleFixes(view.state, issues) : new Map<LintIssue, ChangeSpec>();
    const groups = new Map<string, ChangeSpec[]>();
    for (const [issue, edit] of edits) {
      const group = groups.get(issue.rule) ?? [];
      group.push(edit);
      groups.set(issue.rule, group);
    }
    const list = body.appendChild(doc.createElement("ol"));
    for (const issue of issues.slice(0, visible)) {
      const item = list.appendChild(doc.createElement("li"));
      const position = t("第 {n} 行，第 {column} 列", { n: issue.line, column: issue.column });
      const label = [position, issue.rule, ruleSummary(issue.rule)].join(" · ");
      const jump = button(label, () => locate(issue));
      jump.setAttribute("aria-label", t("定位到{issue}", { issue: label }));
      jump.className = "tw-markdown-lint-jump";
      item.append(jump);
      const edit = edits.get(issue);
      if (!edit) continue;
      const one = button(t("修复此处"), () => fix([edit]));
      one.setAttribute("aria-label", t("修复{issue}", { issue: label }));
      item.append(one);
      const group = groups.get(issue.rule)!;
      if (group.length > 1) {
        item.append(
          button(t("修复全部 {rule}（{n} 处）", { rule: issue.rule, n: group.length }), () =>
            fix(group),
          ),
        );
      }
    }
    if (visible < issues.length) {
      body.append(
        button(t("显示更多问题"), () => {
          const start = visible;
          visible += pageSize;
          render();
          body.querySelectorAll<HTMLButtonElement>(".tw-markdown-lint-jump")[start]?.focus();
        }),
      );
    }
  }

  toggle.onclick = () => {
    if (destroyed) return;
    preview = undefined;
    if (formatting) schedule();
    body.hidden = !body.hidden;
    render();
    view.requestMeasure();
  };

  format.onclick = () => {
    if (
      destroyed ||
      !writable() ||
      busy() ||
      format.disabled ||
      view.state.field(pointerSelectingField, false)
    )
      return;
    version++;
    formatting = true;
    body.hidden = false;
    render();
    check();
  };

  function stopWorker() {
    clearTimeout(timeout);
    timeout = undefined;
    worker?.terminate();
    worker = undefined;
  }

  function fail() {
    stopWorker();
    formatting = false;
    preview = undefined;
    issues = null;
    render();
  }

  function check() {
    if (destroyed || composing) return;
    if (busy()) {
      timer = setTimeout(check, 100);
      return;
    }
    try {
      if (!worker) {
        const port = new Worker(new URL("./markdown-lint-worker.js", import.meta.url), {
          type: "module",
        });
        worker = port;
        port.onmessage = ({ data }: MessageEvent<LintResponse>) => {
          if (port !== worker || data.id !== version || destroyed) return;
          clearTimeout(timeout);
          timeout = undefined;
          preview = formatting && writable() ? data.preview : undefined;
          formatting = false;
          issues = data.issues;
          render();
          if (preview) {
            body.scrollTop = 0;
            if (doc.activeElement === doc.body || view.root.activeElement === format) {
              body.querySelector("button")?.focus({ preventScroll: true });
            }
            view.requestMeasure();
          }
        };
        port.onerror = port.onmessageerror = () => {
          if (port === worker) fail();
        };
      }
      worker.postMessage({
        id: version,
        source: view.state.doc.toString(),
        config: options.config,
        format: formatting ? formatScope(view.state) : undefined,
      } satisfies LintRequest);
      timeout = setTimeout(fail, 30_000);
    } catch {
      fail();
    }
  }

  function invalidate() {
    version++;
    clearTimeout(timer);
    // A synchronous lint cannot be interrupted with another message. Cancel
    // active work to avoid queuing arbitrarily many old documents. Reuse idle workers.
    if (timeout !== undefined) stopWorker();
    issues = undefined;
    formatting = false;
    preview = undefined;
    visible = pageSize;
    render();
  }

  function schedule() {
    invalidate();
    timer = setTimeout(check, options.delay ?? 400);
  }

  function startComposition() {
    composing = true;
    invalidate();
  }

  function endComposition() {
    composing = false;
    schedule();
  }

  const unsubscribe = subscribeLocale(render);
  view.contentDOM.addEventListener("compositionstart", startComposition);
  view.contentDOM.addEventListener("compositionend", endComposition);
  schedule();
  return {
    dom,
    update({ docChanged, state, startState }) {
      if (docChanged || state.facet(language) !== startState.facet(language)) schedule();
      else if (
        state.readOnly !== startState.readOnly ||
        state.facet(EditorView.editable) !== startState.facet(EditorView.editable)
      ) {
        if (formatting) schedule();
        else {
          preview = undefined;
          render();
        }
      }
    },
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      stopWorker();
      unsubscribe();
      view.contentDOM.removeEventListener("compositionstart", startComposition);
      view.contentDOM.removeEventListener("compositionend", endComposition);
    },
  };
}

/** Opt-in local diagnostics and explicit, undoable formatting. */
export function markdownLintPlugin(options: MarkdownLintOptions = {}): ThatsWritePlugin {
  return {
    name: MARKDOWN_LINT_PLUGIN_NAME,
    cmExtensions: [showPanel.of((view) => lintPanel(view, options))],
  };
}
