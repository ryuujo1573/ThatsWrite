import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../client/api.js";
import * as client from "../client/api.js";
import type { Entry, Library, Session } from "../shared/model.js";
import { DriveError, type DriveDocument, type MigrationOptions } from "./types.js";
import { DriveFileTooLargeError } from "./google.js";
import { DrivePage } from "./DrivePage.js";

const mocks = vi.hoisted(() => ({
  drive: {
    prepare: vi.fn(),
    authorize: vi.fn(),
    dispose: vi.fn(),
    disconnect: vi.fn(),
    open: vi.fn(),
    save: vi.fn(),
    saveAs: vi.fn(),
    destination: vi.fn(),
  },
  migrate: vi.fn(),
}));
vi.mock(import("./google.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  createGoogleDrive: () => mocks.drive,
}));
vi.mock("./migrate.js", () => ({ migrateToDrive: mocks.migrate }));

const session: Session = {
  user: { id: "me", name: "小明", plan: "free" },
  drive: { clientId: "client", appId: "1", apiKey: "key" },
  expiresAt: Date.now() + 100000,
  login: "oidc",
};
const opened: DriveDocument = {
  id: "one",
  name: "notes.md",
  version: "3",
  markdown: "标题\n\n![外部图片](https://invalid.example/img.png)",
};
const item: Entry = {
  owner: "me",
  id: "item",
  title: "我的文档",
  kind: "markdown",
  role: "owner",
  trashed: false,
  bytes: 5,
  version: 1,
  updated: 1,
  requests: 0,
  starred: false,
};
const library: Library = { used: 3, quota: 10, documents: [item] };
let root: Root;
let container: HTMLDivElement;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function button(label: string) {
  const target = [...container.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === label,
  );
  if (!target) throw new Error("Missing control " + label);
  return target;
}
async function click(label: string) {
  await act(async () => {
    button(label).click();
  });
}
function editor() {
  return EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-content")!)!;
}
function edit(text: string) {
  const view = editor();
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }));
}
function rename(name: string) {
  const input = container.querySelector<HTMLInputElement>('input[aria-label="另存文件名"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function mount(props = session) {
  await act(async () => {
    root.render(<DrivePage session={props} />);
  });
}
async function connect() {
  await mount();
  await click("同意加载 Google 服务");
  await click("授权访问指定文件");
}
function protectedDraft() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("unexpected network")));
  window.localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mocks.drive.open.mockResolvedValue(opened);
  // Shared sources may be truncated or unavailable independently of the owned index.
  vi.spyOn(api, "library").mockResolvedValue({ ...library, incomplete: true });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  expect(fetch).not.toHaveBeenCalled();
  expect(api.library).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DrivePage", () => {
  it("provides configuration guidance without requesting Google scripts or showing a mock editor", async () => {
    await mount({ ...session, drive: null });
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/");
    expect(container.textContent).toContain("尚未配置");
    expect(container.querySelector('a[href="/#/backup"]')?.textContent).toBe("备份文档库");
    expect(container.querySelector(".cm-editor")).toBeNull();
    expect(container.textContent).toContain("从设备打开 Markdown");
    expect(container.textContent).not.toContain("同意加载 Google 服务");
    expect(mocks.drive.prepare).not.toHaveBeenCalled();
  });

  it("requires independent load and grant actions and does not continue after denial", async () => {
    await mount();
    expect(mocks.drive.prepare).not.toHaveBeenCalled();
    await click("同意加载 Google 服务");
    expect(mocks.drive.authorize).not.toHaveBeenCalled();
    mocks.drive.authorize.mockRejectedValueOnce(new DriveError("denied"));
    await click("授权访问指定文件");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("未获得授权");
    expect(container.querySelector(".cm-content")).toBeNull();
    await click("授权访问指定文件");
    expect(editor()).toBeTruthy();
    await click("解绑");
    expect(mocks.drive.disconnect).toHaveBeenCalledOnce();
    expect(container.querySelector(".cm-content")).toBeNull();
  });

  it("keeps the original Markdown across all three modes without rendering external images", async () => {
    await connect();
    await click("打开文件");
    for (const mode of ["live", "source", "pure"]) {
      await act(async () => {
        container.querySelector<HTMLButtonElement>('button[data-mode="' + mode + '"]')!.click();
      });
      expect(container.querySelector(".tw-editor")?.getAttribute("data-mode")).toBe(mode);
      expect(editor().state.doc.toString()).toBe(opened.markdown);
      expect(container.querySelector("img")).toBeNull();
    }
  });

  it("lists all supported formats and accepts mixed-case names for save as", async () => {
    await mount();
    expect(container.textContent).toContain(".md、.markdown、.mdown、.mkd");
    expect(container.textContent).toContain("8 MB");
    await click("同意加载 Google 服务");
    await click("授权访问指定文件");
    edit("内容");
    rename("草稿.MkD.txt");
    expect(button("另存为").disabled).toBe(true);
    for (const name of ["草稿.MdOwN", "草稿.MkD"]) {
      rename(name);
      expect(button("另存为").disabled).toBe(false);
      mocks.drive.saveAs.mockResolvedValueOnce({ ...opened, name, markdown: "内容" });
      await click("另存为");
      expect(mocks.drive.saveAs).toHaveBeenLastCalledWith(name, "内容");
    }
  });

  it("preserves the draft, file identity and navigation guard after a rejected download", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await connect();
    await click("打开文件");
    const view = editor();
    edit("本地草稿");
    mocks.drive.open
      .mockRejectedValueOnce(new DriveFileTooLargeError())
      .mockRejectedValueOnce(new DriveError("verification"));
    for (const message of ["超过 8 MB", "未通过校验"]) {
      await click("打开文件");
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(message);
      expect(editor()).toBe(view);
      expect(editor().state.doc.toString()).toBe("本地草稿");
      expect(container.textContent).toContain("ID one");
      expect(protectedDraft()).toBe(true);
    }
    expect(mocks.drive.save).not.toHaveBeenCalled();
    expect(mocks.drive.saveAs).not.toHaveBeenCalled();
  });

  it("retains a dirty draft across a conflict, tab changes and rejected discard prompts", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    vi.spyOn(api, "ownedLibrary").mockResolvedValue(library);
    await connect();
    await click("打开文件");
    const view = editor();
    edit("保留");
    expect(protectedDraft()).toBe(true);
    mocks.drive.save.mockRejectedValueOnce(new DriveError("conflict"));
    await click("保存副本");
    expect(mocks.drive.save).toHaveBeenCalledWith(opened, "保留");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("冲突");
    await click("迁出文档");
    await click("编辑文件");
    await click("新建");
    await click("解绑");
    await click("打开文件");
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(mocks.drive.open).toHaveBeenCalledOnce();
    expect(mocks.drive.disconnect).not.toHaveBeenCalled();
    expect(editor()).toBe(view);
    expect(editor().state.doc.toString()).toBe("保留");
  });

  it("does not erase newer edits or report them saved when a slow copy completes", async () => {
    const save = deferred<DriveDocument>();
    mocks.drive.saveAs.mockReturnValueOnce(save.promise);
    await connect();
    edit("first");
    await click("另存为");
    expect(button("另存为").disabled).toBe(true);
    edit("second");
    await act(async () => {
      save.resolve({ ...opened, markdown: "first" });
    });
    expect(mocks.drive.saveAs).toHaveBeenCalledWith("未命名.md", "first");
    expect(editor().state.doc.toString()).toBe("second");
    expect(protectedDraft()).toBe(true);
    mocks.drive.save.mockResolvedValueOnce({ ...opened, id: "new", markdown: "second" });
    await click("保存副本");
    expect(container.textContent).toContain("ID new");
    expect(protectedDraft()).toBe(false);
  });

  it("does not reuse a previous selection if refreshing the owned index fails", async () => {
    const owned = vi
      .spyOn(api, "ownedLibrary")
      .mockResolvedValueOnce(library)
      .mockRejectedValueOnce(new Error("unavailable"));
    await connect();
    await click("迁出文档");
    expect(owned).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(button("复制到 Google Drive").disabled).toBe(false);
    await click("刷新列表");
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.textContent).not.toContain("复制到 Google Drive");
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(mocks.migrate).not.toHaveBeenCalled();
  });

  it("shows no migration action for empty or incomplete owned indexes", async () => {
    vi.spyOn(api, "ownedLibrary")
      .mockResolvedValueOnce({ ...library, incomplete: true })
      .mockResolvedValueOnce({ ...library, nextCursor: "more" })
      .mockResolvedValueOnce({ ...library, documents: [] });
    await connect();
    await click("迁出文档");
    expect(container.textContent).toContain("未完整加载");
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    await click("刷新列表");
    expect(container.textContent).toContain("未完整加载");
    expect(container.textContent).not.toContain("复制到 Google Drive");
    await click("刷新列表");
    expect(container.textContent).toContain("暂无可迁出");
    expect(mocks.migrate).not.toHaveBeenCalled();
  });

  it("exports only selected owned live entries and never reveals the sealed title", async () => {
    const vault = { ...item, id: "sealed", kind: "vault" as const, title: "do not display" };
    vi.spyOn(api, "ownedLibrary").mockResolvedValue({
      ...library,
      documents: [
        item,
        vault,
        { ...item, id: "trash", trashed: true },
        { ...item, id: "shared", owner: "other" },
        { ...item, id: "viewer", role: "viewer" },
      ],
    });
    const read = vi
      .spyOn(client, "get")
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({ ...vault, assets: [] });
    const envelope = '{"payload":"unchanged"}';
    vi.spyOn(api, "vault").mockResolvedValue({ ...vault, envelope });
    mocks.migrate.mockResolvedValue({
      folderId: "result",
      files: [{ path: "vault.bin", id: "fileid" }],
    });
    await connect();
    await click("迁出文档");
    const rows = container.querySelectorAll<HTMLInputElement>(".od-drive-list input");
    expect(rows).toHaveLength(2);
    expect(container.textContent).not.toContain("do not display");
    act(() => rows[0]!.click());
    await click("复制到 Google Drive");
    expect(read.mock.calls.map((call) => call[0])).toEqual([
      "/api/session",
      "/api/libraries/me/documents/sealed/summary",
    ]);
    const options: MigrationOptions = mocks.migrate.mock.calls[0]![1];
    expect(options.files.map((file) => file.path)).toEqual(["sealed.twvault"]);
    const bytes = await options.files[0]!.read(options.signal);
    expect(JSON.parse(await bytes.text())).toEqual({
      accountId: "me",
      documentId: "sealed",
      envelope,
    });
    expect(container.querySelector('a[target="_blank"]')?.getAttribute("href")).toBe(
      "https://drive.google.com/drive/folders/result",
    );
  });

  it("builds the real export manifest with relative asset links before Drive transfer", async () => {
    vi.spyOn(api, "ownedLibrary").mockResolvedValue(library);
    vi.spyOn(client, "get")
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({
        ...item,
        assets: [{ id: "image", name: "photo.png", mediaType: "image/png", bytes: 3 }],
      });
    vi.spyOn(client, "request").mockResolvedValueOnce(
      new Response("![x](/api/libraries/me/documents/item/assets/image/inline)"),
    );
    mocks.migrate.mockResolvedValue({
      folderId: "result",
      files: [
        { path: "text.md", id: "doc" },
        { path: "photo.png", id: "photo" },
      ],
    });
    await connect();
    await click("迁出文档");
    await click("复制到 Google Drive");
    const options: MigrationOptions = mocks.migrate.mock.calls[0]![1];
    expect(options.files.map((file) => file.path)).toEqual([
      "我的文档-item/我的文档.md",
      "我的文档-item/assets/image-photo.png",
    ]);
    const bytes = await options.files[0]!.read(options.signal);
    expect(await bytes.text()).toBe("![x](assets/image-photo.png)");
  });

  it("fails closed if the signed-in library account changes after listing", async () => {
    vi.spyOn(api, "ownedLibrary").mockResolvedValue(library);
    vi.spyOn(client, "get").mockResolvedValueOnce({ ...session, user: { id: "other" } });
    await connect();
    await click("迁出文档");
    await click("复制到 Google Drive");
    expect(mocks.migrate).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("权限");
  });

  it("warns about existing copies instead of reporting success on a migration conflict", async () => {
    vi.spyOn(api, "ownedLibrary").mockResolvedValue(library);
    vi.spyOn(client, "get")
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({ ...item, assets: [] });
    mocks.migrate.mockRejectedValueOnce(new DriveError("conflict"));
    await connect();
    await click("迁出文档");
    await click("复制到 Google Drive");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("已有副本的位置");
    expect(container.textContent).not.toContain("迁出完成");
    expect(container.querySelector('a[target="_blank"]')).toBeNull();
  });

  it("cancels migration and ignores a late success response", async () => {
    vi.spyOn(api, "ownedLibrary").mockResolvedValue(library);
    vi.spyOn(client, "get")
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({ ...item, assets: [] });
    const batch = deferred<{ folderId: string; files: [] }>();
    mocks.migrate.mockImplementation((_drive, options: MigrationOptions) => {
      options.onProgress?.({ completed: 1, total: 2, path: "one.md" });
      return batch.promise;
    });
    await connect();
    await click("迁出文档");
    await click("复制到 Google Drive");
    expect(container.textContent).toContain("1 / 2");
    await click("取消");
    expect(mocks.migrate.mock.calls[0]![1].signal.aborted).toBe(true);
    await act(async () => {
      batch.resolve({ folderId: "late", files: [] });
    });
    expect(container.textContent).toContain("已取消");
    expect(container.textContent).not.toContain("迁出完成");
  });
});
