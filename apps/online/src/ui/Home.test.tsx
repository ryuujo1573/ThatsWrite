import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../client/api.js";
import { docLink, type Entry, type Library, type User } from "../shared/model.js";
import { Home } from "./Home.js";

const first: User = { id: "first", name: "甲", plan: "free" };
const other: User = { id: "other", name: "乙", plan: "free" };
const owned: Entry = {
  id: "same",
  owner: first.id,
  title: "甲的草稿",
  updated: 1,
  kind: "markdown",
  bytes: 3,
  role: "owner",
  version: 1,
  requests: 0,
  starred: false,
  trashed: false,
};
const shared: Entry = { ...owned, owner: other.id, title: "共享一", role: "editor" };
const extra: Entry = { ...shared, owner: "third", title: "共享二" };
const page = (documents: Entry[], nextCursor?: string): Library => ({
  used: 12,
  quota: 120,
  documents,
  nextCursor,
});
const firstPage = page([owned, shared], "next");
const lost = vi.fn();
const restore = vi.fn();
const logout = vi.fn(async () => {});
let host: HTMLDivElement;
let root: Root;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(api, "library").mockResolvedValue(firstPage);
  vi.spyOn(api, "create").mockResolvedValue(owned);
  history.replaceState(null, "", "#/");
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
async function render(user = first) {
  await act(async () =>
    root.render(<Home user={user} onSessionLost={lost} logout={logout} restore={restore} />),
  );
}
function button(label: string) {
  const el = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === label || b.getAttribute("aria-label") === label,
  );
  if (!el) throw new Error("Missing button " + label);
  return el;
}
async function press(label: string) {
  await act(async () => button(label).click());
}
async function selectFile(bytes: Promise<ArrayBuffer>, name = "笔记.md") {
  const field = host.querySelector<HTMLInputElement>("input[type=file]")!;
  const file = new File(["本地正文"], name);
  Object.defineProperty(file, "arrayBuffer", { value: () => bytes });
  Object.defineProperty(field, "files", { value: [file] });
  await act(async () => {
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
  return file;
}
function titles() {
  return [...host.querySelectorAll<HTMLButtonElement>(".od-row-main")].map((row) => row.title);
}
const bytes = () => new TextEncoder().encode("本地正文").buffer;

describe("Home account lifetime", () => {
  it.each([
    ["https://write.zako.tv", "oidc", true],
    ["https://write.zako.tv", "local", false],
    ["https://self-hosted.example", "oidc", false],
    ["https://write.zako.tv:8443", "oidc", false],
  ] as const)(
    "keeps the %s %s account panel on its own identity provider",
    async (origin, login, expected) => {
      vi.stubGlobal("location", new URL(origin + "/#/"));
      await act(async () =>
        root.render(
          <Home
            user={first}
            login={login}
            onSessionLost={lost}
            logout={logout}
            restore={restore}
          />,
        ),
      );
      await act(async () => host.querySelector<HTMLButtonElement>(".od-me")!.click());
      const panel = document.querySelector('[role="dialog"]')!;
      expect(panel.textContent).toContain("我的账号");
      const link = panel.querySelector<HTMLAnchorElement>("a");
      if (expected) {
        expect(link?.href).toBe("https://login.zako.tv/account");
        expect(link?.target).toBe("_blank");
        expect(link?.relList.contains("noreferrer")).toBe(true);
        expect(link?.relList.contains("noopener")).toBe(true);
        expect(link?.textContent).toContain("通行密钥");
        expect(link?.href).not.toContain(first.id);
        expect(panel.textContent).toContain("退出 Zako");
        expect(panel.textContent).toContain("退出文档库");
      } else {
        expect(link).toBeNull();
        expect(panel.textContent).not.toContain("Zako");
        expect(panel.textContent).toContain("退出登录");
      }
      expect(logout).not.toHaveBeenCalled();
    },
  );

  it.each(["md", "MARKDOWN", "MDOWN", "mkd"])(
    "imports .%s into the active library and opens the returned document",
    async (extension) => {
      await render();
      await selectFile(Promise.resolve(bytes()), "笔记." + extension);
      expect(api.create).toHaveBeenCalledWith("笔记", "本地正文");
      expect(location.hash).toBe(docLink(owned));
    },
  );
  it.each(["abc", "abc\0abcdefgh"])("does not upload a short or binary read (%#)", async (text) => {
    await render();
    await selectFile(Promise.resolve(new TextEncoder().encode(text).buffer));
    expect(api.create).not.toHaveBeenCalled();
    expect(location.hash).toBe("#/");
    expect(host.textContent).toMatch(/未完整读取|有效的 UTF-8/);
  });
  it("keeps vault imports local", async () => {
    await render();
    const file = await selectFile(Promise.resolve(bytes()), "备份.twvault");
    expect(restore).toHaveBeenCalledWith(file);
    expect(api.create).not.toHaveBeenCalled();
  });
  it("drops delayed file reads when the same Home switches accounts", async () => {
    const read = deferred<ArrayBuffer>();
    await render();
    await selectFile(read.promise);
    vi.mocked(api.library).mockResolvedValue(page([]));
    await render(other);
    await act(async () => read.resolve(bytes()));
    expect(api.create).not.toHaveBeenCalled();
    expect(location.hash).toBe("#/");
    expect(host.textContent).not.toContain(owned.title);
    expect(button("导入文件").disabled).toBe(false);
  });
  it("stops delayed imports at logout even before the parent unmounts", async () => {
    const read = deferred<ArrayBuffer>();
    await render();
    await selectFile(read.promise);
    await act(async () => host.querySelector<HTMLButtonElement>(".od-me")!.click());
    await press("退出登录");
    expect(logout).toHaveBeenCalledOnce();
    await act(async () => read.resolve(bytes()));
    expect(api.create).not.toHaveBeenCalled();
    expect(host.querySelector(".od-home")).toBeNull();
    expect(lost).not.toHaveBeenCalled();
  });
  it("ignores a created template after unmount", async () => {
    const created = deferred<Entry>();
    vi.mocked(api.create).mockReturnValueOnce(created.promise);
    await render();
    await press("会议纪要");
    expect(api.create).toHaveBeenCalledOnce();
    act(() => root.render(null));
    await act(async () => created.resolve(owned));
    expect(location.hash).toBe("#/");
  });
  it("does not replace a new route before the hashchange handler unmounts Home", async () => {
    const created = deferred<Entry>();
    vi.mocked(api.create).mockReturnValueOnce(created.promise);
    await render();
    await press("新建文档");
    await press(owned.title);
    await act(async () => created.resolve({ ...owned, id: "created" }));
    expect(location.hash).toBe(docLink(owned));
  });
  it("rechecks the account on focus even with an older page in flight", async () => {
    const next = deferred<Library>();
    await render();
    await press("与我共享");
    vi.mocked(api.library)
      .mockReturnValueOnce(next.promise)
      .mockRejectedValueOnce(new ApiError(409, "account_changed", "账号已切换"));
    await press("加载更多共享文档");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => next.resolve(page([extra])));
    expect(lost).toHaveBeenCalledOnce();
    expect(host.querySelector(".od-home")).toBeNull();
  });
  it("closes the navigation sheet and switches to shared documents", async () => {
    await render();
    await press("打开导航");
    const nav = document.querySelector('[role="dialog"][aria-label="文档库"]')!;
    const link = [...nav.querySelectorAll("button")].find((el) => el.textContent === "与我共享")!;
    await act(async () => link.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(button("打开导航").getAttribute("aria-expanded")).toBe("false");
    expect(titles()).toEqual([shared.title]);
  });
  it("keeps Escape in a sheet when a submit or menu action loses focus", async () => {
    await render();
    await press("打开导航");
    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="文档库"]')!;
    const close = dialog.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!;
    // Chrome fires focusout with no related target when a fieldset is disabled.
    await act(async () => {
      close.focus();
      close.blur();
    });
    expect(document.activeElement).toBe(dialog);
    const next = dialog.querySelector<HTMLButtonElement>("nav button")!;
    await act(async () => {
      close.focus();
      close.blur();
      next.focus();
    });
    expect(document.activeElement).toBe(next);
    await act(async () => {
      next.blur();
    });
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it.each([
    [409, "account_changed"],
    [401, "expired"],
  ] as const)(
    "clears the library on a %i focus refresh and retires pending imports",
    async (status, code) => {
      const read = deferred<ArrayBuffer>();
      await render();
      await selectFile(read.promise);
      vi.mocked(api.library).mockRejectedValueOnce(new ApiError(status, code, "请重新登录"));
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(lost).toHaveBeenCalledOnce();
      expect(document.body.textContent).not.toContain(owned.title);
      expect(host.querySelector(".od-me")).toBeNull();
      await act(async () => read.resolve(bytes()));
      expect(api.create).not.toHaveBeenCalled();
    },
  );
  it("handles session loss during creation but preserves the library on ordinary conflicts", async () => {
    await render();
    vi.mocked(api.create)
      .mockRejectedValueOnce(new ApiError(409, "conflict", "请重试"))
      .mockRejectedValueOnce(new ApiError(401, "expired", "请登录"));
    await press("新建文档");
    expect(titles()).toEqual([owned.title]);
    expect(host.textContent).toContain("请重试");
    expect(lost).not.toHaveBeenCalled();
    await press("新建文档");
    expect(lost).toHaveBeenCalledOnce();
    expect(titles()).toEqual([]);
  });
  it("keeps the second StrictMode session live", async () => {
    await act(async () =>
      root.render(
        <StrictMode>
          <Home user={first} onSessionLost={lost} restore={restore} logout={logout} />
        </StrictMode>,
      ),
    );
    expect(titles()).toEqual([owned.title]);
    await press("新建文档");
    expect(location.hash).toBe(docLink(owned));
  });
});

describe("Home shared directory", () => {
  it("loads on demand, merges by owner and id and keeps first-page usage", async () => {
    await render();
    await press("与我共享");
    expect(api.library).toHaveBeenCalledOnce();
    expect(titles()).toEqual([shared.title]);
    vi.mocked(api.library).mockResolvedValueOnce({
      ...page([{ ...shared, title: "新标题" }, extra, extra]),
      used: 0,
      incomplete: true,
    });
    await press("加载更多共享文档");
    expect(vi.mocked(api.library).mock.calls[1]?.[1]).toBe("next");
    expect(titles()).toEqual(["新标题", extra.title]);
    expect(host.textContent).toContain("部分共享文档");
    expect(host.textContent).not.toContain("加载更多共享文档");
    expect(host.querySelector("progress")?.value).toBe(12);
    await press("我的文档");
    expect(titles()).toEqual([owned.title]);
  });
  it("retains the cursor on failure and retries even after an empty page", async () => {
    vi.mocked(api.library)
      .mockResolvedValueOnce(page([owned], "first"))
      .mockResolvedValueOnce(page([], "second"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(page([extra]));
    await render();
    await press("与我共享");
    await press("加载更多共享文档");
    await press("加载更多共享文档");
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    await press("重试加载共享文档");
    expect(vi.mocked(api.library).mock.calls.map(([, cursor]) => cursor)).toEqual([
      undefined,
      "first",
      "second",
      "second",
    ]);
    expect(titles()).toEqual([extra.title]);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
  it("revalidates expanded pages with fresh cursors and drops revoked entries", async () => {
    await render();
    await press("与我共享");
    vi.mocked(api.library)
      .mockResolvedValueOnce(page([extra]))
      .mockResolvedValueOnce(page([owned], "fresh"))
      .mockResolvedValueOnce(page([extra]));
    await press("加载更多共享文档");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(vi.mocked(api.library).mock.calls.at(-1)?.[1]).toBe("fresh");
    expect(titles()).toEqual([extra.title]);
  });
  it("cancels a pending page on refresh and ignores its late response", async () => {
    const next = deferred<Library>();
    await render();
    await press("与我共享");
    vi.mocked(api.library).mockReturnValueOnce(next.promise).mockResolvedValueOnce(page([]));
    await press("加载更多共享文档");
    expect(button("正在加载…").disabled).toBe(true);
    await press("刷新文档");
    expect(vi.mocked(api.library).mock.calls[1]?.[0]?.aborted).toBe(true);
    await act(async () => next.resolve(page([extra])));
    expect(titles()).toEqual([]);
  });
  it("drops all pages on account change and ignores old session failures", async () => {
    const next = deferred<Library>();
    await render();
    await press("与我共享");
    vi.mocked(api.library).mockReturnValueOnce(next.promise).mockResolvedValueOnce(page([]));
    await press("加载更多共享文档");
    await render(other);
    await act(async () => next.reject(new ApiError(401, "expired", "已过期")));
    expect(lost).not.toHaveBeenCalled();
    expect(titles()).toEqual([]);
    expect(host.textContent).not.toContain("加载更多共享文档");
  });
  it("clears even the first page when a cursor request detects a changed account", async () => {
    await render();
    await press("与我共享");
    vi.mocked(api.library).mockRejectedValueOnce(
      new ApiError(409, "account_changed", "登录账号已切换"),
    );
    await press("加载更多共享文档");
    expect(lost).toHaveBeenCalledOnce();
    expect(host.querySelector(".od-home")).toBeNull();
  });
  it("lets search discover further shared documents before showing no results", async () => {
    await render();
    const input = host.querySelector<HTMLInputElement>("input[type=search]")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        extra.title,
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.textContent).not.toContain("没有找到匹配");
    vi.mocked(api.library).mockResolvedValueOnce(page([extra]));
    await press("加载更多共享文档");
    expect(titles()).toEqual([extra.title]);
  });
});
