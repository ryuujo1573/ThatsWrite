import { syntaxTree } from "@codemirror/language";
import type { EditorView, KeyBinding } from "@codemirror/view";
import { resolveHighlightColor } from "../markdown/highlight-extension.js";
import { formatCommandAnnotation } from "../state/mode-compartment.js";
import { type HeadingLevel, type HighlightColor, isSafeUrl } from "../types.js";

function toggleInlineWrap(view: EditorView, open: string, close: string = open): boolean {
  const { state } = view;
  const { from, to } = state.selection.main;
  const doc = state.doc;

  // Check if selection is already wrapped immediately by open/close
  const before = doc.sliceString(Math.max(0, from - open.length), from);
  const after = doc.sliceString(to, Math.min(doc.length, to + close.length));

  if (before === open && after === close) {
    view.dispatch({
      changes: [
        { from: from - open.length, to: from, insert: "" },
        { from: to, to: to + close.length, insert: "" },
      ],
      selection: { anchor: from - open.length, head: to - open.length },
      annotations: formatCommandAnnotation.of(true),
    });
    return true;
  }

  // Check if selected text itself starts with open and ends with close
  const selected = doc.sliceString(from, to);
  if (selected.startsWith(open) && selected.endsWith(close) && selected.length >= open.length + close.length) {
    const unwrapped = selected.slice(open.length, selected.length - close.length);
    view.dispatch({
      changes: { from, to, insert: unwrapped },
      selection: { anchor: from, head: from + unwrapped.length },
      annotations: formatCommandAnnotation.of(true),
    });
    return true;
  }

  // Wrap selection (or insert placeholder cursor between markers)
  view.dispatch({
    changes: { from, to, insert: `${open}${selected}${close}` },
    selection: {
      anchor: from + open.length,
      head: from + open.length + selected.length,
    },
    annotations: formatCommandAnnotation.of(true),
  });
  return true;
}

export function toggleBold(view: EditorView): boolean {
  return toggleInlineWrap(view, "**");
}

export function toggleItalic(view: EditorView): boolean {
  return toggleInlineWrap(view, "*");
}

export function toggleStrikethrough(view: EditorView): boolean {
  return toggleInlineWrap(view, "~~");
}

export function toggleInlineCode(view: EditorView): boolean {
  return toggleInlineWrap(view, "`");
}

/**
 * Applies, switches, or clears 7-color highlighter (`==text==` for default yellow, `==text=={.color}` for others).
 */
export function setHighlight(view: EditorView, color: HighlightColor | null): boolean {
  const { state } = view;
  const { from, to } = state.selection.main;
  const doc = state.doc;
  const tree = syntaxTree(state);

  // Find if cursor/selection is currently inside a Highlight node
  let activeNode: { from: number; to: number; fullTo: number; currentColor: HighlightColor } | null = null;
  tree.iterate({
    from: Math.max(0, from - 2),
    to: Math.min(doc.length, to + 2),
    enter(node) {
      if (node.name === "Highlight" && node.from <= from && to <= node.to) {
        const afterSlice = doc.sliceString(node.to, Math.min(doc.length, node.to + 20));
        const resolved = resolveHighlightColor(afterSlice);
        activeNode = {
          from: node.from,
          to: node.to,
          fullTo: node.to + resolved.attrLength,
          currentColor: resolved.color,
        };
        return false;
      }
    },
  });

  if (activeNode) {
    const found = activeNode as {
      from: number;
      to: number;
      fullTo: number;
      currentColor: HighlightColor;
    };
    const innerText = doc.sliceString(found.from + 2, found.to - 2);
    // Clear highlight if color is null or clicking the same color again
    if (color === null || color === found.currentColor) {
      view.dispatch({
        changes: { from: found.from, to: found.fullTo, insert: innerText },
        selection: { anchor: found.from, head: found.from + innerText.length },
        annotations: formatCommandAnnotation.of(true),
      });
      return true;
    }
    // Switch color atomically
    const nextAttr = color === "yellow" ? "" : `{.${color}}`;
    const replacement = `==${innerText}==${nextAttr}`;
    view.dispatch({
      changes: { from: found.from, to: found.fullTo, insert: replacement },
      selection: { anchor: found.from + 2, head: found.from + 2 + innerText.length },
      annotations: formatCommandAnnotation.of(true),
    });
    return true;
  }

  if (color === null) return false;
  const close = color === "yellow" ? "==" : `=={.${color}}`;
  return toggleInlineWrap(view, "==", close);
}

export function setHeading(view: EditorView, level: HeadingLevel): boolean {
  const { state } = view;
  const { from } = state.selection.main;
  const line = state.doc.lineAt(from);
  const existing = /^(#{1,6})\s+/.exec(line.text);
  const currentLevel = existing?.[1]?.length ?? 0;

  if (level === 0 || currentLevel === level) {
    if (!existing) return false;
    const removeLen = existing[0].length;
    view.dispatch({
      changes: { from: line.from, to: line.from + removeLen, insert: "" },
      selection: { anchor: Math.max(line.from, from - removeLen) },
      annotations: formatCommandAnnotation.of(true),
    });
    return true;
  }

  const prefix = `${"#".repeat(level)} `;
  if (existing) {
    const removeLen = existing[0].length;
    view.dispatch({
      changes: { from: line.from, to: line.from + removeLen, insert: prefix },
      selection: { anchor: Math.max(line.from + prefix.length, from - removeLen + prefix.length) },
      annotations: formatCommandAnnotation.of(true),
    });
  } else {
    view.dispatch({
      changes: { from: line.from, to: line.from, insert: prefix },
      selection: { anchor: from + prefix.length },
      annotations: formatCommandAnnotation.of(true),
    });
  }
  return true;
}

function toggleLinePrefix(view: EditorView, prefix: string, matchPattern: RegExp): boolean {
  const { state } = view;
  const { from, to } = state.selection.main;
  const startLine = state.doc.lineAt(from).number;
  const endLine = state.doc.lineAt(to).number;

  let allMatched = true;
  for (let ln = startLine; ln <= endLine; ln++) {
    if (!matchPattern.test(state.doc.line(ln).text)) {
      allMatched = false;
      break;
    }
  }

  const changes: Array<{ from: number; to: number; insert: string }> = [];
  for (let ln = startLine; ln <= endLine; ln++) {
    const line = state.doc.line(ln);
    const match = matchPattern.exec(line.text);
    if (allMatched && match) {
      changes.push({ from: line.from, to: line.from + match[0].length, insert: "" });
    } else if (!match) {
      changes.push({ from: line.from, to: line.from, insert: prefix });
    }
  }

  if (changes.length === 0) return false;
  view.dispatch({
    changes,
    annotations: formatCommandAnnotation.of(true),
  });
  return true;
}

export function toggleBulletList(view: EditorView): boolean {
  return toggleLinePrefix(view, "- ", /^\s*[-*+]\s+(?!\[[ xX]\])/);
}

export function toggleOrderedList(view: EditorView): boolean {
  const { state } = view;
  const { from, to } = state.selection.main;
  const startLine = state.doc.lineAt(from).number;
  const endLine = state.doc.lineAt(to).number;
  const pattern = /^\s*\d+[.)]\s+/;

  let allOrdered = true;
  for (let ln = startLine; ln <= endLine; ln++) {
    if (!pattern.test(state.doc.line(ln).text)) {
      allOrdered = false;
      break;
    }
  }

  const changes: Array<{ from: number; to: number; insert: string }> = [];
  let index = 1;
  for (let ln = startLine; ln <= endLine; ln++) {
    const line = state.doc.line(ln);
    const match = pattern.exec(line.text);
    if (allOrdered && match) {
      changes.push({ from: line.from, to: line.from + match[0].length, insert: "" });
    } else if (!match) {
      changes.push({ from: line.from, to: line.from, insert: `${index}. ` });
      index++;
    }
  }

  if (changes.length === 0) return false;
  view.dispatch({
    changes,
    annotations: formatCommandAnnotation.of(true),
  });
  return true;
}

export function toggleTaskList(view: EditorView): boolean {
  return toggleLinePrefix(view, "- [ ] ", /^\s*[-*+]\s+\[[ xX]\]\s+/);
}

export function toggleBlockquote(view: EditorView): boolean {
  return toggleLinePrefix(view, "> ", /^\s*>\s?/);
}

export function insertCodeBlock(view: EditorView, language = ""): boolean {
  const { state } = view;
  const { from, to } = state.selection.main;
  const selected = state.doc.sliceString(from, to);
  const line = state.doc.lineAt(from);
  const leadingNewline = line.from === from ? "" : "\n";
  const block = `${leadingNewline}\`\`\`${language}\n${selected}\n\`\`\`\n`;
  const cursorPos = from + leadingNewline.length + 3 + language.length + 1 + selected.length;

  view.dispatch({
    changes: { from, to, insert: block },
    selection: { anchor: cursorPos },
    annotations: formatCommandAnnotation.of(true),
  });
  return true;
}

export function insertHorizontalRule(view: EditorView): boolean {
  const { state } = view;
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  const prefix = line.from === from ? "" : "\n";
  const insert = `${prefix}---\n`;
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    annotations: formatCommandAnnotation.of(true),
  });
  return true;
}

export function insertLink(view: EditorView, url: string, label?: string): boolean {
  const trimmedUrl = url.trim();
  if (!isSafeUrl(trimmedUrl)) return false;
  const { state } = view;
  const { from, to } = state.selection.main;
  const selected = state.doc.sliceString(from, to);
  const linkText = (label?.trim() || selected || trimmedUrl);
  const markdown = `[${linkText}](${trimmedUrl})`;

  view.dispatch({
    changes: { from, to, insert: markdown },
    selection: { anchor: from + markdown.length },
    annotations: formatCommandAnnotation.of(true),
  });
  return true;
}

export function insertImage(view: EditorView, url: string, alt = ""): boolean {
  const trimmedUrl = url.trim();
  if (!isSafeUrl(trimmedUrl, { allowDataImage: true })) return false;
  const { state } = view;
  const { from, to } = state.selection.main;
  const markdown = `![${alt.trim()}](${trimmedUrl})`;

  view.dispatch({
    changes: { from, to, insert: markdown },
    selection: { anchor: from + markdown.length },
    annotations: formatCommandAnnotation.of(true),
  });
  return true;
}

export const thatsWriteKeymap: KeyBinding[] = [
  { key: "Mod-b", run: toggleBold },
  { key: "Mod-i", run: toggleItalic },
  { key: "Mod-Shift-s", run: toggleStrikethrough },
  { key: "Mod-e", run: toggleInlineCode },
  { key: "Mod-Alt-1", run: (v) => setHeading(v, 1) },
  { key: "Mod-Alt-2", run: (v) => setHeading(v, 2) },
  { key: "Mod-Alt-3", run: (v) => setHeading(v, 3) },
  { key: "Mod-Alt-0", run: (v) => setHeading(v, 0) },
];
