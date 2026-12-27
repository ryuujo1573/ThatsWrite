import { HighlightStyle } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

// Keep nested code languages legible in both themes. Heading size and links
// come from the three-mode decorations, so headings need no link underline.
export const thatsWriteHighlightStyle = HighlightStyle.define([
  { tag: tags.heading, fontWeight: "650" },
  { tag: tags.strong, fontWeight: "650" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.link, textDecoration: "underline" },
  {
    tag: [tags.keyword, tags.typeName, tags.namespace, tags.className],
    color: "var(--tw-code-keyword)",
  },
  { tag: [tags.string, tags.regexp, tags.inserted], color: "var(--tw-code-string)" },
  {
    tag: [tags.atom, tags.number, tags.bool, tags.escape, tags.deleted],
    color: "var(--tw-code-text)",
  },
  { tag: [tags.url, tags.labelName, tags.definition(tags.name)], color: "var(--tw-link-color)" },
  { tag: [tags.comment, tags.meta], color: "var(--tw-text-secondary)" },
  { tag: tags.invalid, color: "var(--tw-danger)" },
]);

/**
 * Semantic token-driven CodeMirror 6 theme.
 * All colors and spacing reference `--tw-*` oklch CSS custom properties so
 * light and dark themes switch cleanly without hardcoded color literals.
 */
export const thatsWriteTheme = EditorView.theme({
  "&": {
    color: "var(--tw-text-primary)",
    backgroundColor: "transparent",
    fontSize: "var(--tw-font-size-body, 15px)",
    fontFamily: "var(--tw-font-sans)",
    lineHeight: "1.75",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-scroller": {
    fontFamily: "inherit",
    lineHeight: "inherit",
    overflow: "auto",
  },
  ".cm-content": {
    padding: "var(--tw-content-padding, var(--tw-space-5, 20px) var(--tw-space-6, 24px))",
    caretColor: "var(--tw-accent)",
    minHeight: "240px",
  },
  // A wide replacement widget must not set a minimum width for every paragraph.
  ".cm-content.cm-lineWrapping": {
    minInlineSize: "0",
    maxInlineSize: "100%",
    boxSizing: "border-box",
  },
  ".cm-line": {
    padding: "2px 0",
  },
  // Markdown blank separators should leave room for a real insertion
  // caret without adding the height of an entire typeset paragraph.
  '&[data-tw-mode="pure"] .cm-line:not(.tw-codeblock-line):not(.tw-blockquote-line):has(> br:only-child)':
    {
      lineHeight: "1.2",
      paddingBlock: "0",
    },
  ".cm-panels": {
    backgroundColor: "var(--tw-surface-toolbar)",
    color: "var(--tw-text-secondary)",
    borderColor: "var(--tw-border-subtle)",
  },
  ".cm-panels.cm-panels-bottom": {
    borderTopColor: "var(--tw-border-subtle)",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--tw-accent)",
    borderLeftWidth: "2px",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "var(--tw-selection-bg)",
  },
  ".cm-placeholder": {
    color: "var(--tw-text-muted)",
  },

  // ── Syntax marks (lighter than body text, no pill / border) ───────────
  ".tw-syntax-mark": {
    color: "var(--tw-syntax-mark)",
    fontWeight: "400",
    fontStyle: "normal",
    textDecoration: "none",
  },
  ".tw-highlight-attr": {
    color: "var(--tw-syntax-attr)",
    fontSize: "0.9em",
    fontFamily: "var(--tw-font-mono)",
  },
  ".tw-source-url": {
    color: "var(--tw-syntax-mark)",
    textDecoration: "underline",
    textDecorationStyle: "dotted",
  },

  // ── Active node soft backdrop (Live Preview only) ─────────────────────
  ".tw-active-node": {
    backgroundColor: "var(--tw-active-node-bg)",
    borderRadius: "4px",
    transition: "background-color 140ms ease",
  },

  // ── Headings ──────────────────────────────────────────────────────────
  ".tw-heading": {
    fontWeight: "650",
    letterSpacing: "-0.015em",
    color: "var(--tw-text-strong)",
    paddingTop: "var(--tw-space-3, 12px)",
    paddingBottom: "var(--tw-space-1, 4px)",
  },
  ".tw-h1": { fontSize: "1.75em", lineHeight: "1.3" },
  ".tw-h2": { fontSize: "1.42em", lineHeight: "1.35" },
  ".tw-h3": { fontSize: "1.2em", lineHeight: "1.4" },
  ".tw-h4": { fontSize: "1.06em", lineHeight: "1.45" },
  ".tw-h5, .tw-h6": { fontSize: "1em", lineHeight: "1.5" },
  ".tw-source-heading": {
    paddingTop: "4px",
    paddingBottom: "2px",
  },

  // ── Inline formatting ─────────────────────────────────────────────────
  ".tw-strong": {
    fontWeight: "650",
    color: "var(--tw-text-strong)",
  },
  ".tw-em": {
    fontStyle: "italic",
  },
  ".tw-strike": {
    textDecoration: "line-through",
    color: "var(--tw-text-muted)",
  },
  ".tw-inline-code": {
    fontFamily: "var(--tw-font-mono)",
    fontSize: "0.88em",
    backgroundColor: "var(--tw-code-bg)",
    color: "var(--tw-code-text)",
    padding: "1px 5px",
    borderRadius: "4px",
  },
  ".tw-link": {
    color: "var(--tw-link-color)",
    textDecoration: "underline",
    textUnderlineOffset: "3px",
    textDecorationThickness: "1px",
    cursor: "pointer",
  },
  ".tw-link-unsafe": {
    color: "var(--tw-text-muted)",
    textDecorationStyle: "wavy",
    cursor: "not-allowed",
  },

  // ── 7-color Highlighter ───────────────────────────────────────────────
  ".tw-highlight": {
    borderRadius: "3px",
    padding: "1px 2px",
    boxDecorationBreak: "clone",
  },
  ".tw-highlight-yellow": { backgroundColor: "var(--tw-hl-yellow)" },
  ".tw-highlight-pink": { backgroundColor: "var(--tw-hl-pink)" },
  ".tw-highlight-purple": { backgroundColor: "var(--tw-hl-purple)" },
  ".tw-highlight-cyan": { backgroundColor: "var(--tw-hl-cyan)" },
  ".tw-highlight-red": { backgroundColor: "var(--tw-hl-red)" },
  ".tw-highlight-orange": { backgroundColor: "var(--tw-hl-orange)" },
  ".tw-highlight-gray": { backgroundColor: "var(--tw-hl-gray)" },

  // ── Blockquote & Code Block ───────────────────────────────────────────
  ".tw-blockquote-line": {
    borderInlineStart: "3px solid var(--tw-quote-border)",
    paddingInlineStart: "var(--tw-space-4, 16px)",
    color: "var(--tw-text-secondary)",
    backgroundColor: "var(--tw-quote-bg)",
  },
  ".tw-codeblock-line": {
    direction: "ltr",
    fontFamily: "var(--tw-font-mono)",
    fontSize: "0.88em",
    lineHeight: "1.6",
    backgroundColor: "var(--tw-codeblock-bg)",
    paddingLeft: "var(--tw-space-4, 16px)",
    paddingRight: "var(--tw-space-4, 16px)",
  },
  ".tw-codeblock-first": {
    borderTopLeftRadius: "8px",
    borderTopRightRadius: "8px",
    paddingTop: "var(--tw-space-2, 8px)",
  },
  ".tw-codeblock-last": {
    borderBottomLeftRadius: "8px",
    borderBottomRightRadius: "8px",
    paddingBottom: "var(--tw-space-2, 8px)",
  },
  ".tw-codeblock-fence-dim": {
    color: "var(--tw-syntax-mark)",
    fontSize: "0.85em",
  },

  // ── Lists, Task Checkboxes, HR, Images ────────────────────────────────
  ".tw-bullet-dot": {
    display: "inline-block",
    width: "1.1em",
    color: "var(--tw-text-muted)",
    fontWeight: "600",
    userSelect: "none",
  },
  ".tw-ordered-mark": {
    color: "var(--tw-text-muted)",
    fontVariantNumeric: "tabular-nums",
  },
  ".tw-task-checkbox-wrap": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    verticalAlign: "middle",
    inlineSize: "var(--tw-space-6, 24px)",
    blockSize: "var(--tw-space-6, 24px)",
    maxBlockSize: "1lh",
    // Keep the inline box at the control's height. The label occupies the
    // surrounding leading, never the text or the next line.
    marginBlock: "calc(-1 * var(--tw-space-1, 4px))",
    cursor: "pointer",
  },
  ".tw-task-checkbox": {
    width: "var(--tw-space-4, 16px)",
    height: "var(--tw-space-4, 16px)",
    accentColor: "var(--tw-accent)",
    cursor: "inherit",
    margin: "0",
  },
  ".tw-task-checkbox-wrap:has(:disabled)": { cursor: "default" },
  ".tw-task-checkbox:focus-visible": {
    outline: "2px solid var(--tw-accent)",
    outlineOffset: "2px",
  },
  ".tw-task-done-line": {
    color: "var(--tw-text-muted)",
    textDecoration: "line-through",
  },
  ".tw-hr": {
    display: "block",
    border: "none",
    borderTop: "1px solid var(--tw-border-subtle)",
    margin: "var(--tw-space-3, 12px) 0",
  },
  ".tw-image-card": {
    display: "inline-flex",
    flexDirection: "column",
    gap: "4px",
    margin: "var(--tw-space-2, 8px) 0",
    maxWidth: "100%",
  },
  ".tw-image-el": {
    maxWidth: "100%",
    maxHeight: "360px",
    borderRadius: "8px",
    border: "1px solid var(--tw-border-subtle)",
    objectFit: "contain",
  },
  ".tw-image-caption": {
    fontSize: "12px",
    color: "var(--tw-text-muted)",
  },
  ".tw-image-fallback": {
    display: "inline-block",
    padding: "6px 10px",
    borderRadius: "6px",
    fontSize: "13px",
    color: "var(--tw-text-muted)",
    backgroundColor: "var(--tw-code-bg)",
    border: "1px dashed var(--tw-border-subtle)",
  },

  "@media (prefers-reduced-motion: reduce)": {
    ".tw-active-node": {
      transition: "none",
    },
  },
});
