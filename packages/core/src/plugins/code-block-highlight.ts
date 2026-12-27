import { LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightCode, tagHighlighter, tags } from "@lezer/highlight";
import { thatsWriteHighlightStyle } from "../theme/cm-theme.js";
import {
  isCodeBlockSupported,
  languageToken,
  maxInfoLength,
  resolveCodeLanguage,
} from "./code-block-info.js";

// Stable classes for both renderers. The stylesheet scopes these to code so
// that Markdown outside a fence keeps its normal typography and link colors.
const tokens = tagHighlighter([
  {
    tag: [tags.keyword, tags.typeName, tags.namespace, tags.className, tags.tagName, tags.operator],
    class: "tw-code-keyword",
  },
  { tag: [tags.string, tags.regexp, tags.inserted], class: "tw-code-string" },
  { tag: [tags.atom, tags.number, tags.bool, tags.escape, tags.deleted], class: "tw-code-literal" },
  {
    tag: [
      tags.url,
      tags.labelName,
      tags.definition(tags.name),
      tags.function(tags.name),
      tags.propertyName,
      tags.attributeName,
    ],
    class: "tw-code-name",
  },
  { tag: tags.comment, class: "tw-code-comment" },
  { tag: tags.meta, class: "tw-code-meta" },
  { tag: tags.invalid, class: "tw-code-invalid" },
]);

// CM only uses the first fallback highlighter. Preserve the kernel's own
// classes (also used by core without the React stylesheet) and host overrides.
export const codeBlockHighlighting = syntaxHighlighting(
  {
    style(tags) {
      const base = thatsWriteHighlightStyle.style(tags);
      const token = tokens.style(tags);
      return base && token ? base + " " + token : (base ?? token);
    },
  },
  { fallback: true },
);

type CodeToken = { text: string; className: string };

// Standalone parsing is synchronous and lacks CM's viewport/incremental parser.
// Limit both parser input and the number of DOM fragments a snippet can produce.
const maxCodeLength = 100_000;
const maxFragments = 20_000;

/** Read-only syntax tokens per line, or null to keep the original plain text. */
export async function highlightCodeBlock(
  code: string,
  info: string,
  signal?: AbortSignal,
): Promise<CodeToken[][] | null> {
  if (
    !code ||
    code.length > maxCodeLength ||
    !info ||
    info.length > maxInfoLength ||
    signal?.aborted ||
    !isCodeBlockSupported(info)
  ) {
    return null;
  }
  // Match @codemirror/lang-markdown's first-token handling for spaced metadata.
  const first = /^\S*/.exec(info)![0];
  const name = resolveCodeLanguage(first) ?? first;
  if (!languageToken.test(name)) return null;
  try {
    const language = LanguageDescription.matchLanguageName(languages, name, true);
    if (!language) return null;
    const support = await language.load();
    if (signal?.aborted) return null;
    const tree = support.language.parser.parse(code);
    let line: CodeToken[] = [];
    const lines = [line];
    let fragments = 0;
    highlightCode(
      code,
      tree,
      tokens,
      (text, className) => {
        if (++fragments <= maxFragments) line.push({ text, className });
      },
      () => {
        if (++fragments <= maxFragments) {
          line = [];
          lines.push(line);
        }
      },
    );
    return fragments <= maxFragments ? lines : null;
  } catch {
    // An unavailable language chunk or a parser failure must never hide code.
    return null;
  }
}
