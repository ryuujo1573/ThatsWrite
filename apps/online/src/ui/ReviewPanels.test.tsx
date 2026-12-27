import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialAccess, publicAccess } from "../shared/access.js";
import {
  docLink,
  docPath,
  type DocData,
  type Note,
  type Revision,
  type User,
} from "../shared/model.js";
import { ReviewPanels, type ReviewPanelsProps } from "./ReviewPanels.js";

const user: User = { id: "owner", name: "林澄", plan: "free" };
const peer: User = { id: "peer", name: "吴悠", plan: "free" };
const created = Date.UTC(2026, 10, 12);
const rootNote: Note = {
  id: "n1",
  parent: null,
  author: user,
  created,
  message: "核对日期",
  quote: "交付日期",
  resolved: false,
};
const reply: Note = {
  id: "n2",
  parent: "n1",
  author: peer,
  created,
  message: "已核对",
  quote: "",
  resolved: false,
};
const auto: Revision = { id: "auto", by: user.name, label: "自动保存", bytes: 12, created };
const named: Revision = { ...auto, id: "named", label: "首次评审", by: peer.name };
const base: DocData = {
  id: "doc",
  owner: user.id,
  title: "计划",
  kind: "markdown",
  version: 5,
  updated: created,
  bytes: 32,
  trashed: false,
  role: "owner",
  requests: 0,
  starred: false,
  access: publicAccess(initialAccess(user.id), user.id, created),
  assets: [],
  notes: [],
  revisions: [auto, named],
  epoch: 1,
  snapshot: "",
};
const path = docPath(base);
const network = vi.fn<typeof fetch>();
const changed = vi.fn();
const restored = vi.fn();
const flush = vi.fn<() => Promise<void>>();
let host: HTMLDivElement;
let root: Root;

function peerDoc(role: "viewer" | "commenter" | "editor" | "manager"): DocData {
  const acl = initialAccess(user.id);
  acl.members.push({ userId: peer.id, name: peer.name, role });
  return { ...base, role, access: publicAccess(acl, peer.id, created) };
}
function render(overrides: Partial<ReviewPanelsProps> = {}) {
  const props: ReviewPanelsProps = {
    section: "notes",
    doc: base,
    user,
    quote: "",
    version: 5,
    flush,
    changed,
    restored,
    ...overrides,
  };
  act(() => root.render(<ReviewPanels {...props} />));
}
function history(overrides: Partial<ReviewPanelsProps> = {}) {
  render({ section: "history", ...overrides });
}
function find(name: string) {
  return [...host.querySelectorAll("button")].find(
    (node) =>
      node.getAttribute("aria-label") === name ||
      node.textContent === name ||
      node.querySelector("strong")?.textContent === name,
  );
}
function button(name: string) {
  const node = find(name);
  if (!node) throw new Error("Missing button " + name);
  return node;
}
async function press(name: string) {
  await act(async () => {
    button(name).click();
  });
}
function field(selector = "textarea") {
  const node = host.querySelector<HTMLTextAreaElement | HTMLInputElement>(selector);
  if (!node) throw new Error("Missing control " + selector);
  return node;
}
function input(value: string, selector = "textarea") {
  const node = field(selector);
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value")?.set?.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function sent() {
  return network.mock.calls
    .filter(([, init]) => init?.method === "POST")
    .map(([url, init]) => [url, JSON.parse(String(init?.body))]);
}
function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  network
    .mockReset()
    .mockImplementation(async (_url, init) =>
      Response.json(init?.method === "POST" ? { version: 5 } : { markdown: "# 正文" }),
    );
  vi.stubGlobal("fetch", network);
  changed.mockClear();
  restored.mockClear();
  flush.mockReset().mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.history.replaceState(null, "", "/");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("comments", () => {
  it.each([false, true])(
    "binds a quote or its dismissal to one draft across remounts, dismissed=%s",
    async (dismissed) => {
      const drafts = new Map<string | null, string>();
      render({ drafts, quote: "原来的选区" });
      input("第一稿");
      if (dismissed) await press("取消引用");
      act(() => root.render(null));
      render({ drafts, quote: "另一个选区" });
      input("修改后的草稿");
      network.mockRejectedValueOnce(new Error("offline"));
      await press("发布评论");
      act(() => root.render(null));
      render({ drafts, quote: "新的选区" });
      expect(field().value).toBe("修改后的草稿");
      expect(host.querySelector("blockquote")?.textContent ?? "").toBe(
        dismissed ? "" : "原来的选区",
      );
      await press("发布评论");
      expect(sent().map(([, body]) => body.quote)).toEqual(
        Array(2).fill(dismissed ? "" : "原来的选区"),
      );
      act(() => root.render(null));
      render({ drafts, quote: "下条评论的选区" });
      expect(field().value).toBe("");
      expect(host.querySelector("blockquote")?.textContent).toBe("下条评论的选区");
    },
  );

  it("keeps only the author's unsent text available when commenting is disabled", async () => {
    const drafts = new Map<string | null, string>();
    const doc = { ...peerDoc("editor"), notes: [rootNote] };
    render({ drafts, doc, user: peer, quote: "选中的正文" });
    input("自己的评论");
    await press("回复");
    input("自己的回复", '[aria-label="回复内容"]');
    const acl = initialAccess(user.id);
    acl.members.push({ userId: peer.id, name: peer.name, role: "editor" });
    acl.settings.comment = "owner";
    render({ drafts, doc: { ...doc, access: publicAccess(acl, peer.id, created) }, user: peer });
    expect(host.textContent).not.toMatch(/选中的正文|核对日期|交付日期/);
    expect(host.querySelector("blockquote")).toBeNull();
    expect(find("发布评论")).toBeUndefined();
    expect(
      [...host.querySelectorAll("textarea")].map((node) => [node.value, node.readOnly]),
    ).toEqual([
      ["自己的评论", true],
      ["自己的回复", true],
    ]);
    vi.stubGlobal("confirm", vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true));
    await press("丢弃未发送的回复");
    expect(drafts.get("n1")).toBe("自己的回复");
    await press("丢弃未发送的回复");
    expect(drafts.has("n1")).toBe(false);
    render({ drafts, doc, user: peer, quote: "新的选区" });
    expect(field().value).toBe("自己的评论");
    expect(host.querySelector("blockquote")?.textContent).toBe("选中的正文");
    expect(sent()).toHaveLength(0);
  });

  it("writes directly to the page map and restores both composers after an inspector remount", async () => {
    const drafts = new Map<string | null, string>();
    const doc = { ...base, notes: [rootNote] };
    render({ doc, drafts });
    input("主评论");
    expect(drafts.get(null)).toBe("主评论");
    await press("回复");
    input("回复草稿", '[aria-label="回复内容"]');
    expect(drafts.get(rootNote.id)).toBe("回复草稿");
    act(() => root.render(null));
    history({ doc, drafts });
    act(() => root.render(null));
    render({ doc, drafts });
    expect(field().value).toBe("主评论");
    expect(field('[aria-label="回复内容"]').value).toBe("回复草稿");
    await press("发送回复");
    expect(drafts).toEqual(new Map([[null, "主评论"]]));
    await press("发布评论");
    expect(drafts.size).toBe(0);
  });

  it("keeps failed drafts until explicit discard, without copying between page maps", async () => {
    const drafts = new Map<string | null, string>([
      [null, "主评论"],
      ["n1", "草稿"],
    ]);
    const doc = { ...base, notes: [rootNote] };
    render({ doc, drafts });
    network.mockRejectedValueOnce(new Error("offline"));
    await press("发送回复");
    expect(drafts.get("n1")).toBe("草稿");
    render({ doc, drafts: new Map() });
    expect(field().value).toBe("");
    expect(find("发送回复")).toBeUndefined();
    render({ doc, drafts });
    expect(field().value).toBe("主评论");
    await press("取消");
    expect(drafts).toEqual(new Map([[null, "主评论"]]));
  });

  it.each(["closed", "reopened", "edited"])(
    "settles an in-flight comment safely when the panel is %s",
    async (state) => {
      const drafts = new Map<string | null, string>();
      const slow = deferred<Response>();
      network.mockReturnValueOnce(slow.promise);
      render({ drafts });
      input("未完成的发送");
      await press("发布评论");
      act(() => root.render(null));
      expect(drafts.get(null)).toBe("未完成的发送");
      if (state !== "closed") {
        render({ drafts });
        expect(button("发布评论").disabled).toBe(true);
        if (state === "edited") input("下一条草稿");
      }
      await act(async () => slow.resolve(Response.json({ version: 5 })));
      expect(drafts.get(null)).toBe(state === "edited" ? "下一条草稿" : undefined);
      if (state === "closed") render({ drafts });
      expect(field().value).toBe(state === "edited" ? "下一条草稿" : "");
      expect(sent()).toHaveLength(1);
    },
  );

  it("dismisses successful feedback without clearing a new draft", async () => {
    vi.useFakeTimers();
    render();
    input("已发送");
    await press("发布评论");
    expect(host.textContent).toContain("评论已发布");
    input("新草稿");
    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect(host.textContent).not.toContain("评论已发布");
    expect(field().value).toBe("新草稿");
  });

  it("posts a bounded excerpt, leaves whole Unicode characters and clears only after success", async () => {
    render({ quote: "选".repeat(499) + "🌊末尾" });
    expect(host.textContent).toContain("暂无评论");
    expect(field().maxLength).toBe(2000);
    input("     ");
    expect(button("发布评论").disabled).toBe(true);
    input("  需要确认  ");
    await press("发布评论");
    expect(sent()).toEqual([
      [
        path + "/notes",
        { type: "post", parent: null, message: "需要确认", quote: "选".repeat(499) },
      ],
    ]);
    expect(field().value).toBe("");
    expect(changed).toHaveBeenCalledOnce();
    expect(flush).not.toHaveBeenCalled();
  });

  it("can dismiss the excerpt and preserve a draft on conflict", async () => {
    render({ quote: "选中内容" });
    await press("取消引用");
    input("留在面板");
    network.mockResolvedValueOnce(
      Response.json({ code: "conflict", message: "冲突" }, { status: 409 }),
    );
    await press("发布评论");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("重新确认");
    expect(field().value).toBe("留在面板");
    expect(sent()[0]?.[1]).toMatchObject({ quote: "" });
    expect(changed).not.toHaveBeenCalled();
    await press("发布评论");
    expect(field().value).toBe("");
    expect(changed).toHaveBeenCalledOnce();
  });

  it("allows a reply without quoting and keeps the independent top-level draft", async () => {
    render({ quote: "原文", doc: { ...base, notes: [rootNote] } });
    input("单独评论");
    await press("回复");
    input("答复", '[aria-label="回复内容"]');
    await press("发送回复");
    expect(sent()).toEqual([
      [path + "/notes", { type: "post", parent: "n1", quote: "", message: "答复" }],
    ]);
    expect(field().value).toBe("单独评论");
    expect(find("发送回复")).toBeUndefined();
  });

  it("preserves an unsent reply if its discussion closes remotely", async () => {
    const drafts = new Map<string | null, string>();
    render({ drafts, doc: { ...base, notes: [rootNote] } });
    await press("回复");
    input("正在写", '[aria-label="回复内容"]');
    render({ drafts, doc: { ...base, notes: [{ ...rootNote, resolved: true }] } });
    expect(field('[aria-label="未发送的回复"]').value).toBe("正在写");
    expect(find("回复")).toBeUndefined();
    expect(find("发送回复")).toBeUndefined();
    await press("丢弃回复草稿");
    expect(drafts.get(rootNote.id)).toBe("正在写");
    await press("确认删除");
    expect(drafts.size).toBe(0);
    expect(network).not.toHaveBeenCalled();
  });

  it("hides all mutations from viewers, and hides others' controls from commenters", () => {
    render({ user: peer, doc: { ...peerDoc("viewer"), notes: [rootNote, reply] } });
    expect(host.textContent).toContain("已核对");
    expect(host.querySelector("button,textarea")).toBeNull();
    render({ user: peer, doc: { ...peerDoc("commenter"), notes: [rootNote, reply] } });
    expect(find("删除回复")).toBeTruthy();
    expect(find("删除评论")).toBeUndefined();
    expect(find("解决")).toBeUndefined();
    expect(find("回复")).toBeTruthy();
  });

  it("prevents a non-manager deleting a discussion with someone else's reply but permits resolving and reopening", async () => {
    const thread = { ...rootNote, author: peer };
    const response = { ...reply, author: user };
    const doc = peerDoc("editor");
    render({ user: peer, doc: { ...doc, notes: [thread, response] } });
    expect(find("删除评论")).toBeUndefined();
    await press("解决");
    render({ user: peer, doc: { ...doc, notes: [{ ...thread, resolved: true }, response] } });
    expect(find("回复")).toBeUndefined();
    await press("重新打开");
    expect(sent()).toEqual(
      [true, false].map((resolved) => [path + "/notes", { type: "resolve", id: "n1", resolved }]),
    );
  });

  it("requires confirmation before deleting a discussion and its replies", async () => {
    render({ user: peer, doc: { ...peerDoc("manager"), notes: [rootNote, reply] } });
    await press("删除评论");
    expect(host.textContent).toContain("一并删除 1 条回复");
    await press("取消");
    expect(network).not.toHaveBeenCalled();
    await press("删除评论");
    await press("确认删除");
    expect(sent()).toEqual([[path + "/notes", { type: "delete", id: "n1" }]]);
  });

  it("locks duplicate posts and ignores late responses after switching documents", async () => {
    const slow = deferred<Response>();
    network.mockReturnValueOnce(slow.promise);
    render();
    input("待发");
    await act(async () => {
      button("发布评论").click();
      button("发布评论").click();
    });
    expect(network).toHaveBeenCalledOnce();
    expect(host.textContent).toContain("正在提交");
    render({ doc: { ...base, id: "other" } });
    await act(async () => slow.resolve(Response.json({})));
    expect(field().value).toBe("");
    expect(changed).not.toHaveBeenCalled();
  });
});

describe("version history", () => {
  it.each(["success", "failure", "retyped"])(
    "settles a named save after remount without replacing later input (%s)",
    async (result) => {
      const drafts = new Map<string | null, string>();
      const slow = deferred<Response>();
      network.mockReturnValueOnce(slow.promise);
      history({ drafts });
      input("待评审", "input");
      await press("保存版本");
      act(() => root.render(null));
      history({ drafts });
      expect(field("input").value).toBe("待评审");
      expect(button("保存版本").disabled).toBe(true);
      if (result === "retyped") {
        input("", "input");
        input("待评审", "input");
      }
      await act(async () =>
        slow.resolve(
          result === "failure" ? new Response(null, { status: 409 }) : Response.json({}),
        ),
      );
      expect(field("input").value).toBe(result === "success" ? "" : "待评审");
      expect(sent()).toEqual([
        [path + "/revisions", { type: "save", label: "待评审", version: 5 }],
      ]);
      if (result !== "success") {
        history({ drafts, version: 6 });
        await press("保存版本");
        expect(find("确认保存")).toBeTruthy();
        expect(sent()).toHaveLength(1);
      }
    },
  );

  it("denies unreadable documents and hides content or controls without the corresponding capabilities", async () => {
    render({ doc: { ...base, kind: "vault", notes: [rootNote] } });
    expect(host.textContent).not.toContain(rootNote.message);
    history({ user: peer, doc: peerDoc("viewer") });
    expect(host.textContent).not.toContain("首次评审");
    expect(network).not.toHaveBeenCalled();
    const acl = initialAccess(user.id);
    acl.settings.history = "viewer";
    acl.members.push({ userId: peer.id, name: peer.name, role: "viewer" });
    history({
      user: peer,
      doc: { ...peerDoc("viewer"), access: publicAccess(acl, peer.id, created) },
    });
    await press("自动保存");
    expect(find("保存版本")).toBeUndefined();
    expect(find("恢复此版本")).toBeUndefined();
    expect(find("删除此版本")).toBeUndefined();
    expect(
      host
        .querySelector("pre")
        ?.dispatchEvent(new Event("copy", { cancelable: true, bubbles: true })),
    ).toBe(false);
  });

  it("requests only expanded previews, aborts stale reads, and renders Markdown as inert text", async () => {
    const slow = deferred<Response>();
    network
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(Response.json({ markdown: "<img src=x>" }));
    history();
    expect(network).not.toHaveBeenCalled();
    await press("自动保存");
    expect(host.textContent).toContain("正在读取");
    expect(find("恢复此版本")).toBeUndefined();
    await press("首次评审");
    expect(network.mock.calls.map((call) => call[0])).toEqual([
      path + "/revisions/auto",
      path + "/revisions/named",
    ]);
    expect(network.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await act(async () => slow.resolve(Response.json({ markdown: "过期内容" })));
    expect(host.querySelector("pre")?.textContent).toBe("<img src=x>");
    expect(host.querySelector("img")).toBeNull();
  });

  it("handles empty history, failed loads and an empty body", async () => {
    history({ doc: { ...base, revisions: [] } });
    expect(host.textContent).toContain("暂无历史版本");
    history();
    network
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(Response.json({ markdown: "" }));
    await press("自动保存");
    expect(find("恢复此版本")).toBeUndefined();
    await press("重试");
    expect(host.textContent).toContain("正文为空");
  });

  it("lets an editor name a synchronized version, never restore or delete", async () => {
    history({ user: peer, doc: peerDoc("editor") });
    await press("自动保存");
    expect(find("删除此版本")).toBeUndefined();
    expect(find("恢复此版本")).toBeUndefined();
    expect(field("input").maxLength).toBe(64);
    input("非法\u202e字符", "input");
    expect(button("保存版本").disabled).toBe(true);
    input("  发版前  ", "input");
    await press("保存版本");
    expect(flush).toHaveBeenCalledOnce();
    expect(sent()).toEqual([[path + "/revisions", { type: "save", label: "发版前", version: 5 }]]);
    expect(field("input").value).toBe("");
    expect(changed).toHaveBeenCalledOnce();
  });

  it("cannot use metadata ahead of the applied body and requires fresh confirmation after catch-up", async () => {
    history();
    input("评审版", "input");
    await press("自动保存");
    await press("恢复此版本");
    const ahead = { ...base, version: 6 };
    history({ doc: ahead, version: 5 });
    expect(find("确认恢复")).toBeUndefined();
    expect(find("恢复此版本")).toBeUndefined();
    expect(button("保存版本").disabled).toBe(true);
    history({ doc: ahead, version: 6 });
    expect(find("确认恢复")).toBeUndefined();
    await press("保存版本");
    expect(sent()).toHaveLength(0);
    expect(find("确认保存")).toBeTruthy();
    history({ doc: ahead, version: 7 });
    expect(find("确认保存")).toBeUndefined();
    await press("保存版本");
    await press("确认保存");
    expect(sent()).toEqual([[path + "/revisions", { type: "save", label: "评审版", version: 7 }]]);
  });

  it("does not move a named save to a later version while waiting for flush", async () => {
    const gate = deferred<void>();
    flush.mockReturnValueOnce(gate.promise);
    history();
    input("发布前", "input");
    await press("保存版本");
    history({ version: 6 });
    await act(async () => gate.resolve());
    expect(sent()).toHaveLength(0);
    expect(field("input").value).toBe("发布前");
    expect(host.textContent).toContain("重新确认");
    await press("保存版本");
    expect(sent()).toHaveLength(0);
    await press("确认保存");
    expect(sent()).toEqual([[path + "/revisions", { type: "save", label: "发布前", version: 6 }]]);
  });

  it("retains the name after a late server conflict and never resubmits automatically", async () => {
    history({ version: 10 });
    const slow = deferred<Response>();
    network.mockReturnValueOnce(slow.promise);
    input("提交时的正文", "input");
    await press("保存版本");
    history({ version: 11 });
    await act(async () =>
      slow.resolve(Response.json({ code: "conflict", message: "冲突" }, { status: 409 })),
    );
    expect(sent()).toEqual([
      [path + "/revisions", { type: "save", label: "提交时的正文", version: 10 }],
    ]);
    expect(field("input").value).toBe("提交时的正文");
    expect(changed).not.toHaveBeenCalled();
    await press("保存版本");
    expect(sent()).toHaveLength(1);
    expect(find("确认保存")).toBeTruthy();
  });

  it("blocks unsynced saves and restores, and preserves the label when flush fails", async () => {
    history({ version: 0 });
    input("保留我的名称", "input");
    await press("自动保存");
    expect(find("恢复此版本")).toBeUndefined();
    expect(button("保存版本").disabled).toBe(true);
    history();
    flush.mockRejectedValueOnce(new Error("offline"));
    await press("保存版本");
    expect(flush).not.toHaveBeenCalled();
    await press("确认保存");
    expect(flush).toHaveBeenCalledOnce();
    expect(sent()).toHaveLength(0);
    expect(field("input").value).toBe("保留我的名称");
    expect(host.textContent).toContain("尚未同步");
  });

  it("keeps capacity available for the automatic backup, permitting confirmed deletion at the limit", async () => {
    history({
      doc: {
        ...base,
        revisions: Array.from({ length: 30 }, (_, i) => ({ ...auto, id: String(i) })),
      },
    });
    input("超限", "input");
    expect(button("保存版本").disabled).toBe(true);
    await press("自动保存");
    expect(find("恢复此版本")).toBeUndefined();
    await press("删除此版本");
    expect(sent()).toHaveLength(0);
    await press("确认删除");
    expect(sent()).toEqual([[path + "/revisions", { type: "delete", id: "0" }]]);
    expect(restored).not.toHaveBeenCalled();
  });

  it("captures the confirmed version, waits for flush and only then notifies the page", async () => {
    const gate = deferred<void>();
    flush.mockReturnValueOnce(gate.promise);
    history({ version: 9 });
    await press("首次评审");
    await press("恢复此版本");
    expect(flush).not.toHaveBeenCalled();
    await press("确认恢复");
    expect(sent()).toHaveLength(0);
    expect(restored).not.toHaveBeenCalled();
    await act(async () => gate.resolve());
    expect(sent()).toEqual([[path + "/revisions", { type: "restore", id: "named", version: 9 }]]);
    expect(changed).toHaveBeenCalledOnce();
    expect(restored).toHaveBeenCalledOnce();
  });

  it("disarms confirmation on new versions and never advances the expected version during flush", async () => {
    const gate = deferred<void>();
    flush.mockReturnValueOnce(gate.promise);
    history();
    await press("首次评审");
    await press("恢复此版本");
    history({ version: 6 });
    expect(find("确认恢复")).toBeUndefined();
    await press("恢复此版本");
    await press("确认恢复");
    history({ version: 7 });
    await act(async () => gate.resolve());
    expect(sent()).toHaveLength(0);
    expect(host.textContent).toContain("请重新确认");
    expect(restored).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "handles a room closing before restore returns, navigation=%s",
    async (navigate) => {
      window.history.replaceState(null, "", docLink(base));
      history();
      await press("首次评审");
      await press("恢复此版本");
      expect(find("删除此版本")).toBeUndefined();
      const slow = deferred<Response>();
      network.mockReturnValueOnce(slow.promise);
      await press("确认恢复");
      expect(sent()).toHaveLength(1);
      act(() => root.render(null));
      if (navigate)
        window.history.replaceState(null, "", docLink({ owner: user.id, id: "another" }));
      await act(async () => slow.resolve(Response.json({ version: 6 })));
      expect(restored).toHaveBeenCalledTimes(navigate ? 0 : 1);
      expect(changed).not.toHaveBeenCalled();
    },
  );

  it("keeps drafts and does not reload on a server version conflict", async () => {
    history();
    input("备份草稿", "input");
    await press("首次评审");
    await press("恢复此版本");
    network.mockResolvedValueOnce(
      Response.json({ code: "conflict", message: "冲突" }, { status: 409 }),
    );
    await press("确认恢复");
    expect(field("input").value).toBe("备份草稿");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("文档已更新");
    expect(restored).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });
});
