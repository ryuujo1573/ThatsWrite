import { syntaxTree } from "@codemirror/language";
import type { EditorSelection, Extension, Range } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import type { SyntaxNodeRef } from "@lezer/common";
import { localeChanged } from "../editor-locale.js";
import { t } from "../i18n.js";
import { getLinkTarget } from "../markdown/link-target.js";
import { parseImageMarkdown } from "../markdown/markdown-language.js";
import {
  editorModeField,
  pointerSelectingField,
  setPointerSelectingEffect,
} from "../state/mode-compartment.js";
import {
  type EditorMode,
  isSafeUrl,
  type PluginDecorationContext,
  type ThatsWritePlugin,
} from "../types.js";
import {
  BulletMarkerWidget,
  HorizontalRuleWidget,
  ImagePreviewWidget,
  TaskCheckboxWidget,
} from "./widgets.js";

const HEADING_CLASSES: Record<string, string> = {
  ATXHeading1: "tw-heading tw-h1",
  ATXHeading2: "tw-heading tw-h2",
  ATXHeading3: "tw-heading tw-h3",
  ATXHeading4: "tw-heading tw-h4",
  ATXHeading5: "tw-heading tw-h5",
  ATXHeading6: "tw-heading tw-h6",
  SetextHeading1: "tw-heading tw-h1",
  SetextHeading2: "tw-heading tw-h2",
};

const INLINE_FORMATTED_NODES = new Set([
  "StrongEmphasis",
  "Emphasis",
  "Strikethrough",
  "InlineCode",
  "Link",
  "Image",
]);

// CodeMirror samples unmarked text to estimate every offscreen line. Exclude
// our shorter, monospaced code lines so scrolling past a fence keeps its anchor.
const codeBodyMark = Decoration.mark({ class: "tw-codeblock-text" });

function selectionTouchesRange(selection: EditorSelection, from: number, to: number): boolean {
  for (const range of selection.ranges) {
    if (range.empty) {
      if (range.from >= from && range.from <= to) return true;
    } else {
      if (range.from <= to && range.to >= from) return true;
    }
  }
  return false;
}

function buildDecorations(
  view: EditorView,
  plugins: readonly ThatsWritePlugin[],
  selection: EditorSelection,
): DecorationSet {
  const state = view.state;
  const mode: EditorMode = state.field(editorModeField);
  const isPointerSelecting = state.field(pointerSelectingField);
  const readOnly = state.readOnly;
  const doc = state.doc;
  const tree = syntaxTree(state);

  const decos: Range<Decoration>[] = [];
  const hiddenMark = Decoration.replace({});
  const syntaxMarkDeco = Decoration.mark({ class: "tw-syntax-mark" });
  const activeBackdropDeco = Decoration.mark({ class: "tw-active-node" });

  const isPure = mode === "pure";
  const canReveal = mode === "live";

  const pluginDecorators = plugins.filter((p) => typeof p.decorateNode === "function");
  const pluginCtx: PluginDecorationContext = {
    view,
    mode,
    isPointerSelecting,
    readOnly,
    canReveal,
    selectionTouchesRange: (from, to) => selectionTouchesRange(selection, from, to),
    hiddenMark,
    syntaxMarkDeco,
    activeBackdropDeco,
    addDecoration: (range) => decos.push(range),
  };

  // Track lines already styled as fenced code or blockquote
  const styledCodeLines = new Set<number>();
  const styledQuoteLines = new Set<number>();
  const firstVisibleLine = doc.lineAt(view.viewport.from).number;
  const lastVisibleLine = doc.lineAt(view.viewport.to).number;

  // ViewPlugin replacements cannot span line breaks (e.g. multiline link titles).
  function hideMarkup(from: number, to: number) {
    const end = Math.min(lastVisibleLine, doc.lineAt(to).number);
    for (let ln = Math.max(firstVisibleLine, doc.lineAt(from).number); ln <= end; ln++) {
      const line = doc.line(ln);
      const start = Math.max(from, line.from);
      const stop = Math.min(to, line.to);
      if (stop > start) decos.push(hiddenMark.range(start, stop));
    }
  }

  for (const { from: rangeFrom, to: rangeTo } of view.visibleRanges) {
    tree.iterate({
      from: rangeFrom,
      to: rangeTo,
      enter(node: SyntaxNodeRef) {
        const { from, to, name } = node;
        if (from > to) return;

        // Allow plugins to decorate custom syntax nodes first
        for (const plugin of pluginDecorators) {
          const handled = plugin.decorateNode!(node, pluginCtx);
          if (handled === true) return;
          if (handled === false) return false;
        }

        const headingClass = HEADING_CLASSES[name];
        if (headingClass) {
          const marks = node.node.getChildren("HeaderMark");
          const setext = name.startsWith("Setext");
          const first = doc.lineAt(from);
          const last = doc.lineAt(to);
          const active = canReveal && selectionTouchesRange(selection, first.from, last.to);
          const className = mode === "source" ? headingClass + " tw-source-heading" : headingClass;
          const end = Math.min(lastVisibleLine, setext ? last.number - 1 : last.number);
          for (let ln = Math.max(firstVisibleLine, first.number); ln <= end; ln++) {
            const line = doc.line(ln);
            decos.push(Decoration.line({ class: className }).range(line.from));
            if (active && line.length) decos.push(activeBackdropDeco.range(line.from, line.to));
          }
          if (mode === "source") return; // HeaderMark children receive source coloring below.
          for (const mark of marks) {
            if (active) {
              decos.push(syntaxMarkDeco.range(mark.from, mark.to));
            } else if (setext) {
              hideMarkup(mark.from, last.to);
            } else if (mark === marks[0]) {
              const spaces =
                first.text.slice(mark.to - first.from).match(/^[ \t]*/)?.[0].length ?? 0;
              hideMarkup(mark.from, mark.to + spaces);
            } else {
              const prefix = first.text.slice(marks[0]!.to - first.from, mark.from - first.from);
              // Avoid overlapping the opening marker on an empty heading like "# #".
              const content = prefix.trimEnd();
              hideMarkup(content ? marks[0]!.to + content.length : mark.from, last.to);
            }
          }
          return;
        }

        // ── SOURCE MODE ──────────────────────────────────────────────────
        if (mode === "source") {
          if (
            name === "HeaderMark" ||
            name === "EmphasisMark" ||
            name === "StrikethroughMark" ||
            name === "CodeMark" ||
            name === "QuoteMark" ||
            name === "ListMark" ||
            name === "LinkMark"
          ) {
            decos.push(syntaxMarkDeco.range(from, to));
          } else if (name === "URL") {
            decos.push(Decoration.mark({ class: "tw-source-url" }).range(from, to));
          }
          return;
        }

        // ── PURE & LIVE MODES ────────────────────────────────────────────

        // Blockquotes
        if (name === "Blockquote") {
          const startLine = Math.max(firstVisibleLine, doc.lineAt(from).number);
          const endLine = Math.min(lastVisibleLine, doc.lineAt(to).number);
          for (let ln = startLine; ln <= endLine; ln++) {
            if (styledQuoteLines.has(ln)) continue;
            styledQuoteLines.add(ln);
            const line = doc.line(ln);
            decos.push(Decoration.line({ class: "tw-blockquote-line" }).range(line.from));
          }
          return;
        }

        if (name === "QuoteMark") {
          const line = doc.lineAt(from);
          const active = canReveal && selectionTouchesRange(selection, line.from, line.to);
          const markEnd = to < line.to && doc.sliceString(to, to + 1) === " " ? to + 1 : to;
          if (active) {
            decos.push(syntaxMarkDeco.range(from, markEnd));
          } else {
            decos.push(hiddenMark.range(from, markEnd));
          }
          return;
        }

        // Fenced code blocks
        if (name === "FencedCode") {
          const startLine = doc.lineAt(from).number;
          const endLine = doc.lineAt(to).number;
          const lastChild = node.node.lastChild;
          const closed = lastChild?.name === "CodeMark" && lastChild.from > from;
          const visibleEnd = Math.min(endLine, lastVisibleLine);
          for (let ln = Math.max(startLine, firstVisibleLine); ln <= visibleEnd; ln++) {
            if (styledCodeLines.has(ln)) continue;
            styledCodeLines.add(ln);
            const line = doc.line(ln);
            const isFirst = ln === startLine;
            const isLast = ln === endLine;
            const cls = [
              "tw-codeblock-line",
              isFirst ? "tw-codeblock-first" : "",
              isLast ? "tw-codeblock-last" : "",
            ]
              .filter(Boolean)
              .join(" ");
            decos.push(Decoration.line({ class: cls }).range(line.from));

            if ((isFirst || (closed && isLast)) && line.length > 0) {
              const active = canReveal && selectionTouchesRange(selection, line.from, line.to);
              if (active) {
                decos.push(syntaxMarkDeco.range(line.from, line.to));
              } else {
                decos.push(
                  Decoration.mark({ class: "tw-codeblock-fence-dim" }).range(line.from, line.to),
                );
              }
            } else if (line.length > 0) {
              decos.push(codeBodyMark.range(line.from, line.to));
            }
          }
          // Skip descending into code block text so nothing inside code is ever transformed
          return false;
        }

        // Horizontal rules
        if (name === "HorizontalRule") {
          const line = doc.lineAt(from);
          const active = canReveal && selectionTouchesRange(selection, line.from, line.to);
          if (active) {
            decos.push(activeBackdropDeco.range(from, to));
            decos.push(syntaxMarkDeco.range(from, to));
          } else {
            decos.push(Decoration.replace({ widget: new HorizontalRuleWidget() }).range(from, to));
          }
          return;
        }

        // Task list markers (`[ ]` / `[x]`)
        if (name === "TaskMarker") {
          const line = doc.lineAt(from);
          const active = canReveal && selectionTouchesRange(selection, from, to);
          const markerText = doc.sliceString(from, to);
          const checked = markerText.toLowerCase() === "[x]";
          if (checked) {
            decos.push(Decoration.line({ class: "tw-task-done-line" }).range(line.from));
          }
          if (active) {
            decos.push(activeBackdropDeco.range(from, to));
            decos.push(syntaxMarkDeco.range(from, to));
          } else {
            decos.push(
              Decoration.replace({
                widget: new TaskCheckboxWidget(
                  checked,
                  from,
                  to,
                  readOnly,
                  doc.sliceString(to, line.to).trim(),
                  line.number,
                ),
              }).range(from, to),
            );
          }
          return;
        }

        // Bullet list markers (`- `, `* `, `+ `)
        if (name === "ListMark") {
          const text = doc.sliceString(from, to);
          if (text === "-" || text === "*" || text === "+") {
            const line = doc.lineAt(from);
            const active = canReveal && selectionTouchesRange(selection, from, to);
            // If this list item has a TaskMarker on the same line, hide the bullet marker cleanly
            const lineRest = doc.sliceString(to, line.to);
            if (/^\s+\[[ xX]\]/.test(lineRest)) {
              const afterSpace = to < line.to && doc.sliceString(to, to + 1) === " " ? to + 1 : to;
              if (!active) {
                decos.push(hiddenMark.range(from, afterSpace));
              } else {
                decos.push(syntaxMarkDeco.range(from, to));
              }
            } else if (active) {
              decos.push(syntaxMarkDeco.range(from, to));
            } else {
              decos.push(Decoration.replace({ widget: new BulletMarkerWidget() }).range(from, to));
            }
          } else {
            // Ordered list mark (`1.`)
            decos.push(Decoration.mark({ class: "tw-ordered-mark" }).range(from, to));
          }
          return;
        }

        // Escaped literal characters in Pure Edit mode (hide leading `\`)
        if (name === "Escape" && isPure && to - from === 2) {
          decos.push(hiddenMark.range(from, from + 1));
          return;
        }

        // ── INLINE FORMATTED NODES ───────────────────────────────────────
        if (!INLINE_FORMATTED_NODES.has(name)) return;

        // StrongEmphasis, Emphasis, Strikethrough, InlineCode
        if (
          name === "StrongEmphasis" ||
          name === "Emphasis" ||
          name === "Strikethrough" ||
          name === "InlineCode"
        ) {
          const markName =
            name === "Strikethrough"
              ? "StrikethroughMark"
              : name === "InlineCode"
                ? "CodeMark"
                : "EmphasisMark";
          const styleClass =
            name === "StrongEmphasis"
              ? "tw-strong"
              : name === "Emphasis"
                ? "tw-em"
                : name === "Strikethrough"
                  ? "tw-strike"
                  : "tw-inline-code";

          const marks = node.node.getChildren(markName);
          if (marks.length < 2) return;
          const openMark = marks[0]!;
          const closeMark = marks[marks.length - 1]!;
          const active = canReveal && selectionTouchesRange(selection, from, to);

          if (closeMark.from > openMark.to) {
            decos.push(Decoration.mark({ class: styleClass }).range(openMark.to, closeMark.from));
          }

          if (active) {
            decos.push(activeBackdropDeco.range(from, to));
            decos.push(syntaxMarkDeco.range(openMark.from, openMark.to));
            decos.push(syntaxMarkDeco.range(closeMark.from, closeMark.to));
          } else {
            decos.push(hiddenMark.range(openMark.from, openMark.to));
            decos.push(hiddenMark.range(closeMark.from, closeMark.to));
          }
          // Do not descend into InlineCode so inner markdown characters stay literal
          if (name === "InlineCode") return false;
          return;
        }

        // Links (`[label](url)`)
        if (name === "Link") {
          const target = getLinkTarget(node.node, doc);
          if (!target) return;
          const active = canReveal && selectionTouchesRange(selection, from, to);
          const { labelFrom: textFrom, labelTo: textTo, href } = target;
          const safe = isSafeUrl(href);

          if (textTo > textFrom) {
            decos.push(
              Decoration.mark({
                class: safe ? "tw-link" : "tw-link tw-link-unsafe",
                attributes: safe
                  ? { "data-tw-href": href, title: t("{href}（按住 ⌘/Ctrl 点击打开）", { href }) }
                  : { title: t("不安全的链接协议") },
              }).range(textFrom, textTo),
            );
          }

          if (active) {
            decos.push(activeBackdropDeco.range(from, to));
            decos.push(syntaxMarkDeco.range(from, textFrom));
            decos.push(syntaxMarkDeco.range(textTo, to));
          } else {
            hideMarkup(from, textFrom);
            hideMarkup(textTo, to);
          }
          return;
        }

        // Images (`![alt](url)`) — only real AST Image nodes, never inside code blocks
        if (name === "Image") {
          const raw = doc.sliceString(from, to);
          const parsed = parseImageMarkdown(raw);
          if (!parsed) return;
          if (plugins.some((plugin) => plugin.allowImagePreview?.(parsed.url) === false))
            return false;
          const active = canReveal && selectionTouchesRange(selection, from, to);

          if (active) {
            decos.push(activeBackdropDeco.range(from, to));
            decos.push(syntaxMarkDeco.range(from, to));
            decos.push(
              Decoration.widget({
                widget: new ImagePreviewWidget(parsed.url, parsed.alt),
                side: 1,
              }).range(to),
            );
          } else {
            decos.push(
              Decoration.replace({
                widget: new ImagePreviewWidget(parsed.url, parsed.alt),
              }).range(from, to),
            );
          }
          return false;
        }
      },
    });
  }

  return Decoration.set(decos, true);
}

/**
 * Creates the three-mode decoration plugin configured with optional plugin decoration hooks,
 * pointer drag-selection freeze, and safe Cmd/Ctrl+Click link opening.
 */
export function createThreeModeDecorationPlugin(
  plugins: readonly ThatsWritePlugin[] = [],
): Extension {
  return ViewPlugin.fromClass(
    class ThreeModeDecorationView {
      decorations: DecorationSet;
      private readonly win: Window;
      private displayedSelection: EditorSelection;
      private pointer: number | "mouse" | null = null;
      private settleTimer?: number;

      constructor(readonly view: EditorView) {
        this.win = view.dom.ownerDocument.defaultView ?? window;
        this.displayedSelection = view.state.selection;
        this.decorations = buildDecorations(view, plugins, this.displayedSelection);
        this.win.addEventListener("pointerup", this.pointerEnd, true);
        this.win.addEventListener("pointercancel", this.pointerEnd, true);
        this.win.addEventListener("mouseup", this.mouseEnd, true);
        this.win.addEventListener("blur", this.finish);
      }

      private clearGesture() {
        this.pointer = null;
        this.win.clearTimeout(this.settleTimer);
        this.settleTimer = undefined;
      }

      finish = () => {
        this.clearGesture();
        if (this.view.state.field(pointerSelectingField)) {
          this.view.dispatch({ effects: setPointerSelectingEffect.of(false) });
        }
      };

      private pointerEnd = (event: PointerEvent) => {
        if (event.pointerId === this.pointer) this.finish();
      };

      private mouseEnd = () => {
        if (this.pointer === "mouse") this.finish();
      };

      pointerDown(event: PointerEvent) {
        // Observe only: scrolling and pinch gestures must not dispatch or reflow.
        if (!event.isPrimary || event.button !== 0) return;
        // A native handle can hand off to a tracked pointer before settling.
        this.clearGesture();
        this.pointer = event.pointerId;
      }

      mouseDown(event: MouseEvent) {
        if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
        if (this.pointer === null) {
          this.clearGesture();
          this.pointer = "mouse";
        }
        // CM's mouse selection starts with a collapsed anchor. Keep the
        // existing geometry even for that first step, until mouseup.
        const { state } = this.view;
        if (!state.readOnly && state.field(editorModeField) !== "source") {
          this.view.dispatch({ effects: setPointerSelectingEffect.of(true) });
        }
      }

      update(update: ViewUpdate) {
        const { startState, state } = update;
        const selecting = state.field(pointerSelectingField);
        const released = startState.field(pointerSelectingField) && !selecting;
        const reset =
          update.docChanged ||
          startState.readOnly !== state.readOnly ||
          startState.field(editorModeField) !== state.field(editorModeField);

        if (released || reset) this.clearGesture();
        if (selecting && update.selectionSet) {
          this.win.clearTimeout(this.settleTimer);
          // Native handles may have no pointerdown/up pair. Wait for the
          // selection to settle, but never time out a held primary pointer.
          if (this.pointer === null) this.settleTimer = this.win.setTimeout(this.finish, 180);
        }
        if (!selecting) this.displayedSelection = state.selection;
        if (
          reset ||
          released ||
          (!selecting && update.selectionSet) ||
          update.viewportChanged ||
          update.transactions.some(localeChanged) ||
          syntaxTree(startState) !== syntaxTree(state)
        ) {
          this.decorations = buildDecorations(update.view, plugins, this.displayedSelection);
        }
      }

      destroy() {
        this.clearGesture();
        this.win.removeEventListener("pointerup", this.pointerEnd, true);
        this.win.removeEventListener("pointercancel", this.pointerEnd, true);
        this.win.removeEventListener("mouseup", this.mouseEnd, true);
        this.win.removeEventListener("blur", this.finish);
      }
    },
    {
      decorations: (instance) => instance.decorations,
      eventObservers: {
        pointerdown(event) {
          this.pointerDown(event);
        },
        mousedown(event) {
          this.mouseDown(event);
        },
        blur() {
          this.finish();
        },
      },
      eventHandlers: {
        click(event) {
          if (!(event.metaKey || event.ctrlKey)) return false;
          const target = event.target as HTMLElement | null;
          const linkEl = target?.closest?.<HTMLElement>("[data-tw-href]");
          const href = linkEl?.dataset.twHref;
          if (href && isSafeUrl(href)) {
            event.preventDefault();
            window.open(href, "_blank", "noopener,noreferrer");
            return true;
          }
          return false;
        },
      },
    },
  );
}

/**
 * Pure GFM three-mode decoration plugin (no extra syntax plugins).
 */
export const threeModeDecorationPlugin: Extension = createThreeModeDecorationPlugin();
