import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BackupPanel } from "./BackupPanel.js";
import { get } from "../client/api.js";
import { downloadBlob } from "../client/download.js";
import { prepareBackup } from "../client/backup.js";

vi.mock("../client/backup.js", () => ({ prepareBackup: vi.fn() }));
vi.mock("../client/download.js", () => ({ downloadBlob: vi.fn() }));
vi.mock("../client/api.js", { spy: true });

let root: Root;
let host: HTMLElement;
const close = vi.fn();
const result = { blob: new Blob(["zip"]), documents: 2, files: 3 };
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.mocked(get).mockResolvedValue({ user: { id: "original" } });
  vi.mocked(prepareBackup).mockResolvedValue(result);
  await act(async () => root.render(<BackupPanel accountId="original" close={close} />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find((el) => el.textContent === label);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}
it("waits for two explicit actions and rechecks the account before downloading", async () => {
  expect(prepareBackup).not.toHaveBeenCalled();
  await click("生成备份");
  expect(document.body.textContent).toContain("2 篇文档，3 个文件");
  expect(downloadBlob).not.toHaveBeenCalled();
  await click("下载 ZIP");
  expect(get).toHaveBeenCalledWith("/api/session", expect.any(AbortSignal));
  expect(downloadBlob).toHaveBeenCalledWith(
    result.blob,
    expect.stringMatching(/^ThatsWrite-.*\.zip$/),
  );
  expect(close).toHaveBeenCalledOnce();
});
it("discards the ZIP if another tab signed in with a different account", async () => {
  await click("生成备份");
  vi.mocked(get).mockResolvedValue({ user: { id: "second" } });
  await click("下载 ZIP");
  expect(document.body.textContent).toContain("账号或访问权限已变化");
  expect(document.body.textContent).not.toContain("下载 ZIP");
  expect(downloadBlob).not.toHaveBeenCalled();
});
it("never offers downloads on incomplete or superseded snapshots", async () => {
  vi.mocked(prepareBackup)
    .mockRejectedValueOnce({ code: "incomplete" })
    .mockRejectedValueOnce({ code: "changed" });
  await click("生成备份");
  expect(document.body.textContent).toContain("未能读取完整文档库");
  await click("生成备份");
  expect(document.body.textContent).toContain("重新生成备份");
  expect(document.body.textContent).not.toContain("下载 ZIP");
  expect(downloadBlob).not.toHaveBeenCalled();
});
it("cancels an unfinished transfer on navigation and ignores late completion", async () => {
  let finish!: (r: typeof result) => void;
  vi.mocked(prepareBackup).mockImplementationOnce((_account, _signal, progress) => {
    progress(1, 3);
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  await click("生成备份");
  const signal = vi.mocked(prepareBackup).mock.calls[0]![1];
  expect(document.body.textContent).toContain("1 / 3");
  await act(async () => root.render(null));
  expect(signal.aborted).toBe(true);
  await act(async () => finish(result));
  expect(downloadBlob).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});
