import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { Facet } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { IterMode, type Tree } from "@lezer/common";
import { documentSnapshot, type DocumentSnapshot } from "../markdown/document-snapshot.js";
import { formatCommandAnnotation } from "../state/mode-compartment.js";
import type { ThatsWritePlugin } from "../types.js";

export const TASK_LIST_PLUGIN_NAME = "task-list";

const enabled = Facet.define<boolean, boolean>({ combine: (values) => values.includes(true) });

/** Enable batch completion without replacing the built-in GFM checkboxes. */
export function taskListPlugin(): ThatsWritePlugin {
  return { name: TASK_LIST_PLUGIN_NAME, cmExtensions: [enabled.of(true)] };
}

// Visit the single editable character inside each GFM marker, including nested lists.
function visitTasks(tree: Tree, from: number, to: number, visit: (pos: number) => void) {
  tree.iterate({
    from,
    to,
    mode: IterMode.IgnoreMounts,
    enter(node) {
      if (node.name === "FencedCode" || node.name === "CodeBlock") return false;
      if (node.name === "TaskMarker") visit(node.from + 1);
    },
  });
}

export interface TaskProgress {
  done: number;
  total: number;
}

/** The source and tree must describe the same Markdown revision. */
export function getTaskProgress(source: string, tree: Tree): TaskProgress {
  let done = 0;
  let total = 0;
  visitTasks(tree, 0, source.length, (pos) => {
    total++;
    if (source[pos] === "x" || source[pos] === "X") done++;
  });
  return { done, total };
}

const progressCache = new WeakMap<DocumentSnapshot, TaskProgress>();

/** Read all GFM tasks, even in a read-only editor or beyond the parsed viewport. */
export function getEditorTaskProgress(view: EditorView): TaskProgress {
  const snapshot = documentSnapshot(view.state);
  let progress = progressCache.get(snapshot);
  if (!progress) {
    progress = Object.freeze(getTaskProgress(snapshot.source, snapshot.tree));
    progressCache.set(snapshot, progress);
  }
  return progress;
}

/** Set tasks on the physical lines touched by the main selection, in one undo step. */
export function setTaskCompletion(view: EditorView, checked: boolean): boolean {
  const { state } = view;
  if (state.readOnly || !state.facet(EditorView.editable) || !state.facet(enabled)) return false;

  const { doc, selection } = state;
  const range = selection.main;
  const from = doc.lineAt(range.from).from;
  // A non-empty selection ending at the next line's start excludes that line.
  const to = doc.lineAt(range.empty ? range.to : range.to - 1).to;
  const tree = ensureSyntaxTree(state, to) ?? documentSnapshot(state).tree;

  const changes: { from: number; to: number; insert: string }[] = [];
  visitTasks(tree, from, to, (pos) => {
    const char = doc.sliceString(pos, pos + 1);
    if (checked ? char === " " : char === "x" || char === "X") {
      changes.push({ from: pos, to: pos + 1, insert: checked ? "x" : " " });
    }
  });
  if (!changes.length) return false;

  view.dispatch({
    changes,
    selection,
    annotations: [formatCommandAnnotation.of(true), isolateHistory.of("full")],
  });
  return true;
}
