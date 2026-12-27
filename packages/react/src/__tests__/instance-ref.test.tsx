import { act, createRef } from "react";
import { describe, it, expect } from "vitest";
import type { ThatsWriteEditorInstance } from "@thatswrite/core";
import { ThatsWriteEditor, outlinePlugin } from "../index.js";
import { mount } from "./test-dom.js";

describe("ThatsWriteEditor host ref", () => {
  it("keeps a live editor across mode and plugin changes and clears the ref on unmount", () => {
    const ref = createRef<ThatsWriteEditorInstance>();
    const { rerender, unmount } = mount(
      <ThatsWriteEditor ref={ref} mode="source" defaultValue="abc" />,
    );
    const instance = ref.current!;
    expect(instance.getValue()).toBe("abc");
    act(() => instance.view.dispatch({ selection: { anchor: 2, head: 0 } }));
    rerender(<ThatsWriteEditor ref={ref} mode="live" plugins={[outlinePlugin()]} readOnly />);
    expect(ref.current).toBe(instance);
    expect(instance.view.state.readOnly).toBe(true);
    expect(instance.view.state.selection.main).toMatchObject({ anchor: 2, head: 0 });
    unmount();
    expect(ref.current).toBeNull();
  });
  it("detaches an old ref without moving another editor's instance", () => {
    const first = createRef<ThatsWriteEditorInstance>();
    const next = createRef<ThatsWriteEditorInstance>();
    const other = createRef<ThatsWriteEditorInstance>();
    const app = (swap: boolean) => (
      <>
        <ThatsWriteEditor ref={swap ? next : first} defaultValue="a" />
        <ThatsWriteEditor ref={other} defaultValue="b" />
      </>
    );
    const { rerender } = mount(app(false));
    const editor = first.current;
    rerender(app(true));
    expect(first.current).toBeNull();
    expect(next.current).toBe(editor);
    expect(next.current?.getValue()).toBe("a");
    expect(other.current?.getValue()).toBe("b");
  });
});
