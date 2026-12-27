import { isolateHistory } from "@codemirror/commands";
import { Facet, Prec, Transaction } from "@codemirror/state";
import { Decoration, EditorView, keymap } from "@codemirror/view";
import { IterMode, type SyntaxNode, type Tree } from "@lezer/common";
import { t } from "../i18n.js";
import { documentSnapshot, type DocumentSnapshot } from "../markdown/document-snapshot.js";
import { getLinkDestination, getLinkTarget } from "../markdown/link-target.js";
import { formatCommandAnnotation } from "../state/mode-compartment.js";
import type { ThatsWritePlugin } from "../types.js";

export { getLinkDestination };
export const OUTLINE_PLUGIN_NAME = "outline";
const enabled = Facet.define<boolean, boolean>({ combine: (values) => values.includes(true) });

/** Positions cover the entire Markdown heading node. Slugs exclude the leading #. */
export interface OutlineHeading {
  level: number;
  text: string;
  slug: string;
  from: number;
  to: number;
}

// Lezer stores plain text in the gaps between syntax nodes. Preserve those gaps,
// including literal punctuation in code, but stop at the end of a link's label.
function headingText(source: string, node: SyntaxNode): string {
  if (node.name.endsWith("Mark") || node.name === "HighlightAttr") return "";
  if (node.name === "Escape") return source.slice(node.from + 1, node.to);
  const label = node.name === "Link" || node.name === "Image";
  let result = "";
  let pos = node.from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    result += source.slice(pos, child.from);
    if (label && child.name === "LinkMark" && child.from !== node.from) return result;
    result += headingText(source, child);
    pos = child.to;
  }
  return result + source.slice(pos, node.to);
}

function normalizeFragment(text: string): string {
  return text.normalize("NFC").toLowerCase().replace(/\s+/gu, "-");
}

/** Collect in document order, sharing a single slug namespace across heading levels. */
export function collectHeadings(source: string, tree: Tree): OutlineHeading[] {
  const headings: OutlineHeading[] = [];
  const nextSuffix = new Map<string, number>();
  tree.iterate({
    mode: IterMode.IgnoreMounts,
    enter(node) {
      if (node.name === "FencedCode" || node.name === "CodeBlock") return false;
      const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name);
      if (!match) return;
      const text = headingText(source, node.node).trim().replace(/\s+/gu, " ");
      if (!text) return false;
      const base =
        normalizeFragment(text.replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, "").trim()) || "section";
      let slug = base;
      let suffix = nextSuffix.get(base) ?? 1;
      while (nextSuffix.has(slug)) slug = `${base}-${suffix++}`;
      nextSuffix.set(base, suffix);
      if (slug !== base) nextSuffix.set(slug, 1);
      headings.push({ level: Number(match[1]), text, slug, from: node.from, to: node.to });
      return false;
    },
  });
  return headings;
}

const indexes = new WeakMap<DocumentSnapshot, readonly OutlineHeading[]>();

function snapshotHeadings(snapshot: DocumentSnapshot): readonly OutlineHeading[] {
  let headings = indexes.get(snapshot);
  if (!headings) {
    headings = collectHeadings(snapshot.source, snapshot.tree);
    indexes.set(snapshot, headings);
  }
  return headings;
}

export function getEditorHeadings(view: EditorView): readonly OutlineHeading[] {
  return snapshotHeadings(documentSnapshot(view.state));
}

export function resolveHeading(
  headings: readonly OutlineHeading[],
  href: string,
): OutlineHeading | undefined {
  if (!href.startsWith("#") || href.length === 1) return;
  let slug: string;
  try {
    slug = normalizeFragment(decodeURIComponent(href.slice(1)));
  } catch {
    return;
  }
  return headings.find((heading) => heading.slug === slug);
}

function sameHeading(a: OutlineHeading, b: OutlineHeading): boolean {
  return (
    a.from === b.from &&
    a.to === b.to &&
    a.slug === b.slug &&
    a.text === b.text &&
    a.level === b.level
  );
}

/** Reject stale targets instead of navigating to an unrelated offset after an edit. */
export function goToHeading(view: EditorView, heading: OutlineHeading): boolean {
  if (!getEditorHeadings(view).some((item) => sameHeading(item, heading))) return false;
  view.dispatch({
    selection: { anchor: heading.from },
    effects: EditorView.scrollIntoView(heading.from, { y: "center" }),
    annotations: Transaction.addToHistory.of(false),
  });
  view.focus();
  return true;
}

/** Only plain text in a top-level paragraph or a blank line is an insertion site. */
function canInsertAtSelection(view: EditorView, tree: Tree): boolean {
  const { doc, selection } = view.state;
  const { from, to } = selection.main;
  const line = doc.lineAt(from);
  if (selection.ranges.length !== 1 || to > line.to) return false;
  let safe = true;
  tree.iterate({
    mode: IterMode.IgnoreMounts,
    from: line.from,
    to: line.to,
    enter(node) {
      if (node.name === "Document" || node.name === "Paragraph") return;
      // Reject a structured block even at its first/last offset. In a plain
      // paragraph, allow touching but never cutting through inline syntax.
      if (node.node.parent?.name !== "Paragraph" || (node.from < to && node.to > from)) {
        safe = false;
      }
      return false;
    },
  });
  return safe;
}

/** Preview the actual transaction, including any grammar extensions, before committing it. */
export function insertHeadingLink(view: EditorView, heading: OutlineHeading): boolean {
  const { state } = view;
  if (state.readOnly || !state.facet(EditorView.editable) || !state.facet(enabled)) return false;
  const before = getEditorHeadings(view);
  if (!before.some((item) => sameHeading(item, heading))) return false;
  const { source, tree } = documentSnapshot(state);
  if (!canInsertAtSelection(view, tree)) return false;

  const { from, to } = state.selection.main;
  const label = (source.slice(from, to) || heading.text).replace(/[\\[\]*_~\x60<>=|&$]/g, "\\$&");
  const href = "#" + heading.slug;
  const insert = "[" + label + "](" + href + ")";
  const end = from + insert.length;
  const tr = state.update({
    changes: { from, to, insert },
    selection: { anchor: end },
    annotations: [formatCommandAnnotation.of(true), isolateHistory.of("full")],
    scrollIntoView: true,
  });
  const next = documentSnapshot(tr.state);
  const link = next.tree.resolve(from, 1).parent;
  if (
    !link ||
    link.name !== "Link" ||
    link.from !== from ||
    link.to !== end ||
    link.parent?.name !== "Paragraph" ||
    link.parent.parent?.name !== "Document" ||
    getLinkDestination(link, next.source) !== href
  )
    return false;

  // An insertion on the blank line preceding a Setext heading can silently
  // join its text and change the slug, breaking other links in the document.
  const after = snapshotHeadings(next);
  if (before.length !== after.length || !resolveHeading(after, href)) return false;
  for (const [index, item] of before.entries()) {
    const mapped = {
      ...item,
      from: tr.changes.mapPos(item.from),
      to: tr.changes.mapPos(item.to),
    };
    if (!sameHeading(after[index]!, mapped)) return false;
  }
  view.dispatch(tr);
  return true;
}

function followFragment(view: EditorView, href: string | undefined): boolean {
  if (!href?.startsWith("#")) return false;
  const heading = resolveHeading(getEditorHeadings(view), href);
  if (heading) goToHeading(view, heading);
  // Also consume broken fragments so the generic link handler cannot open a tab.
  return true;
}

function modifiedClickHref(event: MouseEvent): string | undefined {
  if (!(event.metaKey || event.ctrlKey) || event.button !== 0) return;
  const target = event.target as HTMLElement | null;
  return target?.closest?.<HTMLElement>("[data-tw-href]")?.dataset.twHref;
}

function followAtCursor(view: EditorView): boolean {
  const { head } = view.state.selection.main;
  const { tree, source } = documentSnapshot(view.state);
  const cursor = tree.cursor(IterMode.IgnoreMounts).moveTo(head, 1);
  do {
    if (cursor.name !== "Link") continue;
    return followFragment(view, getLinkDestination(cursor.node, source));
  } while (cursor.parent());
  return false;
}

/** Optional in-document navigation. No syntax extensions or Markdown rewrites. */
export function outlinePlugin(): ThatsWritePlugin {
  return {
    name: OUTLINE_PLUGIN_NAME,
    cmExtensions: [
      enabled.of(true),
      EditorView.contentAttributes.of({ tabindex: "0" }),
      Prec.high(keymap.of([{ key: "Alt-Enter", run: followAtCursor }])),
      Prec.high(
        EditorView.domEventHandlers({
          mousedown(event) {
            // Avoid moving the cursor and rebuilding the Live link before click.
            return modifiedClickHref(event)?.startsWith("#") ?? false;
          },
          click(event, view) {
            return followFragment(view, modifiedClickHref(event));
          },
        }),
      ),
    ],
    decorateNode(node, ctx) {
      // Pure and Live already mark link labels. In Source attach metadata only.
      if (ctx.mode !== "source" || node.name !== "Link") return;
      const href = getLinkTarget(node.node, ctx.view.state.doc)?.href;
      if (!href?.startsWith("#")) return;
      ctx.addDecoration(
        Decoration.mark({
          attributes: { "data-tw-href": href, title: t("⌘/Ctrl + 点击或 Alt + Enter 跳转") },
        }).range(node.from, node.to),
      );
    },
  };
}
