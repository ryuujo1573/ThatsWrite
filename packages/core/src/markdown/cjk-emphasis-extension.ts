import type { DelimiterType, InlineContext, MarkdownConfig } from "@lezer/markdown";

const CjkEmphasisDelimiter: DelimiterType = {
  resolve: "Emphasis",
  mark: "EmphasisMark",
};

const CjkStrongDelimiter: DelimiterType = {
  resolve: "StrongEmphasis",
  mark: "EmphasisMark",
};

/**
 * Matches CJK ideographs, Hiragana, Katakana, and Hangul syllables.
 */
const CJK_CHAR_RE = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/;
const PUNCTUATION_RE = /[\p{P}\p{S}]/u;
const WHITESPACE_OR_EMPTY_RE = /^\s*$/;

/**
 * Lezer Markdown inline extension that adds CJK-punctuation-adjacent `*` / `**` / `***`
 * emphasis support (e.g. `中文**“加粗”**中文`, `中文*“斜体”*中文`, `中文**（重点）**中文`),
 * while preserving standard CommonMark flanking rules for non-CJK text.
 *
 * CommonMark forbids `**` from opening when preceded by a non-punctuation CJK character
 * and followed by punctuation (`“`), or closing when preceded by punctuation (`”`) and
 * followed by a CJK character. Relaxing flanking when adjacent to CJK characters matches
 * user expectations in Chinese/Japanese/Korean writing without turning spaced `*` (e.g.
 * `a * b * c`) into emphasis.
 */
export const CjkEmphasisExtension: MarkdownConfig = {
  parseInline: [
    {
      name: "CjkAsteriskEmphasis",
      before: "Emphasis",
      parse(cx: InlineContext, next: number, start: number) {
        // 42 is '*'
        if (next !== 42) return -1;

        let pos = start + 1;
        while (pos < cx.end && cx.char(pos) === 42) {
          pos++;
        }

        const runLen = pos - start;
        const before = start > cx.offset ? cx.slice(start - 1, start) : "";
        const after = pos < cx.end ? cx.slice(pos, pos + 1) : "";

        const pBefore = before.length > 0 && PUNCTUATION_RE.test(before);
        const pAfter = after.length > 0 && PUNCTUATION_RE.test(after);
        const sBefore = WHITESPACE_OR_EMPTY_RE.test(before);
        const sAfter = WHITESPACE_OR_EMPTY_RE.test(after);
        const cjkBefore = before.length > 0 && CJK_CHAR_RE.test(before);
        const cjkAfter = after.length > 0 && CJK_CHAR_RE.test(after);

        const canOpen = !sAfter && (!pAfter || sBefore || pBefore || cjkBefore);
        const canClose = !sBefore && (!pBefore || sAfter || pAfter || cjkAfter);

        if (!canOpen && !canClose) {
          return pos;
        }

        if (runLen === 1) {
          return cx.addDelimiter(CjkEmphasisDelimiter, start, pos, canOpen, canClose);
        }

        if (runLen === 2) {
          return cx.addDelimiter(CjkStrongDelimiter, start, pos, canOpen, canClose);
        }

        // For 3+ asterisks (e.g. `***粗斜体***`), split into Strong(2) + Emphasis(1)
        // in matching nesting order (open: Strong then Emphasis; close: Emphasis then Strong).
        if (runLen === 3) {
          if (canClose && (!canOpen || (pBefore && !pAfter))) {
            cx.addDelimiter(CjkEmphasisDelimiter, start, start + 1, canOpen, true);
            return cx.addDelimiter(CjkStrongDelimiter, start + 1, pos, canOpen, true);
          }
          cx.addDelimiter(CjkStrongDelimiter, start, start + 2, canOpen, canClose);
          return cx.addDelimiter(CjkEmphasisDelimiter, start + 2, pos, canOpen, canClose);
        }

        // For runs of 4+ asterisks, consume pairs of Strong delimiters plus optional Emphasis
        let cur = start;
        while (pos - cur >= 2) {
          cx.addDelimiter(CjkStrongDelimiter, cur, cur + 2, canOpen, canClose);
          cur += 2;
        }
        if (cur < pos) {
          cx.addDelimiter(CjkEmphasisDelimiter, cur, pos, canOpen, canClose);
        }
        return pos;
      },
    },
  ],
};
