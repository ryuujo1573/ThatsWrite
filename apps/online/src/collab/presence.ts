import { EditorSelection, StateEffect, type Extension } from "@codemirror/state";
import {
  layer,
  RectangleMarker,
  ViewPlugin,
  type EditorView,
  type ViewUpdate,
} from "@codemirror/view";
import type { YSyncConfig } from "y-codemirror.next";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { identity, readCursor } from "./wire.js";
import type { Cursor } from "../shared/protocol.js";

const refresh = StateEffect.define<null>();

function peerRange(state: Record<string, unknown>, doc: Y.Doc, length: number) {
  if (!identity(state?.user)) return null;
  const { name, color } = state.user;
  const cursor = readCursor(state.cursor);
  if (!cursor) return null;
  const anchor = Y.createAbsolutePositionFromRelativePosition(
    Y.createRelativePositionFromJSON(cursor.anchor),
    doc,
  );
  const head = Y.createAbsolutePositionFromRelativePosition(
    Y.createRelativePositionFromJSON(cursor.head),
    doc,
  );
  const text = doc.getText("markdown");
  if (anchor?.type !== text || head?.type !== text || anchor.index > length || head.index > length)
    return null;
  return { name, color, range: EditorSelection.range(anchor.index, head.index), assoc: head.assoc };
}

// Keep the same DOM element as a peer moves. CodeMirror measures the range,
// including bidi text, wrapping and scroll offsets, outside contenteditable.
class PeerMarker {
  constructor(
    readonly box: RectangleMarker,
    readonly client: number,
    readonly color: string,
    readonly label?: string,
    readonly flip = false,
    readonly below = false,
  ) {}

  eq(other: PeerMarker) {
    return (
      this.client === other.client &&
      this.label === other.label &&
      this.color === other.color &&
      this.flip === other.flip &&
      this.below === other.below &&
      this.box.eq(other.box)
    );
  }

  draw() {
    const node = this.box.draw();
    node.style.setProperty("--tw-peer-color", this.color);
    if (this.label) {
      const tag = node.ownerDocument.createElement("bdi");
      tag.textContent = this.label;
      tag.classList.toggle("tw-peer-left", this.flip);
      tag.classList.toggle("tw-peer-below", this.below);
      node.append(tag);
    }
    return node;
  }

  update(node: HTMLElement, previous: PeerMarker) {
    if (
      this.client !== previous.client ||
      this.color !== previous.color ||
      this.label !== previous.label ||
      !this.box.update(node, previous.box)
    )
      return false;
    node.firstElementChild?.classList.toggle("tw-peer-left", this.flip);
    node.firstElementChild?.classList.toggle("tw-peer-below", this.below);
    return true;
  }
}

function markers(view: EditorView, awareness: Awareness) {
  const carets: PeerMarker[] = [];
  const selections: PeerMarker[] = [];
  for (const [id, state] of awareness.getStates()) {
    if (id === awareness.clientID || !Number.isSafeInteger(id) || id < 0) continue;
    const peer = peerRange(state, awareness.doc, view.state.doc.length);
    if (!peer) continue;
    const { range, assoc, name, color } = peer;
    const { from, to } = view.viewport;
    if (range.head >= from && range.head <= to) {
      const cursor = EditorSelection.cursor(range.head, assoc);
      for (const box of RectangleMarker.forRange(view, "tw-peer-caret", cursor)) {
        const flip = box.left - view.scrollDOM.scrollLeft > view.scrollDOM.clientWidth / 2;
        const below = box.top - view.scrollDOM.scrollTop < view.defaultLineHeight;
        carets.push(new PeerMarker(box, id, color, name, flip, below));
      }
    }
    if (!range.empty && range.to > from && range.from < to) {
      for (const box of RectangleMarker.forRange(view, "tw-peer-selection", range)) {
        selections.push(new PeerMarker(box, id, color));
      }
    }
  }
  return [...carets, ...selections];
}

export function presence(sync: YSyncConfig, awareness: Awareness): Extension {
  return [
    ViewPlugin.define((view) => {
      let destroyed = false;
      let pending = false;
      const redraw = ({
        added,
        updated,
        removed,
      }: Record<"added" | "updated" | "removed", number[]>) => {
        if (pending || ![...added, ...updated, ...removed].some((id) => id !== awareness.clientID))
          return;
        pending = true;
        queueMicrotask(() => {
          pending = false;
          if (!destroyed) view.dispatch({ effects: refresh.of(null) });
        });
      };
      const clear = () => {
        if (awareness.getLocalState()?.cursor != null) awareness.setLocalStateField("cursor", null);
      };
      awareness.on("change", redraw);
      return {
        update(update: ViewUpdate) {
          if (!view.hasFocus || view.state.readOnly) {
            clear();
          } else if (update.selectionSet || update.docChanged || update.focusChanged) {
            if (!awareness.getLocalState()) return;
            const { yanchor, yhead } = sync.toYRange(view.state.selection.main);
            const cursor: Cursor = {
              anchor: Y.relativePositionToJSON(yanchor),
              head: Y.relativePositionToJSON(yhead),
            };
            awareness.setLocalStateField("cursor", cursor);
          }
        },
        destroy() {
          destroyed = true;
          awareness.off("change", redraw);
          clear();
        },
      };
    }),
    layer({
      above: true,
      class: "tw-peer-layer",
      update: (update) =>
        update.docChanged ||
        update.viewportChanged ||
        update.transactions.some((tr) => tr.effects.some((effect) => effect.is(refresh))),
      markers: (view) => markers(view, awareness),
    }),
  ];
}
