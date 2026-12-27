import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import type { Tree } from "@lezer/common";
import {
  GFM,
  type MarkdownConfig,
  type MarkdownExtension,
  type MarkdownParser,
  parser as baseMarkdownParser,
} from "@lezer/markdown";

/**
 * Returns the canonical list of Lezer Markdown extensions shared by both
 * the interactive CodeMirror editor and read-only Markdown renderers.
 *
 * By default (when `extraExtensions` is empty), strictly enables standard
 * CommonMark + GFM only. Non-GFM syntax (such as 7-color highlights or
 * CJK punctuation emphasis) is opt-in via plugins.
 */
export function createMarkdownExtensions(
  extraExtensions: MarkdownConfig[] = [],
): MarkdownExtension[] {
  return [GFM, ...extraExtensions];
}

/**
 * Builds a standalone Lezer Markdown parser configured with CommonMark + GFM
 * plus any explicitly provided plugin Markdown extensions.
 */
export function createMarkdownParser(extraExtensions: MarkdownConfig[] = []): MarkdownParser {
  return baseMarkdownParser.configure(createMarkdownExtensions(extraExtensions));
}

/**
 * Parses a Markdown string into a Lezer syntax tree using standard CommonMark + GFM
 * plus any explicitly provided plugin Markdown extensions.
 */
export function parseMarkdown(source: string, extraExtensions: MarkdownConfig[] = []): Tree {
  return createMarkdownParser(extraExtensions).parse(source);
}

/**
 * Parses inline image markdown (`![alt](url "title")`) into alt and url.
 */
export function parseImageMarkdown(raw: string): { alt: string; url: string } | null {
  const match = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/.exec(raw);
  if (!match) return null;
  return { alt: match[1] ?? "", url: match[2] ?? "" };
}

/**
 * Parses inline link markdown (`[label](url "title")`) into label text, length, and url.
 */
export function parseLinkMarkdown(
  raw: string,
): { text: string; textLen: number; url: string } | null {
  const match = /^\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/.exec(raw);
  if (!match) return null;
  const text = match[1] ?? "";
  return { text, textLen: text.length, url: match[2] ?? "" };
}

/**
 * Builds the unified CodeMirror Markdown language support combining:
 * - CommonMark + GFM (tables, task lists, strikethrough, autolinks)
 * - Code block language highlighting via `@codemirror/language-data`
 * - Any user-provided plugin Markdown extensions (strictly opt-in)
 */
export function createMarkdownLanguage(
  extraExtensions: MarkdownConfig[] = [],
  languageResolvers: readonly ((info: string) => string | undefined)[] = [],
  allowCodeHighlight = true,
) {
  return markdown({
    base: markdownLanguage,
    codeLanguages: !allowCodeHighlight
      ? undefined
      : languageResolvers.length
        ? (info) => {
            for (const resolve of languageResolvers) {
              const name = resolve(info);
              if (name) return LanguageDescription.matchLanguageName(languages, name, true);
            }
            return LanguageDescription.matchLanguageName(languages, info, true);
          }
        : languages,
    extensions: createMarkdownExtensions(extraExtensions),
  });
}
