import { language } from "@codemirror/language";
import { type EditorView, type Panel, showPanel } from "@codemirror/view";
import { IterMode, type Tree } from "@lezer/common";
import { localeChanged } from "../editor-locale.js";
import { getLocale, t, type Locale } from "../i18n.js";
import { documentSnapshot } from "../markdown/document-snapshot.js";
import { calloutEnabled, getCalloutHeader } from "./callout-plugin.js";
import type { ThatsWritePlugin } from "../types.js";

export const WRITING_STATS_PLUGIN_NAME = "writing-stats";

export interface WritingStats {
  /** Unicode Han-script code points, including supplementary planes. */
  han: number;
  /** Visible words. Defaults to runs of Latin-script letters and decimal digits. */
  words: number;
  /** Non-whitespace body code points including punctuation, not grapheme clusters. */
  characters: number;
}

const segmenters = new Map<Locale, Intl.Segmenter>();

function wordSegmenter(locale?: Locale) {
  // Chinese writers use the separate Han/Latin counters, as before. Preserve
  // the same public default for hosts that haven't requested segmentation.
  if (!locale || locale.startsWith("zh-") || typeof Intl.Segmenter !== "function") return;
  let segmenter = segmenters.get(locale);
  if (!segmenter) {
    segmenter = new Intl.Segmenter(locale, { granularity: "word" });
    segmenters.set(locale, segmenter);
  }
  return segmenter;
}

const excluded = new Set([
  "FencedCode",
  "CodeBlock",
  "Image",
  "Autolink",
  "URL",
  "LinkReference",
  "LinkLabel",
  "LinkTitle",
  "HTMLBlock",
  "HTMLTag",
  "Comment",
  "CommentBlock",
  "ProcessingInstruction",
  "ProcessingInstructionBlock",
  "HorizontalRule",
  "HardBreak",
  "TaskMarker",
  "TableDelimiter",
  "HighlightAttr",
]);

/**
 * Count prose in the supplied document tree, including link text and inline code.
 * Exclude whole images (including alt/data), code blocks, HTML markup and Markdown
 * markers. Entities remain literal, matching the editor. A selection is a half-open
 * UTF-16 range in the original source: never reparse partial links or code fences.
 */
export function computeWritingStats(
  source: string,
  tree: Tree,
  range?: { from: number; to: number },
  options: { callouts?: boolean; wordLocale?: Locale } = {},
): WritingStats {
  const stats: WritingStats = { han: 0, words: 0, characters: 0 };
  const from = Math.max(0, range?.from ?? 0);
  const to = Math.min(source.length, range?.to ?? source.length);
  if (from >= to) return stats;

  // Lezer stores ordinary prose in the gaps between markup nodes.
  let pos = from;
  // Styling a substring, e.g. a**bc**d, shouldn't split an existing word.
  let inWord = false;
  const segmenter = wordSegmenter(options.wordLocale);
  const prose: string[] = [];
  function countUntil(end: number) {
    const text = source.slice(pos, end);
    if (segmenter && text) prose.push(text);
    for (const char of text) {
      if (!/[\s\p{Cs}]/u.test(char)) stats.characters++;
      if (/\p{Script=Han}/u.test(char)) stats.han++;
      if (segmenter) continue;
      const word = /[\p{Script=Latin}\p{Nd}]/u.test(char);
      if (word && !inWord) stats.words++;
      inWord = word;
    }
  }

  tree.iterate({
    from,
    to,
    mode: IterMode.IgnoreMounts,
    enter(node) {
      if (options.callouts && node.name === "Blockquote") {
        const header = getCalloutHeader(node.node, source);
        if (header) {
          countUntil(Math.min(node.from, to));
          pos = Math.max(pos, header.to);
        }
      }
      // Lezer represents bracketed text such as [!TIP] as a potential
      // shortcut reference even when it is rendered literally. Keep its
      // brackets unless an enabled callout has consumed the header above.
      if (
        node.name === "Link" &&
        !node.node.getChild("URL") &&
        !node.node.getChild("LinkLabel") &&
        node.node.getChildren("LinkMark").length === 2
      )
        return false;
      const escape = node.name === "Escape";
      if (!escape && !excluded.has(node.name) && !node.name.endsWith("Mark")) return;
      countUntil(Math.min(node.from, to));
      if (node.name === "TableDelimiter" || node.name === "HardBreak" || node.name === "Image") {
        inWord = false;
        if (segmenter) prose.push(" ");
      }
      // Keep the escaped punctuation itself.
      pos = Math.max(pos, escape ? node.from + 1 : node.to);
      return false;
    },
  });
  countUntil(to);
  if (segmenter) {
    for (const segment of segmenter.segment(prose.join(""))) {
      if (segment.isWordLike) stats.words++;
    }
  }
  return stats;
}

export function formatWritingStats({ han, words, characters }: WritingStats): string {
  return t("{han} 汉字 · {words} 词 · {characters} 字符", { han, words, characters });
}

function statsPanel(view: EditorView): Panel {
  const dom = view.dom.ownerDocument.createElement("div");
  dom.className = "tw-writing-stats";
  dom.setAttribute("aria-live", "off");
  const total = dom.appendChild(dom.ownerDocument.createElement("span"));
  const selected = dom.appendChild(dom.ownerDocument.createElement("span"));
  let source: string;
  let tree: Tree;
  let callouts: boolean;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function renderSelection() {
    const range = view.state.selection.main;
    const text = range.empty
      ? ""
      : t("选区 {stats}", {
          stats: formatWritingStats(
            computeWritingStats(source, tree, range, { callouts, wordLocale: getLocale() }),
          ),
        });
    if (selected.textContent !== text) selected.textContent = text;
  }

  function refresh() {
    timer = undefined;
    dom.title = wordSegmenter(getLocale())
      ? t("词按当前语言分词，字符按非空白正文码点统计，含标点")
      : t("词按连续拉丁字母和数字统计，字符按非空白正文码点统计，含标点");
    const { state } = view;
    ({ source, tree } = documentSnapshot(state));
    callouts = state.facet(calloutEnabled);
    total.textContent = t("全文 {stats}", {
      stats: formatWritingStats(
        computeWritingStats(source, tree, undefined, { callouts, wordLocale: getLocale() }),
      ),
    });
    renderSelection();
  }

  refresh();
  return {
    dom,
    update(update) {
      const grammarChanged =
        update.startState.facet(language) !== update.state.facet(language) ||
        callouts !== update.state.facet(calloutEnabled);
      if (update.transactions.some(localeChanged)) {
        clearTimeout(timer);
        refresh();
      } else if (update.docChanged || grammarChanged) {
        clearTimeout(timer);
        // Batch long-document edits, and always refresh both counts from one revision.
        if (!grammarChanged && update.state.doc.length > 20_000) timer = setTimeout(refresh, 120);
        else refresh();
      } else if (
        timer === undefined &&
        update.selectionSet &&
        (!update.startState.selection.main.empty || !update.state.selection.main.empty)
      ) {
        renderSelection();
      }
    },
    destroy() {
      clearTimeout(timer);
    },
  };
}

/** A bottom panel local to this editor. Cursor motion never rebuilds the document tree. */
export function writingStatsPlugin(): ThatsWritePlugin {
  return { name: WRITING_STATS_PLUGIN_NAME, cmExtensions: [showPanel.of(statsPanel)] };
}
