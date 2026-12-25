import { syntaxTree } from "@codemirror/language";
import type { Extension, Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNodeRef } from "@lezer/common";
import { parseImageMarkdown, parseLinkMarkdown } from "../markdown/markdown-language.js";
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
};

const INLINE_FORMATTED_NODES = new Set([
  "StrongEmphasis",
  "Emphasis",
  "Strikethrough",
  "InlineCode",
  "Link",
  "Image",
]);

function selectionTouchesRange(view: EditorView, from: number, to: number): boolean {
  for (const range of view.state.selection.ranges) {
    if (range.empty) {
      if (range.from >= from && range.from <= to) return true;
    } else {
      if (range.from <= to && range.to >= from) return true;
    }
  }
  return false;
}

function buildDecorations(view: EditorView, plugins: readonly ThatsWritePlugin[]): DecorationSet {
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
  const canReveal = mode === "live" && !isPointerSelecting;

  const pluginDecorators = plugins.filter((p) => typeof p.decorateNode === "function");
  const pluginCtx: PluginDecorationContext = {
    view,
    mode,
    isPointerSelecting,
    readOnly,
    canReveal,
    selectionTouchesRange: (from, to) => selectionTouchesRange(view, from, to),
    hiddenMark,
    syntaxMarkDeco,
    activeBackdropDeco,
    addDecoration: (range) => decos.push(range),
  };

  // Track lines already styled as fenced code or blockquote
  const styledCodeLines = new Set<number>();
  const styledQuoteLines = new Set<number>();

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
          } else if (HEADING_CLASSES[name]) {
            const line = doc.lineAt(from);
            decos.push(Decoration.line({ class: `${HEADING_CLASSES[name]} tw-source-heading` }).range(line.from));
          }
          return;
        }

        // ── PURE & LIVE MODES ────────────────────────────────────────────

        // Headings
        const headingClass = HEADING_CLASSES[name];
        if (headingClass) {
          const line = doc.lineAt(from);
          const active = canReveal && selectionTouchesRange(view, line.from, line.to);
          decos.push(Decoration.line({ class: headingClass }).range(line.from));

          const headerMark = node.node.getChild("HeaderMark");
          if (headerMark) {
            const markEnd =
              headerMark.to < line.to && doc.sliceString(headerMark.to, headerMark.to + 1) === " "
                ? headerMark.to + 1
                : headerMark.to;
            if (active) {
              decos.push(activeBackdropDeco.range(line.from, line.to));
              decos.push(syntaxMarkDeco.range(headerMark.from, markEnd));
            } else if (markEnd > headerMark.from) {
              decos.push(hiddenMark.range(headerMark.from, markEnd));
            }
          }
          return;
        }

        // Blockquotes
        if (name === "Blockquote") {
          const startLine = doc.lineAt(from).number;
          const endLine = doc.lineAt(to).number;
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
          const active = canReveal && selectionTouchesRange(view, line.from, line.to);
          const markEnd =
            to < line.to && doc.sliceString(to, to + 1) === " " ? to + 1 : to;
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
          for (let ln = startLine; ln <= endLine; ln++) {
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

            if (isFirst || isLast) {
              const active = canReveal && selectionTouchesRange(view, line.from, line.to);
              if (active) {
                decos.push(syntaxMarkDeco.range(line.from, line.to));
              } else {
                decos.push(Decoration.mark({ class: "tw-codeblock-fence-dim" }).range(line.from, line.to));
              }
            }
          }
          // Skip descending into code block text so nothing inside code is ever transformed
          return false;
        }

        // Horizontal rules
        if (name === "HorizontalRule") {
          const line = doc.lineAt(from);
          const active = canReveal && selectionTouchesRange(view, line.from, line.to);
          if (active) {
            decos.push(activeBackdropDeco.range(from, to));
            decos.push(syntaxMarkDeco.range(from, to));
          } else {
            decos.push(
              Decoration.replace({ widget: new HorizontalRuleWidget() }).range(from, to),
            );
          }
          return;
        }

        // Task list markers (`[ ]` / `[x]`)
        if (name === "TaskMarker") {
          const line = doc.lineAt(from);
          const active = canReveal && selectionTouchesRange(view, from, to);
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
                widget: new TaskCheckboxWidget(checked, from, to, readOnly),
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
            const active = canReveal && selectionTouchesRange(view, from, to);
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
          const active = canReveal && selectionTouchesRange(view, from, to);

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
          const raw = doc.sliceString(from, to);
          const parsed = parseLinkMarkdown(raw);
          if (!parsed) return;
          const active = canReveal && selectionTouchesRange(view, from, to);
          const textFrom = from + 1;
          const textTo = textFrom + parsed.textLen;
          const safe = isSafeUrl(parsed.url);

          if (textTo > textFrom) {
            decos.push(
              Decoration.mark({
                class: safe ? "tw-link" : "tw-link tw-link-unsafe",
                attributes: safe
                  ? { "data-tw-href": parsed.url, title: `${parsed.url}（按住 ⌘/Ctrl 点击打开）` }
                  : { title: "不安全的链接协议" },
              }).range(textFrom, textTo),
            );
          }

          if (active) {
            decos.push(activeBackdropDeco.range(from, to));
            decos.push(syntaxMarkDeco.range(from, textFrom));
            decos.push(syntaxMarkDeco.range(textTo, to));
          } else {
            decos.push(hiddenMark.range(from, textFrom));
            decos.push(hiddenMark.range(textTo, to));
          }
          return;
        }

        // Images (`![alt](url)`) — only real AST Image nodes, never inside code blocks
        if (name === "Image") {
          const raw = doc.sliceString(from, to);
          const parsed = parseImageMarkdown(raw);
          if (!parsed) return;
          const active = canReveal && selectionTouchesRange(view, from, to);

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
      private readonly handleMouseUp: () => void;

      constructor(readonly view: EditorView) {
        this.decorations = buildDecorations(view, plugins);
        this.handleMouseUp = () => {
          if (this.view.state.field(pointerSelectingField)) {
            this.view.dispatch({ effects: setPointerSelectingEffect.of(false) });
          }
        };
        window.addEventListener("mouseup", this.handleMouseUp);
      }

      update(update: ViewUpdate) {
        const modeChanged =
          update.startState.field(editorModeField) !== update.state.field(editorModeField);
        const pointerChanged =
          update.startState.field(pointerSelectingField) !==
          update.state.field(pointerSelectingField);

        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          modeChanged ||
          pointerChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.decorations = buildDecorations(update.view, plugins);
        }
      }

      destroy() {
        window.removeEventListener("mouseup", this.handleMouseUp);
      }
    },
    {
      decorations: (instance) => instance.decorations,
      eventHandlers: {
        mousedown(_event, view) {
          if (view.state.field(editorModeField) === "live") {
            view.dispatch({ effects: setPointerSelectingEffect.of(true) });
          }
          return false;
        },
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
