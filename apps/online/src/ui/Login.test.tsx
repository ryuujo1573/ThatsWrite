import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Login } from "./Login.js";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("location", new URL("https://write.zako.tv/"));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function show(signedOut = false, forward = "") {
  act(() =>
    root.render(
      <Login
        session={{ login: "oidc", drive: null, expiresAt: 0, user: null }}
        signedOut={signedOut}
        forward={forward}
        done={vi.fn()}
      />,
    ),
  );
}

describe("Zako sign-in", () => {
  it("keeps account management separate from registration and the sign-in action", () => {
    show();
    expect(host.querySelector(".od-sign")?.textContent).toContain("下一步可免费注册");
    expect(host.querySelector(".od-sign a")).toBeNull();
    const link = host.querySelector<HTMLAnchorElement>("footer a")!;
    expect(link.href).toBe("https://login.zako.tv/account");
    expect(link.rel).toContain("noreferrer");
    expect(link.textContent).toContain("账号管理");
    expect(host.textContent).not.toContain("退出");
  });

  it("explains what remains signed in on a public device after exiting the library", () => {
    show(true);
    expect(host.textContent).toContain("已退出文档库");
    expect(host.querySelector("footer a")?.textContent).toContain("退出 Zako");
  });

  it("explains a shared document handoff without echoing its token", () => {
    show(false, "#/d/owner/id?key=sample-token");
    expect(host.textContent).toContain("登录后将返回这个分享链接");
    expect(host.innerHTML).not.toContain("sample-token");
  });

  it.each(["https://test.example/", "https://write.zako.tv:8443/", "http://write.zako.tv/"])(
    "does not advertise Zako or open registration on %s",
    (origin) => {
      vi.stubGlobal("location", new URL(origin));
      show();
      expect(host.querySelector("footer a")).toBeNull();
      expect(host.textContent).not.toMatch(/Zako|注册/);
      expect(host.querySelector(".od-continue")?.textContent).toContain("使用站点账号登录");
      show(true);
      expect(host.textContent).toContain("已退出文档库");
      expect(host.textContent).not.toMatch(/Zako|注册/);
      show(false, "#/d/owner/id?key=sample-token");
      expect(host.textContent).toContain("登录后将返回这个分享链接");
      expect(host.innerHTML).not.toContain("sample-token");
    },
  );
});
