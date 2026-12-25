import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Range, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, type WidgetType } from "@codemirror/view";
import { editorModeField, pointerSelectingField } from "../state/mode-compartment.js";

interface FenceWidgets {
  widget: WidgetType;
  livePreview: () => WidgetType;
}

/** Reuse block replacements until the text, grammar, access or mode changes. */
export function createBlockPreviewField(collect: (state: EditorState) => DecorationSet) {
  function visibleBlocks(state: EditorState, blocks: DecorationSet): DecorationSet {
    if (state.readOnly || !blocks.size) return blocks;
    const live = state.field(editorModeField) === "live";
    const active = new Set<number>();
    const previews: Range<Decoration>[] = [];
    const { ranges } = state.selection;
    for (const range of ranges) {
      blocks.between(range.from, range.to, (from, to, deco) => {
        if (active.has(from)) return;
        active.add(from);
        const preview: FenceWidgets["livePreview"] | undefined = deco.spec.livePreview;
        if (live && preview) {
          previews.push(Decoration.widget({ widget: preview(), block: true, side: 1 }).range(to));
        }
      });
    }
    if (!active.size) return blocks;
    return blocks.update({
      filterFrom: ranges[0]!.from,
      filterTo: ranges[ranges.length - 1]!.to,
      filter: (from) => !active.has(from),
      add: previews,
      sort: true,
    });
  }

  function build(state: EditorState) {
    const blocks = state.field(editorModeField) === "source" ? Decoration.none : collect(state);
    return { tree: syntaxTree(state), blocks, visible: visibleBlocks(state, blocks) };
  }

  return StateField.define<ReturnType<typeof build>>({
    create: build,
    update(value, tr) {
      const { startState, state } = tr;
      if (
        tr.docChanged ||
        state.readOnly !== startState.readOnly ||
        state.field(editorModeField) !== startState.field(editorModeField)
      )
        return build(state);
      // Hold the actual previous display, including already open source blocks.
      // If incremental parsing advanced mid-drag, collect its latest tree once on release.
      if (state.field(pointerSelectingField, false)) return value;
      if (syntaxTree(state) !== value.tree) return build(state);
      if (
        (!tr.selection && !startState.field(pointerSelectingField, false)) ||
        state.readOnly ||
        !value.blocks.size
      )
        return value;
      const visible = visibleBlocks(state, value.blocks);
      return visible === value.visible ? value : { ...value, visible };
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.visible),
  });
}

/** Only a closed, top-level fence with an exact info string may replace entire lines. */
export function createFencePreviewField(
  language: string,
  create: (source: string, readOnly: boolean) => FenceWidgets | null,
) {
  return createBlockPreviewField((state) => {
    const { doc } = state;
    const blocks: Range<Decoration>[] = [];
    for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
      if (node.name !== "FencedCode") continue;
      const info = node.getChild("CodeInfo");
      const close = node.lastChild;
      if (!info || doc.sliceString(info.from, info.to).trim().toLowerCase() !== language) continue;
      if (close?.name !== "CodeMark" || close.from <= info.to) continue;
      const first = doc.lineAt(node.from);
      const last = doc.lineAt(close.from);
      if (last.number <= first.number + 1) continue;
      const source = doc.sliceString(first.to + 1, last.from - 1);
      if (!source.trim()) continue;
      const widgets = create(source, state.readOnly);
      if (widgets)
        blocks.push(Decoration.replace({ ...widgets, block: true }).range(first.from, last.to));
    }
    return Decoration.set(blocks);
  });
}
