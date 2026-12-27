import { redo as cmRedo, undo as cmUndo } from "@codemirror/commands";
import { Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createThatsWriteEditor, tableEditingPlugin, type EditorMode } from "@thatswrite/core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as Y from "yjs";
import { createCollaborationPlugin, redo, undo } from "./binding.js";

beforeAll(() => {
  if (typeof Range.prototype.getClientRects === "function") return;
  Range.prototype.getClientRects = () => document.body.getClientRects();
  return () => {
    Reflect.deleteProperty(Range.prototype, "getClientRects");
  };
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
});

function client(seed: string | Y.Doc, initialMode: EditorMode = "source") {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  cleanups.push(() => doc.destroy());
  const text = doc.getText("markdown");
  if (typeof seed === "string") text.insert(0, seed);
  else Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed));
  const parent = document.body.appendChild(document.createElement("div"));
  const changes: Transaction[] = [];
  const plugin = createCollaborationPlugin(doc, awareness);
  const editor = createThatsWriteEditor({
    parent,
    initialValue: text.toString(),
    initialMode,
    plugins: [
      plugin,
      {
        name: "observe",
        cmExtensions: [
          EditorView.updateListener.of((update) => {
            changes.push(...update.transactions.filter((tr) => tr.docChanged));
          }),
        ],
      },
    ],
  });
  cleanups.push(() => {
    editor.destroy();
    parent.remove();
  });
  return { doc, awareness, text, editor, view: editor.view, changes, plugin };
}

type Client = ReturnType<typeof client>;

function deliver(from: Client, to: Client) {
  const update = Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(to.doc));
  Y.applyUpdate(to.doc, update);
  Y.applyUpdate(to.doc, update);
  expect(to.editor.getValue()).toBe(to.text.toString());
}

function shareCursor(from: Client, to: Client) {
  const update = encodeAwarenessUpdate(from.awareness, [from.awareness.clientID]);
  applyAwarenessUpdate(to.awareness, update, "peer");
}

function typeAt({ view }: Client, anchor: number, insert: string) {
  view.dispatch({ selection: { anchor } });
  view.dispatch({ ...view.state.replaceSelection(insert), userEvent: "input.type" });
}

describe("online Markdown binding", () => {
  it("merges concurrent insertions at the same offset and undoes only this replica", () => {
    const a = client("ab", "live");
    const b = client(a.doc, "pure");
    typeAt(a, 1, "天");
    typeAt(b, 1, "🌙");
    deliver(a, b);
    deliver(b, a);
    const merged = a.editor.getValue();
    expect(["a天🌙b", "a🌙天b"]).toContain(merged);
    expect(b.editor.getValue()).toBe(merged);
    expect(undo(a.view)).toBe(true);
    expect(a.editor.getValue()).toBe("a🌙b");
    deliver(a, b);
    expect(undo(a.view)).toBe(false);
    expect(redo(a.view)).toBe(true);
    deliver(a, b);
    expect(b.editor.getValue()).toBe(merged);
    expect(undo(b.view)).toBe(true);
    deliver(b, a);
    expect(a.editor.getValue()).toBe("a天b");
  });

  it("preserves a concurrent insertion inside a deleted range on undo and redo", () => {
    const a = client("abcd");
    const b = client(a.doc);
    a.view.dispatch({ changes: { from: 1, to: 3 } });
    typeAt(b, 2, "X");
    deliver(b, a);
    deliver(a, b);
    expect(a.editor.getValue()).toBe("aXd");
    expect(undo(a.view)).toBe(true);
    deliver(a, b);
    expect(b.editor.getValue()).toBe("abXcd");
    expect(redo(a.view)).toBe(true);
    deliver(a, b);
    expect(b.editor.getValue()).toBe("aXd");
  });

  it("does not escape a remote heading in Pure Edit or echo a second change", () => {
    const a = client("#");
    const b = client(a.doc, "pure");
    typeAt(a, 1, " ");
    deliver(a, b);
    expect(b.editor.getValue()).toBe("# ");
    expect(b.changes).toHaveLength(1);
    expect(b.changes[0]?.annotation(Transaction.remote)).toBe(true);
    expect(undo(b.view)).toBe(false);
    expect(cmUndo(b.view)).toBe(false);
    expect(Y.encodeStateVector(b.doc)).toEqual(Y.encodeStateVector(a.doc));
    expect(undo(a.view)).toBe(true);
    deliver(a, b);
    typeAt(b, 1, " ");
    expect(b.editor.getValue()).toBe("\\# ");
    deliver(b, a);
    expect(a.editor.getValue()).toBe("\\# ");
  });

  it("keeps directional selections and local history through all modes and plugin refresh", () => {
    const a = client("abc");
    a.view.dispatch({ selection: { anchor: 2, head: 1 } });
    a.view.dispatch(a.view.state.replaceSelection("XY"));
    const selection = a.view.state.selection;
    a.editor.setPlugins([a.plugin]);
    for (const mode of ["pure", "live", "source"] as const) {
      a.editor.setMode(mode);
      expect(a.view.state.selection.eq(selection)).toBe(true);
      expect(a.editor.getValue()).toBe("aXYc");
      expect(a.text.toString()).toBe("aXYc");
    }
    expect(cmUndo(a.view)).toBe(false);
    expect(undo(a.view)).toBe(true);
    expect(a.view.state.selection.main).toMatchObject({ anchor: 2, head: 1 });
    expect(a.editor.getValue()).toBe("abc");
    expect(redo(a.view)).toBe(true);
    expect(a.view.state.selection.main.head).toBe(3);
  });

  it("handles keyboard and native undo without falling through to CM history", () => {
    const a = client("a");
    typeAt(a, 1, "b");
    const key = new KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    a.view.contentDOM.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
    expect(a.editor.getValue()).toBe("a");
    const redoEvent = new InputEvent("beforeinput", {
      inputType: "historyRedo",
      bubbles: true,
      cancelable: true,
    });
    a.view.contentDOM.dispatchEvent(redoEvent);
    expect(redoEvent.defaultPrevented).toBe(true);
    expect(a.editor.getValue()).toBe("ab");
    a.editor.setReadOnly(true);
    expect(undo(a.view)).toBe(false);
    expect(a.text.toString()).toBe("ab");
  });

  it("uses the local stack from a focused task checkbox after a peer edit", () => {
    const a = client("- [ ] task", "pure");
    const b = client(a.doc);
    const checkbox = a.view.contentDOM.querySelector<HTMLInputElement>(".tw-task-checkbox")!;
    checkbox.focus();
    checkbox.click();
    expect(a.text.toString()).toBe("- [x] task");
    typeAt(b, b.text.length, "!");
    deliver(b, a);
    // Updating the task label may replace the native input.
    const active = a.view.contentDOM.querySelector<HTMLInputElement>(".tw-task-checkbox")!;
    active.focus();
    active.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "z",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(a.text.toString()).toBe("- [ ] task!");
    deliver(a, b);
    expect(b.editor.getValue()).toBe("- [ ] task!");
    active.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "historyRedo",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(a.text.toString()).toBe("- [x] task!");
    expect(cmUndo(a.view)).toBe(false);
  });

  it.each(["pure", "live"] as const)(
    "keeps peer text on native cell undo, redo and late browser input in %s",
    async (mode) => {
      const source = "A|B\n---|---\nabc|d";
      const a = client(source, mode);
      const b = client(a.doc);
      a.editor.setPlugins([tableEditingPlugin(), a.plugin]);
      a.view.contentDOM.querySelector<HTMLElement>("td")!.click();
      await Promise.resolve();
      const input = () => a.view.contentDOM.querySelector<HTMLInputElement>(".tw-table-input")!;
      const field = input();
      field.value = "abXc";
      field.setSelectionRange(3, 3);
      field.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
      expect(a.text.toString()).toContain("abXc");
      typeAt(b, source.indexOf("abc") + 1, "Y");
      deliver(b, a);
      expect(input().value).toBe("aYbXc");
      input().dispatchEvent(
        new KeyboardEvent("keydown", { ctrlKey: true, key: "z", bubbles: true, cancelable: true }),
      );
      expect(input().value).toBe("aYbc");
      expect(cmRedo(a.view)).toBe(false);
      input().dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "historyRedo",
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(input().value).toBe("aYbXc");
      input().value = "abXc";
      input().dispatchEvent(new InputEvent("input", { inputType: "historyRedo", bubbles: true }));
      expect(input().value).toBe("aYbXc");
      deliver(a, b);
      expect(b.editor.getValue()).toBe(source.replace("abc", "aYbXc"));
      expect(undo(a.view)).toBe(true);
      expect(undo(a.view)).toBe(false);
      deliver(a, b);
      expect(b.editor.getValue()).toBe(source.replace("abc", "aYbc"));
    },
  );

  it("detaches the binding and starts a fresh local stack after provider removal", () => {
    const a = client("a");
    typeAt(a, 1, "b");
    a.editor.setPlugins([]);
    expect(undo(a.view)).toBe(false);
    expect(cmUndo(a.view)).toBe(false);
    typeAt(a, 2, "c");
    expect(a.text.toString()).toBe("ab");
    expect(cmUndo(a.view)).toBe(true);
    expect(a.editor.getValue()).toBe("ab");
    expect(cmRedo(a.view)).toBe(true);
    a.text.insert(0, "peer");
    expect(a.editor.getValue()).toBe("abc");
    expect(a.text.toString()).toBe("peerab");
  });

  it("rejects mismatched sessions and stale initial content before any text write", () => {
    const a = client("data");
    const b = client("other");
    expect(() => createCollaborationPlugin(a.doc, b.awareness)).toThrow();
    expect(() =>
      createThatsWriteEditor({
        parent: document.createElement("div"),
        initialValue: "stale",
        plugins: [createCollaborationPlugin(a.doc, a.awareness)],
      }),
    ).toThrow(/must match/);
    expect(a.text.toString()).toBe("data");
  });

  it("receives remote edits while locked and ignores stale controlled values", () => {
    const a = client("a");
    const b = client(a.doc, "pure");
    b.editor.setValue("stale");
    expect(b.text.toString()).toBe("a");
    b.editor.setReadOnly(true);
    typeAt(b, 1, "blocked");
    typeAt(a, 1, "b");
    deliver(a, b);
    expect(b.editor.getValue()).toBe("ab");
    b.editor.setReadOnly(false);
    typeAt(b, 2, "c");
    deliver(b, a);
    expect(a.editor.getValue()).toBe("abc");
    b.doc.destroy();
    typeAt(b, 0, "blocked");
    expect(undo(b.view)).toBe(false);
    expect(b.editor.getValue()).toBe("abc");
  });

  it("draws relative cursors and selections, moves the same marker and removes departed peers", async () => {
    const a = client("abcd");
    const b = client(a.doc, "pure");
    // jsdom has no layout. Only the pixel measurements are synthetic.
    vi.spyOn(b.view, "coordsAtPos").mockImplementation((pos) => new DOMRect(pos * 8, 32, 0, 16));
    vi.spyOn(b.view, "posAtCoords").mockImplementation(({ x }) => (x < 2 ? 0 : 4));
    a.awareness.setLocalStateField("user", { name: "<img src=x>", color: "#4682aa" });
    a.view.focus();
    a.view.dispatch({ selection: { anchor: 3, head: 1 } });
    shareCursor(a, b);
    const caret = () => b.view.dom.querySelector<HTMLElement>(".tw-peer-caret");
    await vi.waitFor(() => expect(caret()?.textContent).toBe("<img src=x>"));
    const node = caret();
    expect(node?.querySelector("img")).toBeNull();
    expect(node?.style.left).toBe("8px");
    expect(b.view.dom.querySelector(".tw-peer-selection")).not.toBeNull();
    expect(b.view.contentDOM.textContent).toBe("abcd");
    typeAt(b, 0, "!");
    await vi.waitFor(() => expect(caret()?.style.left).toBe("16px"));
    expect(caret()).toBe(node);
    removeAwarenessStates(b.awareness, [a.doc.clientID], "disconnect");
    await vi.waitFor(() => expect(caret()).toBeNull());
    expect(b.view.dom.querySelector(".tw-peer-selection")).toBeNull();
    a.view.contentDOM.blur();
    await vi.waitFor(() => expect(a.awareness.getLocalState()?.cursor).toBeNull());
    a.view.focus();
    a.view.dispatch({ selection: { anchor: 1 } });
    expect(a.awareness.getLocalState()?.cursor).toBeTruthy();
    a.editor.destroy();
    expect(a.awareness.getLocalState()?.cursor).toBeNull();
    a.text.insert(0, "after destroy");
    expect(a.changes).toHaveLength(0);
  });

  it("rejects malformed remote labels, CSS and positions without creating foreign roots", async () => {
    const a = client("test");
    const b = client(a.doc);
    vi.spyOn(b.view, "coordsAtPos").mockReturnValue(new DOMRect(8, 32, 0, 16));
    const head = Y.createRelativePositionFromTypeIndex(a.text, 1);
    const user = { name: "Alice", color: "#123456" };
    const cursor = { anchor: head, head };
    a.awareness.setLocalState({ user, cursor });
    shareCursor(a, b);
    const caret = () => b.view.dom.querySelector(".tw-peer-caret");
    await vi.waitFor(() => expect(caret()).not.toBeNull());
    for (const invalid of [
      { user: { ...user, color: "#123456;background:url(x)" }, cursor },
      { user: { ...user, name: "A\u202eB" }, cursor },
      { user: { ...user, name: "a".repeat(500) }, cursor },
      { user, cursor: { anchor: head, head: { tname: "unexpected", item: null } } },
      { user, cursor: { anchor: head, head: { ...head, item: { client: 0, clock: -1 } } } },
      { user, cursor: { anchor: [], head } },
    ]) {
      a.awareness.setLocalState(invalid);
      shareCursor(a, b);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      expect(caret()).toBeNull();
    }
    expect(b.doc.share.has("unexpected")).toBe(false);
    expect(b.editor.getValue()).toBe("test");
  });
});
