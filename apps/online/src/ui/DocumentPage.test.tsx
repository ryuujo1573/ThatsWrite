import { EditorView } from "@codemirror/view";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { initialAccess, publicAccess } from "../shared/access.js";
import { fromBase64, toBase64 } from "../shared/encoding.js";
import { docLink, docPath, type DocData, type User } from "../shared/model.js";
import type { ClientMessage, ServerMessage } from "../shared/protocol.js";
import { DocumentPage } from "./DocumentPage.js";

// Keep Room, the Yjs binding, the editor and the React Aria menus real.
// Only the transport and browser APIs missing in jsdom are simulated.
class Socket {
  static OPEN = 1;
  readyState = 1;
  sent: ClientMessage[] = [];
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  constructor() {
    sockets.push(this);
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  close(code = 1000) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  async emit(message: ServerMessage) {
    await act(async () => this.onmessage?.({ data: JSON.stringify(message) }));
  }
}
const owner: User = { id: "a".repeat(64), name: "甲", plan: "free" };
const editor: User = { id: "b".repeat(64), name: "乙", plan: "free" };
const ref = { owner: owner.id, id: "11111111-1111-4111-8111-111111111111" };
const path = docPath(ref);
const fetchMock = vi.fn<typeof fetch>();
const sockets: Socket[] = [];
const socket = () => sockets.at(-1)!;
let server: Y.Doc;
let metadata: DocData;
let host: HTMLDivElement;
let root: Root;

function snapshot() {
  return toBase64(Y.encodeStateAsUpdate(server));
}
function access(user: User, copy = true) {
  const acl = initialAccess(owner.id);
  acl.members.push({ userId: editor.id, name: editor.name, role: "editor" });
  if (!copy) acl.settings.copy = "owner";
  return publicAccess(acl, user.id, 1);
}
function pendingResponse(onRequest?: () => void) {
  let resolve!: (value: Response) => void;
  const pending = new Promise<Response>((done) => {
    resolve = done;
  });
  fetchMock.mockImplementationOnce(() => {
    onRequest?.();
    return pending;
  });
  return async (response: Response) => act(async () => resolve(response));
}
function hello() {
  return socket().emit({
    type: "hello",
    epoch: 1,
    version: 1,
    snapshot: snapshot(),
    edit: true,
    self: 9,
    peers: [{ peer: 9, name: "测试", color: "#457788", cursor: null }],
  });
}
async function mount(user = owner, onClose = vi.fn(), strict = false) {
  metadata = {
    ...ref,
    title: "测试文档",
    version: 1,
    epoch: 1,
    role: user === owner ? "owner" : "editor",
    kind: "markdown",
    requests: 0,
    bytes: 3,
    starred: false,
    trashed: false,
    updated: 1,
    snapshot: "",
    access: access(user),
    assets: [],
    notes: [],
    revisions: [{ id: "old", by: "甲", created: 1, label: "初稿", bytes: 3 }],
  };
  const page = (
    <DocumentPage initial={{ ...metadata, snapshot: snapshot() }} user={user} onClose={onClose} />
  );
  await act(async () => root.render(strict ? <StrictMode>{page}</StrictMode> : page));
  await hello();
  expect(host.querySelector(".od-state")?.textContent).toBe("已同步");
  return EditorView.findFromDOM(host.querySelector(".cm-content")!)!;
}
function button(label: string) {
  const control = [...document.querySelectorAll("button")].find(
    (el) => el.getAttribute("aria-label") === label || el.textContent === label,
  );
  if (!control) throw new Error("Missing button " + label);
  return control;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function enter(el: HTMLElement) {
  await act(async () => {
    el.focus();
    for (const type of ["keydown", "keyup"])
      el.dispatchEvent(
        new KeyboardEvent(type, { key: "Enter", code: "Enter", bubbles: true, cancelable: true }),
      );
  });
}
async function command(menu: string, label: string) {
  await enter(host.querySelector<HTMLButtonElement>('[data-menu-key="' + menu + '"]')!);
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
    el.textContent.startsWith(label),
  );
  if (!item) throw new Error("Missing command " + label);
  expect(item.getAttribute("aria-disabled")).not.toBe("true");
  await enter(item);
}
function input(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function copyAllowed(view: EditorView) {
  const event = new Event("copy", { bubbles: true, cancelable: true });
  act(() => {
    view.contentDOM.dispatchEvent(event);
  });
  return !event.defaultPrevented;
}
function canUnload() {
  return window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
}
function cancelNavigation() {
  const oldURL = location.href;
  history.replaceState(null, "", "#/");
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL, newURL: location.href }));
  });
  expect(confirm).toHaveBeenCalledOnce();
  expect(location.hash).toBe(docLink(ref));
  confirm.mockRestore();
}
function observeReload() {
  const reload = vi.fn();
  vi.stubGlobal("location", { hash: docLink(ref), reload });
  return reload;
}
async function draftTitle() {
  await click("测试文档");
  const field = host.querySelector<HTMLInputElement>("input.od-doc-title")!;
  input(field, "我的新标题");
  return field;
}
async function openRestore() {
  await click("版本历史");
  await act(async () => host.querySelector<HTMLButtonElement>(".od-review-revision")!.click());
  await click("恢复此版本");
}
const composer = () => host.querySelector<HTMLTextAreaElement>('[aria-label="评论内容"]')!;
const versionName = () => host.querySelector<HTMLInputElement>('[placeholder="输入版本名称"]')!;
function posts() {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === "POST")
    .map(([, init]) => JSON.parse(String(init?.body)));
}
const conflict = () => Response.json({ code: "conflict", message: "文档已更新" }, { status: 409 });

beforeAll(() => {
  const missing = [
    [Range.prototype, "getClientRects", () => document.body.getClientRects()],
    [Range.prototype, "getBoundingClientRect", () => document.body.getBoundingClientRect()],
    [HTMLElement.prototype, "scrollTo", () => {}],
    [HTMLElement.prototype, "scrollIntoView", () => {}],
  ] as const;
  const installed = missing.filter(([prototype, key]) => !(key in prototype));
  for (const [prototype, key, value] of installed) {
    Object.defineProperty(prototype, key, { configurable: true, value });
  }
  return () => {
    for (const [prototype, key] of installed) Reflect.deleteProperty(prototype, key);
  };
});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockImplementation(async (url) => {
    if (url === path + "/metadata") return Response.json(metadata);
    if (url === path + "/revisions/old") return Response.json({ markdown: "old" });
    throw new Error("Unexpected request " + url);
  });
  history.replaceState(null, "", docLink(ref));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  server = new Y.Doc();
  server.getText("markdown").insert(0, "abc");
});
afterEach(() => {
  act(() => root.unmount());
  sockets.length = 0;
  server.destroy();
  host.remove();
  history.replaceState(null, "", "/");
  fetchMock.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DocumentPage collaboration", () => {
  it("does not let a previous command steal focus from a reopened Edit menu", async () => {
    const view = await mount();
    act(() => view.dispatch({ changes: { from: 3, insert: "L" } }));
    const pending: FrameRequestCallback[] = [];
    const frame = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb) => pending.push(cb));
    try {
      await command("编辑", "撤销");
      expect(view.state.doc.toString()).toBe("abc");
      const previous = pending.splice(0);
      await enter(host.querySelector<HTMLButtonElement>('[data-menu-key="编辑"]')!);
      const redo = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
        el.textContent.startsWith("重做"),
      )!;
      await act(async () => redo.focus());
      await act(async () => {
        for (const cb of previous) cb(performance.now());
      });
      expect(document.activeElement).toBe(redo);
      expect(redo.isConnected).toBe(true);
      await enter(redo);
      expect(view.state.doc.toString()).toBe("abcL");
    } finally {
      frame.mockRestore();
    }
  });

  it("guards both focused and saving titles, and stops refreshing after leaving", async () => {
    await mount();
    const field = await draftTitle();
    expect(canUnload()).toBe(false);
    cancelNavigation();
    expect(posts()).toHaveLength(0);
    const finish = pendingResponse();
    await act(async () => field.blur());
    expect(field.disabled).toBe(true);
    cancelNavigation();
    expect(canUnload()).toBe(false);
    await act(async () => root.render(null));
    expect(canUnload()).toBe(true);
    fetchMock.mockClear();
    await finish(conflict());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps a conflicting draft until the user confirms the newly visible remote title", async () => {
    await mount();
    const field = await draftTitle();
    metadata = { ...metadata, title: "协作者已改名", version: 2 };
    fetchMock.mockResolvedValueOnce(conflict());
    await act(async () => field.blur());
    expect(field.value).toBe("我的新标题");
    expect(host.textContent).toContain(metadata.title);
    expect(canUnload()).toBe(false);
    input(field, "我的第二稿");
    await act(async () => field.blur());
    expect(posts()).toEqual([{ title: "我的新标题", previous: "测试文档" }]);
    fetchMock.mockResolvedValueOnce(
      Response.json({ ...metadata, title: "我的第二稿", version: 3 }),
    );
    await click("使用我的标题");
    expect(posts()[1]).toEqual({ title: "我的第二稿", previous: "协作者已改名" });
    expect(host.querySelector(".od-doc-title")?.textContent).toBe("我的第二稿");
    expect(canUnload()).toBe(true);
  });

  it("does not roll back a later title when rename succeeds out of order", async () => {
    await mount();
    const field = await draftTitle();
    const finish = pendingResponse();
    await act(async () => field.blur());
    metadata = { ...metadata, title: "协作者最后改名", version: 3 };
    await socket().emit({ type: "changed", version: 3 });
    await finish(Response.json({ ...metadata, title: "我的新标题", version: 2 }));
    expect(host.querySelector(".od-doc-title")?.textContent).toBe(metadata.title);
    expect(document.title).toContain(metadata.title);
    expect(canUnload()).toBe(true);
  });

  it.each(["downgrade", "epoch", "revoked"])(
    "offers only the local title and comments after %s",
    async (reason) => {
      const view = await mount(editor);
      const reload = observeReload();
      metadata = {
        ...metadata,
        notes: [
          {
            id: "m1",
            parent: null,
            author: owner,
            created: 1,
            message: "他人的评论",
            quote: "他人的引用",
            resolved: false,
          },
        ],
      };
      act(() => view.dispatch({ selection: { anchor: 0, head: 3 } }));
      await click("评论");
      input(composer(), "我的评论");
      await click("回复");
      input(host.querySelector<HTMLTextAreaElement>('[aria-label="回复内容"]')!, "我的回复");
      await draftTitle();
      if (reason === "epoch") act(() => socket().close(4009));
      else {
        const acl = initialAccess(owner.id);
        acl.members.push({ userId: editor.id, name: editor.name, role: "viewer" });
        metadata = { ...metadata, access: publicAccess(acl, editor.id, 1) };
        if (reason === "revoked")
          fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
        await socket().emit({ type: "changed", version: 1 });
      }
      expect(reload).not.toHaveBeenCalled();
      expect(canUnload()).toBe(false);
      expect(host.querySelector(".cm-content")).toBeNull();
      expect(host.textContent).not.toMatch(/他人的|测试文档|abc/);
      expect(document.title).not.toContain("测试文档");
      expect(
        [...host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea")].map(
          (input) => [input.value, input.readOnly],
        ),
      ).toEqual([
        ["我的新标题", true],
        ["我的评论", true],
        ["我的回复", true],
      ]);
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      await click("丢弃未保存的标题");
      expect(host.querySelector("input")?.value).toBe("我的新标题");
      confirm.mockReturnValue(true);
      await click("丢弃未保存的标题");
      await click("丢弃未发送的评论");
      expect(canUnload()).toBe(false);
      await click("丢弃未发送的回复");
      expect(canUnload()).toBe(true);
    },
  );

  it("keeps a failed in-flight rename recoverable after the room closes", async () => {
    await mount(editor);
    const field = await draftTitle();
    const finish = pendingResponse();
    await act(async () => field.blur());
    act(() => socket().close(4003));
    expect(button("丢弃未保存的标题").disabled).toBe(true);
    await finish(new Response(null, { status: 403 }));
    expect(host.querySelector("input")?.value).toBe("我的新标题");
    expect(button("丢弃未保存的标题").disabled).toBe(false);
    expect(canUnload()).toBe(false);
  });

  it("uses the same excerpt when publishing after changing the selection in another panel", async () => {
    const view = await mount();
    act(() => view.dispatch({ selection: { anchor: 0, head: 1 } }));
    await click("评论");
    input(composer(), "关于 a");
    await click("版本历史");
    act(() => view.dispatch({ selection: { anchor: 2, head: 3 } }));
    await click("评论");
    fetchMock.mockResolvedValueOnce(Response.json({}));
    await click("发布评论");
    expect(posts()).toEqual([{ type: "post", parent: null, message: "关于 a", quote: "a" }]);
    expect(canUnload()).toBe(true);
  });

  it.each(["comment", "title"])("blocks restore with an unsaved %s", async (kind) => {
    await mount();
    if (kind === "comment") {
      await click("评论");
      input(composer(), "待发送");
    } else {
      const field = await draftTitle();
      fetchMock.mockResolvedValueOnce(conflict());
      await act(async () => field.blur());
      expect(posts()).toEqual([{ title: "我的新标题", previous: "测试文档" }]);
    }
    await openRestore();
    const before = posts();
    await click("确认恢复");
    expect(host.textContent).toContain("请先保存");
    expect(posts()).toEqual(before);
    expect(canUnload()).toBe(false);
    if (kind === "comment") {
      await click("评论");
      expect(composer().value).toBe("待发送");
    } else
      expect(host.querySelector<HTMLInputElement>("input.od-doc-title")?.value).toBe("我的新标题");
  });

  it("locks editing while restoring and unlocks the same view after a conflict", async () => {
    const view = await mount();
    act(() => view.dispatch({ changes: { from: 3, insert: "L" } }));
    await command("文件", "立即同步");
    const frame = socket().sent.find((m) => m.type === "update")!;
    Y.applyUpdate(server, fromBase64(frame.update));
    await socket().emit({ type: "ack", seq: frame.seq, version: 2 });
    metadata = { ...metadata, version: 2 };
    await openRestore();
    const finish = pendingResponse();
    await click("确认恢复");
    expect(posts()).toEqual([{ type: "restore", id: "old", version: 2 }]);
    expect(view.state.readOnly).toBe(true);
    expect(host.querySelector("button.od-doc-title")).toBeNull();
    expect(host.querySelector(".od-workspace")?.hasAttribute("inert")).toBe(true);
    await finish(conflict());
    expect(host.textContent).toContain("操作未完成");
    expect(view.state.readOnly).toBe(false);
    expect(EditorView.findFromDOM(host.querySelector(".cm-content")!)).toBe(view);
    const field = await draftTitle();
    expect(canUnload()).toBe(false);
    act(() => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.activeElement).toBe(button("测试文档"));
    expect(canUnload()).toBe(true);
    await command("编辑", "撤销");
    expect(view.state.doc.toString()).toBe("abc");
    await command("编辑", "重做");
    expect(view.state.doc.toString()).toBe("abcL");
    expect(canUnload()).toBe(false);
  });

  it.each([false, true])(
    "rechecks dirty state after the old room closes before restore completes, late edit=%s",
    async (late) => {
      const view = await mount();
      const reload = observeReload();
      await openRestore();
      // A final input can land between the request and React committing the lock.
      const finish = pendingResponse(() => {
        if (late) view.dispatch({ changes: { from: 3, insert: "L" } });
      });
      await click("确认恢复");
      expect(view.state.doc.toString()).toBe(late ? "abcL" : "abc");
      act(() => socket().close(4009));
      await finish(Response.json({}));
      expect(reload).toHaveBeenCalledTimes(late ? 0 : 1);
      expect(canUnload()).toBe(!late);
      if (late) expect(host.textContent).toContain("正文仍有未同步的修改");
    },
  );

  it("does not redirect a later page after a duplicate request succeeds", async () => {
    await mount();
    const finish = pendingResponse();
    await command("文件", "创建正文副本");
    expect(fetchMock).toHaveBeenLastCalledWith("/api/documents", expect.anything());
    history.replaceState(null, "", "#/");
    await act(async () => root.render(null));
    await finish(Response.json({ ...ref, id: "copy" }));
    expect(location.hash).toBe("#/");
  });

  it("keeps offline edits guarded and verifies export permission before backing up a stopped owner session", async () => {
    const view = await mount();
    const download = vi.fn((_file: Blob) => "blob:local");
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = download;
      },
    );
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    act(() => socket().close(1006));
    act(() => view.dispatch({ changes: { from: 3, insert: "L" } }));
    await click("重新连接");
    act(() => socket().close(4009));
    cancelNavigation();
    expect(host.querySelector(".cm-content")).toBeNull();
    expect(canUnload()).toBe(false);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await click("验证权限并备份草稿");
    expect(fetchMock).toHaveBeenLastCalledWith(path + "/export", expect.anything());
    expect(download).not.toHaveBeenCalled();
    expect(host.textContent).toContain("无法确认导出权限");
    fetchMock.mockResolvedValueOnce(new Response("abc"));
    await click("验证权限并备份草稿");
    expect(await download.mock.calls[0]![0].text()).toBe("abcL");
    expect(canUnload()).toBe(false);
  });

  it("does not reload on an edit downgrade with just a local title", async () => {
    await mount(editor);
    const reload = observeReload();
    await draftTitle();
    const acl = initialAccess(owner.id);
    acl.members.push({ userId: editor.id, name: editor.name, role: "viewer" });
    metadata = { ...metadata, access: publicAccess(acl, editor.id, 1) };
    await socket().emit({ type: "changed", version: 1 });
    expect(reload).not.toHaveBeenCalled();
    expect(host.querySelector("input")?.value).toBe("我的新标题");
    expect(canUnload()).toBe(false);
  });

  it("prevents restoring until the pending rename settles", async () => {
    await mount();
    const field = await draftTitle();
    const finish = pendingResponse();
    await act(async () => field.blur());
    await openRestore();
    await click("确认恢复");
    expect(host.textContent).toContain("请先保存");
    expect(posts()).toEqual([{ title: "我的新标题", previous: "测试文档" }]);
    expect(canUnload()).toBe(false);
    await finish(Response.json({ ...metadata, title: "我的新标题", version: 2 }));
    expect(canUnload()).toBe(true);
    expect(host.querySelector(".od-doc-title")?.textContent).toBe("我的新标题");
    expect(host.querySelector('[aria-label="恢复此版本"]')).toBeNull();
  });

  it("recovers a rejected comment without its quote if the server reports permission loss", async () => {
    const view = await mount(editor);
    act(() => view.dispatch({ selection: { anchor: 0, head: 3 } }));
    await click("评论");
    input(composer(), "等待发送");
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    await click("发布评论");
    expect(host.querySelector("textarea")?.value).toBe("等待发送");
    expect(host.querySelector("textarea")?.readOnly).toBe(true);
    expect(host.textContent).not.toContain("abc");
    expect(host.querySelector("blockquote")).toBeNull();
    expect(canUnload()).toBe(false);
  });

  it("scopes drafts to the mounted account even if the document route stays the same", async () => {
    await mount();
    await click("评论");
    input(composer(), "甲的草稿");
    const field = await draftTitle();
    const finish = pendingResponse();
    await act(async () => field.blur());
    const previous = socket();
    await mount(editor);
    expect(previous.readyState).toBe(3);
    await finish(Response.json({ ...metadata, title: "甲的标题", version: 2 }));
    expect(host.querySelector(".od-doc-title")?.textContent).toBe("测试文档");
    await click("评论");
    expect(composer().value).toBe("");
    expect(canUnload()).toBe(true);
  });

  it("closes a StrictMode room and does not resume pending navigation or reconnect after unmount", async () => {
    const release = vi.spyOn(Awareness.prototype, "destroy");
    const onClose = vi.fn();
    const view = await mount(owner, onClose, true);
    expect(view.state.doc.toString()).toBe("abc");
    expect(sockets.filter((s) => s.readyState === Socket.OPEN)).toHaveLength(1);
    act(() => view.dispatch({ changes: { from: 3, insert: "L" } }));
    await click("返回文档库");
    expect(socket().sent.some((m) => m.type === "update")).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    const count = sockets.length;
    const destroy = vi.spyOn(view, "destroy");
    await act(async () => root.render(null));
    expect(destroy).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledTimes(2);
    expect(socket().readyState).toBe(3);
    expect(onClose).not.toHaveBeenCalled();
    fetchMock.mockClear();
    await socket().emit({ type: "changed", version: 2 });
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(sockets.length).toBe(count);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(canUnload()).toBe(true);
  });

  it("requires a second confirmation before wrapping a selection changed by another author", async () => {
    const view = await mount();
    act(() => view.dispatch({ selection: { anchor: 0, head: 3 } }));
    await command("插入", "链接");
    const dialog = document.querySelector('[role="dialog"][aria-label="插入链接"]')!;
    const [url, label] = dialog.querySelectorAll<HTMLInputElement>("input");
    const insert = dialog.querySelector<HTMLButtonElement>("form button")!;
    expect(label!.value).toBe("abc");
    input(url!, "#target");
    server.getText("markdown").insert(1, "XYZ");
    await socket().emit({ type: "update", version: 2, update: snapshot() });
    await act(async () => insert.click());
    expect(view.state.doc.toString()).toBe("aXYZbc");
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("选中的正文已变动");
    expect(label!.value).toBe("aXYZbc");
    expect(url!.value).toBe("#target");
    await act(async () => insert.click());
    expect(view.state.doc.toString()).toBe("[aXYZbc](#target)");
  });

  it("blocks copying on each reconnect until that connection's permissions arrive", async () => {
    const view = await mount(editor);
    expect(copyAllowed(view)).toBe(true);
    for (const allowed of [false, true]) {
      act(() => socket().close(1006));
      expect(copyAllowed(view)).toBe(false);
      await click("重新连接");
      const finish = pendingResponse();
      await hello();
      expect(fetchMock).toHaveBeenLastCalledWith(path + "/metadata", expect.anything());
      expect(host.querySelector(".od-state")?.textContent).toBe("已同步");
      expect(copyAllowed(view)).toBe(false);
      await finish(Response.json({ ...metadata, access: access(editor, allowed) }));
      expect(copyAllowed(view)).toBe(allowed);
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("ignores a late permission grant from the connection before reconnect", async () => {
    const view = await mount(editor);
    const old = pendingResponse();
    await socket().emit({ type: "changed", version: 1 });
    expect(copyAllowed(view)).toBe(false);
    act(() => socket().close(1006));
    await click("重新连接");
    const current = pendingResponse();
    await hello();
    await current(
      Response.json({ ...metadata, access: access(editor, false), title: "已限制复制" }),
    );
    await old(Response.json(metadata));
    expect(host.querySelector(".od-doc-title")?.textContent).toBe("已限制复制");
    expect(copyAllowed(view)).toBe(false);
  });

  it("does not enable restore from HTTP metadata ahead of the displayed Markdown", async () => {
    const view = await mount();
    server.getText("markdown").insert(3, " DEF");
    metadata = { ...metadata, version: 2 };
    await click("版本历史");
    await act(async () => host.querySelector<HTMLButtonElement>(".od-review-revision")!.click());
    expect(host.querySelector('[aria-label="版本正文"]')?.textContent).toBe("old");
    expect(view.state.doc.toString()).toBe("abc");
    expect(host.querySelector('[aria-label="恢复此版本"]')).toBeNull();
    await socket().emit({ type: "update", version: 2, update: snapshot() });
    expect(view.state.doc.toString()).toBe("abc DEF");
    await click("恢复此版本");
    expect(button("确认恢复").disabled).toBe(false);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it("exports the click-time Markdown when an ACK and a later edit beat the older HTTP response", async () => {
    const view = await mount();
    const download = vi.fn((_file: Blob) => "blob:local");
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = download;
      },
    );
    const anchor = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    act(() => view.dispatch({ changes: { from: 3, insert: "_pending" } }));
    const finish = pendingResponse();
    await command("文件", "导出 Markdown");
    expect(fetchMock).toHaveBeenLastCalledWith(path + "/export", expect.anything());
    expect(download).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", ctrlKey: true, cancelable: true }),
      );
    });
    const frame = socket().sent.find((m) => m.type === "update")!;
    Y.applyUpdate(server, fromBase64(frame.update));
    await socket().emit({ type: "ack", seq: frame.seq, version: 2 });
    expect(host.querySelector(".od-state")?.textContent).toBe("已同步");
    server.getText("markdown").insert(0, "later ");
    await socket().emit({ type: "update", version: 3, update: snapshot() });
    expect(view.state.doc.toString()).toBe("later abc_pending");
    await finish(new Response("abc"));
    expect(anchor).toHaveBeenCalledOnce();
    expect(await download.mock.calls[0]![0].text()).toBe("abc_pending");
  });

  it("keeps a version name and its original version across panels until the confirmed save succeeds", async () => {
    await mount();
    await click("版本历史");
    input(versionName(), "上线前");
    await click("评论");
    expect(canUnload()).toBe(false);
    cancelNavigation();
    server.getText("markdown").insert(3, "L");
    metadata = { ...metadata, version: 2 };
    await socket().emit({ type: "update", version: 2, update: snapshot() });
    await click("版本历史");
    expect(versionName().value).toBe("上线前");
    input(versionName(), "上线前备份");
    await click("保存版本");
    expect(posts()).toEqual([]);
    await click("取消");
    expect(versionName().value).toBe("上线前备份");
    await click("保存版本");
    const finish = pendingResponse();
    await click("确认保存");
    expect(posts()).toEqual([{ type: "save", label: "上线前备份", version: 2 }]);
    await click("评论");
    expect(canUnload()).toBe(false);
    await finish(Response.json({}));
    expect(canUnload()).toBe(true);
    await click("版本历史");
    expect(versionName().value).toBe("");
  });

  it("blocks a restore until the version name is saved or explicitly discarded", async () => {
    await mount();
    await openRestore();
    input(versionName(), "本地名称");
    await click("确认恢复");
    expect(posts()).toEqual([]);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("版本名");
    expect(versionName().value).toBe("本地名称");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await click("丢弃版本名");
    expect(canUnload()).toBe(true);
    expect(versionName().value).toBe("");
  });

  it.each(["history", "edit", "read"])(
    "offers the local version name without revision details after losing %s access",
    async (loss) => {
      await mount(editor);
      const reload = observeReload();
      await click("版本历史");
      input(versionName(), "本地名称");
      await click("评论");
      const acl = initialAccess(owner.id);
      acl.members.push({
        userId: editor.id,
        name: editor.name,
        role: loss === "edit" ? "viewer" : "editor",
      });
      acl.settings.history = "owner";
      metadata = { ...metadata, access: publicAccess(acl, editor.id, 1) };
      if (loss === "read") fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
      await socket().emit({ type: "changed", version: 1 });
      expect(reload).not.toHaveBeenCalled();
      expect(canUnload()).toBe(false);
      const local = host.querySelector<HTMLInputElement>('[aria-label="未保存的版本名"]')!;
      expect(local.value).toBe("本地名称");
      expect(local.readOnly).toBe(true);
      expect(host.textContent).not.toContain("初稿");
      if (loss === "history") expect(button("版本历史").disabled).toBe(true);
      else expect(host.textContent).not.toMatch(/测试文档|abc/);
      vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
      await click("丢弃版本名");
      expect(canUnload()).toBe(false);
      await click("丢弃版本名");
      expect(local.isConnected).toBe(false);
      expect(canUnload()).toBe(true);
      expect(posts()).toHaveLength(0);
    },
  );

  it("isolates version names across accounts, documents and restored epochs", async () => {
    await mount();
    await click("版本历史");
    input(versionName(), "甲的版本名");
    await mount(editor);
    await click("版本历史");
    expect(versionName().value).toBe("");
    for (const patch of [{ id: "22222222-2222-4222-8222-222222222222" }, { epoch: 2 }]) {
      input(versionName(), "上一页的草稿");
      metadata = { ...metadata, ...patch };
      history.replaceState(null, "", docLink(metadata));
      await act(async () =>
        root.render(
          <DocumentPage
            initial={{ ...metadata, snapshot: snapshot() }}
            user={editor}
            onClose={vi.fn()}
          />,
        ),
      );
      fetchMock.mockResolvedValueOnce(Response.json(metadata));
      await click("版本历史");
      expect(versionName().value).toBe("");
      expect(canUnload()).toBe(true);
    }
  });

  it("retains unsent comments and the leave guard while the history sidebar replaces comments", async () => {
    await mount();
    const draft = () => host.querySelector<HTMLTextAreaElement>('[aria-label="评论内容"]')!;
    expect(canUnload()).toBe(true);
    await click("评论");
    input(draft(), "尚未发送的评论");
    await click("版本历史");
    expect(draft()).toBeNull();
    expect(canUnload()).toBe(false);
    await click("评论");
    expect(draft().value).toBe("尚未发送的评论");
    input(draft(), "");
    expect(canUnload()).toBe(true);
  });
});
