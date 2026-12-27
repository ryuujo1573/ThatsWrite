import { act } from "react";
import * as client from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAccount } from "./client/api.js";
import { docLink, type Entry, type Session, type User } from "./shared/model.js";

const first: User = { id: "a".repeat(64), name: "账号甲", plan: "free" };
const second: User = { id: "b".repeat(64), name: "账号乙", plan: "free" };
const session = (user: User): Session => ({
  user,
  login: "local",
  expiresAt: Date.now() + 60000,
  drive: null,
});
const entry = (user: User): Entry => ({
  owner: user.id,
  id: "11111111-1111-4111-8111-111111111111",
  title: user.name + "的草稿",
  role: "owner",
  kind: "markdown",
  trashed: false,
  starred: false,
  requests: 0,
  bytes: 3,
  version: 1,
  updated: 1,
});
const network = vi.fn<typeof fetch>();
let host: HTMLDivElement;
let root: client.Root;
let App: typeof import("./main.js").App;

// main.tsx starts the application on import. Suppress only that automatic
// render, then mount each test's App in its own real React root.
vi.mock("react-dom/client", { spy: true });
beforeAll(async () => {
  vi.mocked(client.createRoot).mockReturnValueOnce({ render: vi.fn(), unmount: vi.fn() });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  try {
    ({ App } = await import("./main.js"));
  } finally {
    vi.unstubAllGlobals();
  }
});
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", network);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  network.mockImplementation(async (url, options) => {
    if (url === "/api/session") return Response.json(session(first));
    if (url === "/api/logout") return Response.json({ ok: true });
    if (url === "/auth/dev") return Response.json(session(second));
    if (url === "/api/library") {
      const account = new Headers(options?.headers).get("X-Account");
      const user = [first, second].find((u) => u.id === account);
      if (!user) throw new Error("Missing account binding");
      return Response.json({ used: 3, quota: 100, documents: [entry(user)] });
    }
    throw new Error("Unexpected request " + url);
  });
  history.replaceState(null, "", "#/");
  host = document.body.appendChild(document.createElement("div"));
  root = client.createRoot(host);
  await act(async () => root.render(<App />));
  expect(host.textContent).toContain(entry(first).title);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  bindAccount();
  history.replaceState(null, "", "/");
  network.mockReset();
  vi.unstubAllGlobals();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
async function logout() {
  await act(async () => host.querySelector<HTMLButtonElement>(".od-me")!.click());
  const exit = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (b) => b.textContent === "退出登录",
  )!;
  await act(async () => exit.click());
}
async function loginAsSecond() {
  await act(async () => host.querySelector<HTMLInputElement>('input[value="chen"]')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>(".od-continue")!.click());
  expect(host.textContent).toContain(entry(second).title);
  expect(host.textContent).not.toContain(entry(first).title);
}

describe("App account transitions", () => {
  it("blocks navigation to an editable route for the entire logout request", async () => {
    const pending = deferred<Response>();
    network.mockReturnValueOnce(pending.promise);
    await logout();
    expect(network).toHaveBeenLastCalledWith(
      "/api/logout",
      expect.objectContaining({ method: "POST" }),
    );
    expect(host.textContent).toContain("正在退出登录");
    expect(host.querySelector(".od-home")).toBeNull();
    const oldURL = location.href;
    history.replaceState(null, "", docLink(entry(first)));
    await act(async () => {
      window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL, newURL: location.href }));
    });
    expect(host.textContent).toContain("正在退出登录");
    expect(network.mock.calls.map(([url]) => url)).toEqual([
      "/api/session",
      "/api/library",
      "/api/logout",
    ]);
    await act(async () => pending.resolve(Response.json({ ok: true })));
    expect(host.querySelector(".od-login")).not.toBeNull();
    expect(location.hash).toBe("");
    await loginAsSecond();
  });

  it("never posts the first account's delayed Markdown read after a second login", async () => {
    const read = deferred<ArrayBuffer>();
    const file = new File(["草稿甲"], "甲.md");
    Object.defineProperty(file, "arrayBuffer", { value: () => read.promise });
    const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker, "files", { value: [file] });
    await act(async () => {
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.querySelector<HTMLButtonElement>('[aria-label="导入文件"]')?.disabled).toBe(true);
    await logout();
    await loginAsSecond();
    await act(async () => read.resolve(new TextEncoder().encode("草稿甲").buffer));
    expect(network.mock.calls.some(([url]) => url === "/api/documents")).toBe(false);
    expect(location.hash).toBe("");
    expect(host.textContent).toContain(entry(second).title);
  });

  it("clears the previous library and account binding when focus detects another account", async () => {
    network.mockResolvedValueOnce(
      Response.json({ code: "account_changed", message: "账号已切换" }, { status: 409 }),
    );
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(host.textContent).not.toContain(entry(first).title);
    expect(host.querySelector(".od-login")).not.toBeNull();
    expect(host.textContent).toContain("请重新登录");
    expect(network.mock.calls.some(([url]) => url === "/api/logout")).toBe(false);
    await loginAsSecond();
    const login = network.mock.calls.find(([url]) => url === "/auth/dev")!;
    expect(new Headers(login[1]?.headers).has("X-Account")).toBe(false);
  });
});
