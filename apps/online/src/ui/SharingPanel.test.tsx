import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../client/api.js";
import {
  applyAccessAction,
  initialAccess,
  publicAccess,
  type Access,
  type AccessAction,
  type PublicAccess,
} from "../shared/access.js";
import { docLink, type ShareResult, type User } from "../shared/model.js";
import { SharingPanel } from "./SharingPanel.js";

const owner = "a".repeat(64);
const guest = "b".repeat(64);
const other = "c".repeat(64);
const doc = { owner, id: "document" };
const user = (id: string): User => ({ id, name: id === owner ? "陈晨" : "顾禾", plan: "free" });
const blank = initialAccess(owner);
const change = (acl: Access, action: AccessAction, by = owner) =>
  applyAccessAction(acl, user(by), action, Date.now());
const project = (acl: Access, by = owner) => publicAccess(acl, by, Date.now());
const viewer = change(blank, { type: "grant", userId: guest, name: "顾禾", role: "viewer" });
const pending = change(viewer, { type: "request", role: "editor", reason: "我来校对" }, guest);
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(api, "share").mockRejectedValue(new Error("unexpected action"));
  vi.spyOn(api, "access").mockRejectedValue(new Error("unexpected refresh"));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(acl = blank, by = owner) {
  const changed = vi.fn();
  function Harness() {
    const [access, setAccess] = useState(project(acl, by));
    return (
      <SharingPanel
        doc={doc}
        user={user(by)}
        access={access}
        onChange={(next) => {
          changed(next);
          setAccess(next);
        }}
      />
    );
  }
  act(() => root.render(<Harness />));
  return changed;
}

function button(text: string) {
  const match = [...host.querySelectorAll("button")].find(
    (node) => node.textContent === text || node.getAttribute("aria-label") === text,
  );
  if (!match) throw new Error("Missing button " + text);
  return match;
}
async function press(text: string) {
  await act(async () => {
    button(text).click();
  });
}
function field(name: string) {
  const match = host.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
    '[aria-label="' + name + '"], [placeholder="' + name + '"]',
  );
  if (!match) throw new Error("Missing control " + name);
  return match;
}
function input(name: string, value: string) {
  const control = field(name);
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), "value")?.set;
    setter?.call(control, value);
    control.dispatchEvent(
      new Event(control instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
    );
  });
}
function respond(acl: Access, by = owner) {
  vi.mocked(api.share).mockResolvedValueOnce({ access: project(acl, by) });
}
function key(keyName: string) {
  const event = new KeyboardEvent("keydown", { key: keyName, bubbles: true, cancelable: true });
  act(() => {
    document.activeElement!.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe("SharingPanel", () => {
  it("links each tab to one panel and moves focus and selection with the keyboard", () => {
    mount();
    const list = host.querySelector('[role="tablist"][aria-label="权限管理"]');
    const tabs = [...list!.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.map((tab) => tab.textContent)).toEqual(["成员", "邀请", "申请", "设置"]);
    function checkActive(name: string) {
      expect(document.activeElement).toBe(button(name));
      for (const tab of tabs) {
        const selected = tab === button(name);
        const panel = document.getElementById(tab.getAttribute("aria-controls")!)!;
        expect(tab.getAttribute("aria-selected")).toBe(String(selected));
        expect(tab.tabIndex).toBe(selected ? 0 : -1);
        expect(panel.getAttribute("role")).toBe("tabpanel");
        expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
        expect(panel.hidden).toBe(!selected);
      }
    }
    button("成员").focus();
    checkActive("成员");
    expect(key("ArrowLeft")).toBe(true);
    checkActive("设置");
    key("ArrowRight");
    checkActive("成员");
    key("ArrowRight");
    checkActive("邀请");
    key("End");
    checkActive("设置");
    key("Home");
    checkActive("成员");
    expect(key("Escape")).toBe(false);
    expect(key("Tab")).toBe(false);
  });

  it("keeps native selects with an inset decorative indicator across sharing tabs", async () => {
    mount();
    for (const [tab, count] of [
      ["成员", 1],
      ["邀请", 2],
      ["设置", 7],
    ] as const) {
      await press(tab);
      const panel = host.querySelector('[role="tabpanel"]:not([hidden])')!;
      expect(panel.querySelectorAll("select")).toHaveLength(count);
      expect(
        panel.querySelectorAll('.od-share-select > select + svg[aria-hidden="true"]'),
      ).toHaveLength(count);
      expect(button(tab).getAttribute("aria-selected")).toBe("true");
    }
  });

  it("exposes neither sharing nor an unlock control in a personal vault", () => {
    mount(initialAccess(owner, { personalVault: true }));
    expect(host.textContent).toContain("无法分享");
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(host.querySelector("input, form, select")).toBeNull();
  });

  it("copies the ordinary document address without an invitation token", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    mount();
    await press("复制文档链接");
    expect(writeText).toHaveBeenCalledWith(location.origin + "/" + docLink(doc));
    expect(host.textContent).toContain("已复制");
  });

  it("drops expired invitations while the panel remains open", async () => {
    vi.useFakeTimers();
    mount(
      change(blank, {
        type: "createLink",
        id: "temporary",
        role: "viewer",
        digest: "d".repeat(64),
        expiresAt: Date.now() + 1000,
      }),
    );
    await press("邀请");
    expect(host.textContent).toContain("撤销");
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(host.textContent).toContain("暂无有效邀请");
    expect(host.querySelector("li")).toBeNull();
  });

  it("keeps a slow mutation locked and rejects an incomplete server projection", async () => {
    vi.useFakeTimers();
    const changed = mount();
    let resolve!: (result: ShareResult) => void;
    vi.mocked(api.share).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    input("粘贴对方的完整账号 ID", guest);
    await press("添加成员");
    await act(async () => {
      vi.advanceTimersByTime(8000);
    });
    expect(host.textContent).toContain("请勿重复提交");
    expect(button("添加成员").matches(":disabled")).toBe(true);
    await act(async () => resolve({} as ShareResult));
    expect(host.textContent).toContain("未收到完整权限信息");
    expect(changed).not.toHaveBeenCalled();
    expect(button("添加成员").matches(":disabled")).toBe(false);
  });

  it("validates an exact account ID, leaves the verified name to the server and confirms removal", async () => {
    const changed = mount();
    const target = "粘贴对方的完整账号 ID";
    expect(host.textContent).toContain("仅所有者");
    for (const id of [owner, guest.toUpperCase(), guest.slice(1), "name@example.org"]) {
      input(target, id);
      await press("添加成员");
      expect(host.querySelector('[role="alert"]')).toBeTruthy();
    }
    expect(api.share).not.toHaveBeenCalled();
    input(target, guest);
    respond(viewer);
    await press("添加成员");
    expect(api.share).toHaveBeenCalledWith(doc, { type: "grant", role: "viewer", userId: guest });
    expect(changed).toHaveBeenCalledWith(project(viewer));
    expect(host.textContent).toContain("顾禾");
    expect(field(target).value).toBe("");
    input("顾禾的权限", "commenter");
    respond(change(viewer, { type: "grant", userId: guest, name: "顾禾", role: "commenter" }));
    await press("保存");
    expect(api.share).toHaveBeenLastCalledWith(doc, {
      type: "grant",
      role: "commenter",
      userId: guest,
    });
    await press("移除");
    await press("取消");
    expect(api.share).toHaveBeenCalledTimes(2);
    await press("移除");
    respond(blank);
    await press("确认移除");
    expect(api.share).toHaveBeenLastCalledWith(doc, { type: "remove", userId: guest });
    expect(host.textContent).not.toContain("顾禾");
  });

  it("hides owner and peer controls from managers", async () => {
    const manager = change(blank, { type: "grant", userId: guest, name: "顾禾", role: "manager" });
    const peers = change(manager, { type: "grant", userId: other, name: "同事", role: "manager" });
    mount(peers, guest);
    expect(field("新成员权限").textContent).not.toContain("管理员");
    expect(host.textContent).not.toContain("移除");
    expect(host.textContent).not.toContain("设置");
    await press("邀请");
    expect(field("邀请权限").textContent).not.toContain("管理员");
  });

  it("generates an expiring hash invitation, separates the plain URL and revokes by ID", async () => {
    mount();
    expect(field("文档链接").value).toBe(location.origin + "/" + docLink(doc));
    await press("邀请");
    expect(host.textContent).toContain("暂无有效邀请");
    input("邀请权限", "editor");
    input("有效期", "1");
    const before = Date.now();
    vi.mocked(api.share).mockImplementationOnce(async (_, action) => {
      if (action.type !== "createLink") throw new Error();
      const acl = change(blank, { ...action, digest: "d".repeat(64), id: "link-id" });
      return { access: project(acl), token: "synthetic/test" };
    });
    await press("生成链接");
    const action = vi.mocked(api.share).mock.calls[0]?.[1];
    expect(action).toMatchObject({ type: "createLink", role: "editor" });
    if (action?.type !== "createLink") throw new Error();
    expect(action.expiresAt).toBeGreaterThanOrEqual(before + 86_400_000);
    expect(action.expiresAt).toBeLessThanOrEqual(Date.now() + 86_400_000);
    expect(field("邀请链接").value).toBe(location.origin + "/" + docLink(doc, "synthetic/test"));
    expect(field("文档链接").value).not.toContain("?key=");
    await press("复制邀请链接");
    expect(host.textContent).toContain("手动复制");
    await press("撤销");
    respond(blank);
    await press("确认撤销");
    expect(api.share).toHaveBeenLastCalledWith(doc, { type: "revokeLink", id: "link-id" });
    expect(host.querySelector('[aria-label="邀请链接"]')).toBeNull();
  });

  it("preserves a failed submission for retry and surfaces the server error", async () => {
    const changed = mount();
    input("粘贴对方的完整账号 ID", guest);
    vi.mocked(api.share).mockRejectedValueOnce(new ApiError(404, "missing", "未找到这个账号"));
    await press("添加成员");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("未找到这个账号");
    expect(field("粘贴对方的完整账号 ID").value).toBe(guest);
    expect(changed).not.toHaveBeenCalled();
    respond(viewer);
    await press("添加成员");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("reviews the exact request with approval=%s", async (approve) => {
    mount(pending);
    await press("申请 1");
    expect(host.textContent).toContain("我来校对");
    const action = {
      type: "review",
      userId: guest,
      approve,
      createdAt: pending.requests[0]?.createdAt,
      role: "editor",
    } as const;
    respond(change(pending, action));
    await press(approve ? "批准申请" : "拒绝");
    expect(api.share).toHaveBeenCalledWith(doc, action);
    expect(host.textContent).toContain("暂无待处理");
  });

  it.each([false, true])("shows only the appropriate request form for read=%s", async (read) => {
    const acl = read ? viewer : blank;
    mount(acl, guest);
    expect(host.textContent).not.toContain("成员");
    expect(host.querySelector('[aria-label="文档链接"]')).toBeNull();
    if (read) expect(host.querySelector('[aria-label="申请权限"]')).toBeNull();
    else expect(field("申请权限").value).toBe("viewer");
    input("申请理由", " 请审核 ");
    const action = { type: "request", role: read ? "editor" : "viewer", reason: "请审核" } as const;
    respond(change(acl, action, guest), guest);
    await press("提交申请");
    expect(api.share).toHaveBeenCalledWith(doc, action);
    expect(host.textContent).toContain("等待管理员审批");
    expect(host.querySelector("form")).toBeNull();
  });

  it("applies an individual permission and confirms private-only mode", async () => {
    mount(viewer);
    await press("设置");
    const action = { type: "settings", patch: { history: "owner" } } as const;
    const restricted = change(viewer, action);
    respond(restricted);
    await act(async () => input("查看历史版本", "owner"));
    expect(api.share).toHaveBeenCalledWith(doc, action);
    await press("设为仅自己可见");
    expect(api.share).toHaveBeenCalledTimes(1);
    respond(change(restricted, { type: "settings", patch: { privateOnly: true } }));
    await press("确认设为仅自己可见");
    expect(host.textContent).toContain("允许协作");
    expect(host.querySelector('[aria-label="文档链接"]')).toBeNull();
  });

  it("serializes slow writes and ignores late results for a different document", async () => {
    const changed = vi.fn();
    const render = (id: string, access: PublicAccess) =>
      act(() => {
        root.render(
          <SharingPanel
            doc={{ owner, id }}
            user={user(owner)}
            access={access}
            onChange={changed}
          />,
        );
      });
    render(doc.id, project(blank));
    let resolve!: (result: ShareResult) => void;
    vi.mocked(api.share).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    input("粘贴对方的完整账号 ID", guest);
    await act(async () => {
      button("添加成员").click();
      button("添加成员").click();
    });
    expect(api.share).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("正在更新权限");
    render("new-doc", project(blank));
    await act(async () => resolve({ access: project(viewer) }));
    expect(changed).not.toHaveBeenCalled();
    expect(field("粘贴对方的完整账号 ID").value).toBe("");
  });

  it("does not overwrite a newer projection when a refresh finishes late", async () => {
    const changed = vi.fn();
    const render = (access: PublicAccess) =>
      act(() => {
        root.render(
          <SharingPanel doc={doc} user={user(owner)} access={access} onChange={changed} />,
        );
      });
    render(project(blank));
    let resolve!: (result: ShareResult) => void;
    vi.mocked(api.access).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    await press("刷新权限");
    render(project(pending));
    await act(async () => resolve({ access: project(viewer) }));
    expect(changed).not.toHaveBeenCalled();
    expect(host.textContent).toContain("请刷新后确认");
  });
});
