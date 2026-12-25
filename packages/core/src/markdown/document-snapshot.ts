import { language, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { EditorState, Text } from "@codemirror/state";
import type { Parser, Tree } from "@lezer/common";
import { parseMarkdown } from "./markdown-language.js";

export interface DocumentSnapshot {
  source: string;
  tree: Tree;
}

const snapshots = new WeakMap<Text, { parser?: Parser; value: DocumentSnapshot }>();

/**
 * CodeMirror can stop parsing near the viewport. Commands that promise a
 * whole-document answer share one complete tree per document and grammar.
 * Decoration passes should continue using syntaxTree and the visible ranges.
 */
export function documentSnapshot(state: EditorState): DocumentSnapshot {
  const { doc } = state;
  const parser = state.facet(language)?.parser;
  const cached = snapshots.get(doc);
  if (cached && cached.parser === parser) return cached.value;

  const source = doc.toString();
  const current = syntaxTree(state);
  const tree =
    current.length === doc.length && syntaxTreeAvailable(state)
      ? current
      : (parser?.parse(source) ?? parseMarkdown(source));
  const value = { source, tree };
  snapshots.set(doc, { parser, value });
  return value;
}
