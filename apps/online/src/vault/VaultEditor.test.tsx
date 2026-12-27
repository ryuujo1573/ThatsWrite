import { webcrypto } from "node:crypto";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../client/api";
import { MAX_MARKDOWN, type ArchiveData, type Entry, type User } from "../shared/model";
import { beginVault, openVault } from "./crypto";
import { VaultEditor } from "./VaultEditor";
import { VaultRestore } from "./VaultRestore";
import * as passkeys from "./passkey";
import { MAX_LOCAL_FILE } from "./vault-backup";
import { VaultWorkspace } from "./vault-workspace";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const refDoc = { owner: "owner", id: "new-id" };
const ctx = { accountId: refDoc.owner, documentId: refDoc.id };
const entry: Entry = {
  ...refDoc,
  kind: "vault",
  title: "私密文档",
  version: 4,
  updated: 1000,
  bytes: 500,
  role: "owner",
  requests: 0,
  trashed: false,
  starred: false,
};
const body = "# 隐私 ![test](https://invalid.example/pixel)";
const contents = { title: "仅限本地", markdown: body, assets: [] };
let host: HTMLElement;
let root: Root;
let onClose: ReturnType<typeof vi.fn<() => void>>;
let onStored: ReturnType<typeof vi.fn<(entry: Entry) => void>>;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(window, "confirm").mockReturnValue(false);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error()));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  onClose = vi.fn();
  onStored = vi.fn();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function render(initial: ArchiveData | null = null, doc = refDoc) {
  act(() =>
    root.render(
      <StrictMode>
        <VaultEditor refDoc={doc} initial={initial} onClose={onClose} onStored={onStored} />
      </StrictMode>,
    ),
  );
}
function button(label: string) {
  const found = [...host.querySelectorAll("button")].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent) === label,
  );
  if (!found) throw new Error("Missing button " + label);
  return found;
}
function click(label: string) {
  act(() => button(label).click());
}
const field = (selector: string) =>
  host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
function enter(selector: string, value: string) {
  const input = field(selector);
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function eventually(check: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  expect(check()).toBe(true);
}
async function setup() {
  render();
  click("生成离线恢复码");
  const code = host.querySelector("code")!.textContent!;
  click("我已离线备份，继续");
  expect(host.textContent).not.toContain(code);
  enter("#ov-code", code);
  click("确认并开始编辑");
  await eventually(() => !!field("textarea"));
  enter(".ov-title", contents.title);
  enter("textarea", contents.markdown);
  return code;
}

async function existing(archive: Record<string, unknown> = contents) {
  const setup = beginVault();
  const code = setup.recoveryCode;
  const { envelope, session } = await setup.create(ctx, code, archive);
  session.lock();
  return { initial: { ...entry, envelope }, code };
}

describe("VaultEditor", () => {
  it("requires the actual backup, hides abandoned setup and refuses wrong recovery codes", async () => {
    render();
    click("生成离线恢复码");
    const first = host.querySelector("code")!.textContent!;
    act(() => window.dispatchEvent(new Event("pagehide")));
    expect(host.textContent).not.toContain(first);
    click("生成离线恢复码");
    expect(host.querySelector("code")!.textContent).not.toEqual(first);
    click("我已离线备份，继续");
    enter("#ov-code", first);
    click("确认并开始编辑");
    await eventually(() => !!host.querySelector('[role="alert"]'));
    expect(field("#ov-code").value).toBe("");
    expect(field("textarea")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("creates atomically at version zero, preserves edits made during upload, then saves at the returned version", async () => {
    const pending = deferred<Entry>();
    const save = vi
      .spyOn(api, "saveVault")
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue({ ...entry, version: 5 });
    const code = await setup();
    expect(host.querySelector("img")).toBeNull();
    click("保存");
    await eventually(() => save.mock.calls.length === 1);
    expect(button("保存").disabled).toBe(true);
    const [ref, envelope, version] = save.mock.calls[0]!;
    expect(ref).toEqual(refDoc);
    expect(version).toBe(0);
    for (const secret of [body, contents.title, code]) expect(envelope).not.toContain(secret);
    expect((await openVault(ctx, envelope, { recoveryCode: code })).archive).toEqual(contents);
    enter("textarea", "second");
    await act(async () => pending.resolve(entry));
    expect(onStored).toHaveBeenCalledWith(entry);
    expect(host.textContent).toContain("未保存");
    click("保存");
    await eventually(() => onStored.mock.calls.length === 2);
    expect(save.mock.calls[1]![2]).toBe(4);
    expect(field("textarea").value).toBe("second");
    expect(host.textContent).toContain("已保存");
    expect(fetch).not.toHaveBeenCalled();
    expect(location.href).not.toContain(code);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it("opens existing content, preserves dirty edits through visibility lock and warns on close", async () => {
    const { initial, code } = await existing();
    render(initial);
    expect(field("textarea")).toBeNull();
    enter("#ov-code", code);
    click("用恢复码解锁");
    await eventually(() => !!field("textarea"));
    expect(field("textarea").value).toBe(body);
    enter("textarea", "edited");
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(field("textarea")).toBeNull();
    expect(host.textContent).not.toContain(contents.title);
    await eventually(() => !!field("#ov-code"));
    click("返回文档库");
    expect(onClose).not.toHaveBeenCalled();
    const oldURL = location.href;
    history.replaceState(null, "", "#/library");
    const newURL = location.href;
    window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL, newURL }));
    expect(location.href).toBe(oldURL);
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    enter("#ov-code", code);
    click("用恢复码解锁");
    await eventually(() => !!field("textarea"));
    expect(field("textarea").value).toBe("edited");
    vi.mocked(window.confirm).mockReturnValue(true);
    click("返回文档库");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the same encrypted draft through network failure, conflict, manual lock and retry", async () => {
    const save = vi
      .spyOn(api, "saveVault")
      .mockRejectedValueOnce(new Error("raw secret"))
      .mockRejectedValueOnce(new ApiError(409, "conflict", "raw secret"))
      .mockResolvedValue(entry);
    const code = await setup();
    click("保存");
    await eventually(() => !!host.querySelector('[role="alert"]'));
    expect(host.textContent).not.toContain("raw secret");
    click("保存");
    await eventually(() => host.textContent!.includes("其他版本"));
    expect(onStored).not.toHaveBeenCalled();
    click("锁定");
    await eventually(() => !!field("#ov-code"));
    enter("#ov-code", code);
    click("用恢复码解锁");
    await eventually(() => !!field("textarea"));
    expect(field("textarea").value).toBe(body);
    click("保存");
    await eventually(() => onStored.mock.calls.length === 1);
    expect(save.mock.calls.map((call) => call[2])).toEqual([0, 0, 0]);
    expect(new Set(save.mock.calls.map((call) => call[1])).size).toBe(1);
  });

  it("only exports ciphertext and permits deliberate local attachment extraction", async () => {
    const code = await setup();
    const urls = vi.fn().mockReturnValue("blob:local");
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = urls;
        static revokeObjectURL = vi.fn();
      },
    );
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const file = new File(["abc"], "secret.txt");
    const input = field('input[type="file"]');
    Object.defineProperty(input, "files", { value: [file] });
    act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
    await eventually(() => host.textContent!.includes("secret.txt"));
    click("下载密文备份");
    await eventually(() => urls.mock.calls.length === 1);
    const backup = JSON.parse(await urls.mock.calls[0]![0].text());
    expect(Object.keys(backup)).toEqual(["accountId", "documentId", "envelope"]);
    expect(backup).toMatchObject(ctx);
    expect(backup.envelope).not.toContain("secret.txt");
    const opened = await openVault(ctx, backup.envelope, { recoveryCode: code });
    expect(opened.archive.assets).toEqual([{ name: "secret.txt", dataBase64: "YWJj" }]);
    click("取出 secret.txt");
    expect(urls).toHaveBeenCalledTimes(1);
    vi.mocked(window.confirm).mockReturnValue(true);
    click("取出 secret.txt");
    expect(await urls.mock.calls[1]![0].text()).toBe("abc");
    click("移除 secret.txt");
    expect(host.textContent).toContain("暂无附件");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses other accounts and unsupported authenticated payloads", async () => {
    const { initial, code } = await existing({ ...contents, unrecognized: true });
    render(initial);
    enter("#ov-code", code);
    click("用恢复码解锁");
    await eventually(() => !!host.querySelector('[role="alert"]'));
    expect(field("textarea")).toBeNull();
    render(initial, { ...refDoc, owner: "someone-else" });
    expect(field("#ov-code")).toBeNull();
    expect(host.textContent).toContain("无法打开");
  });

  it("locks on inactivity and ignores completion of an upload for a disposed document", async () => {
    const pending = deferred<Entry>();
    const save = vi.spyOn(api, "saveVault").mockReturnValue(pending.promise);
    await setup();
    click("保存");
    await eventually(() => save.mock.calls.length === 1);
    vi.useFakeTimers();
    act(() => document.dispatchEvent(new Event("pointerdown")));
    await act(async () => vi.advanceTimersByTimeAsync(300000));
    expect(field("textarea")).toBeNull();
    expect(field("#ov-code")).toBeTruthy();
    render(null, { ...refDoc, id: "other" });
    await act(async () => pending.resolve(entry));
    expect(onStored).not.toHaveBeenCalled();
    expect(host.textContent).toContain("新建私密文档");
  });

  it("cancels late attachment reads without dropping the previous edits", async () => {
    const workspace = new VaultWorkspace(refDoc, null);
    const dispose = workspace.mount(onStored);
    workspace.start();
    const code = workspace.snapshot().code;
    workspace.confirmBackup();
    await workspace.unlock(code, false);
    workspace.change({ markdown: body });
    const pending = deferred<ArrayBuffer>();
    const file = new File(["x"], "x");
    vi.spyOn(file, "arrayBuffer").mockReturnValue(pending.promise);
    const attaching = workspace.attach(file);
    await workspace.lock();
    pending.resolve(new Uint8Array([1]).buffer);
    await attaching;
    expect(workspace.snapshot().error).toContain("重新添加");
    await workspace.unlock(code, false);
    expect(workspace.snapshot().draft).toMatchObject({ markdown: body, assets: [] });
    dispose();
  });

  it("requires authentication to recover from failed local sealing and never exports stale ciphertext", async () => {
    const code = await setup();
    const urls = vi.fn();
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = urls;
        static revokeObjectURL = vi.fn();
      },
    );
    vi.spyOn(crypto.subtle, "encrypt").mockRejectedValueOnce(new Error("Failure"));
    click("锁定");
    await eventually(() => !!field("#ov-code"));
    expect(host.textContent).toContain("本次加密失败");
    expect(field("textarea")).toBeNull();
    click("下载密文备份");
    await eventually(() => host.textContent!.includes("备份失败"));
    expect(urls).not.toHaveBeenCalled();
    enter("#ov-code", "wrong");
    click("用恢复码解锁");
    await eventually(() => host.textContent!.includes("无法解锁"));
    expect(field("textarea")).toBeNull();
    enter("#ov-code", code);
    click("用恢复码解锁");
    await eventually(() => !!field("textarea"));
    expect(field("textarea").value).toBe(body);
    expect(host.textContent).toContain("未保存");
  });

  it("keeps the in-memory draft when the service returns another document or a stale version", async () => {
    const { initial, code } = await existing();
    const save = vi
      .spyOn(api, "saveVault")
      .mockResolvedValueOnce({ ...entry, id: "other", version: 5 })
      .mockResolvedValue(entry);
    const workspace = new VaultWorkspace(refDoc, initial);
    const dispose = workspace.mount(onStored);
    await workspace.unlock(code, false);
    workspace.change({ title: "changed" });
    await workspace.save();
    await workspace.save();
    expect(save.mock.calls.map((call) => call[2])).toEqual([4, 4]);
    expect(workspace.snapshot()).toMatchObject({
      dirty: true,
      version: 4,
      draft: { title: "changed" },
    });
    expect(onStored).not.toHaveBeenCalled();
    dispose();
  });
});

const user: User = { id: "a".repeat(64), name: "Owner", plan: "free" };
const original = { accountId: user.id, documentId: "c8335328-08c4-4c57-81d2-59c18e350bf6" };
const sourceDraft = { ...contents, assets: [{ name: "私密素材.txt", dataBase64: "YWJj" }] };
function backupFile(data: unknown) {
  return new File([JSON.stringify(data)], "Drive 下载 (1).twvault", {
    type: "application/octet-stream",
  });
}
async function sourceFile(archive: Record<string, unknown> = sourceDraft, useKey = false) {
  const setup = beginVault();
  const code = setup.recoveryCode;
  const { session, envelope } = await setup.create(original, code, archive, useKey);
  session.lock();
  return { code, envelope, file: backupFile({ ...original, envelope }) };
}
function restore(file: File, account = user) {
  act(() =>
    root.render(
      <StrictMode>
        <VaultRestore file={file} user={account} onClose={onClose} onStored={onStored} />
      </StrictMode>,
    ),
  );
}
async function unlockSource(file: File, code: string) {
  restore(file);
  await eventually(() => !!field("#ov-code"));
  enter("#ov-code", code);
  click("用恢复码解锁");
}
async function newCode() {
  await eventually(() => !!host.querySelector("code"));
  const next = host.querySelector("code")!.textContent!;
  click("我已离线备份，继续");
  return next;
}

describe("VaultRestore", () => {
  it("recovers an exported 1,000,001-byte Markdown draft locally, then creates a fresh copy only after trimming and saving", async () => {
    const urls = vi.fn().mockReturnValue("blob:local");
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = urls;
        static revokeObjectURL = vi.fn();
      },
    );
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const save = vi
      .spyOn(api, "saveVault")
      .mockImplementation(async (ref) => ({ ...entry, ...ref }));
    render(null, { owner: user.id, id: original.documentId });
    click("生成离线恢复码");
    const code = host.querySelector("code")!.textContent!;
    click("我已离线备份，继续");
    enter("#ov-code", code);
    click("确认并开始编辑");
    await eventually(() => !!field("textarea"));
    const large = "x".repeat(MAX_MARKDOWN + 1);
    enter("textarea", large);
    expect(button("保存").disabled).toBe(true);
    expect(host.textContent).toContain("正文超过云端");
    click("下载密文备份");
    await eventually(() => urls.mock.calls.length === 1);
    expect(host.textContent).toContain("保持本页打开");
    const backup = new File([urls.mock.calls[0]![0]], "large.twvault");
    const picker = field('[aria-label="核对下载的备份"]');
    const select = (file: File) => {
      Object.defineProperty(picker, "files", { configurable: true, value: [file] });
      act(() => picker.dispatchEvent(new Event("change", { bubbles: true })));
    };
    select(backupFile({}));
    await eventually(() => host.textContent!.includes("不符"));
    select(backup);
    await eventually(() => host.textContent!.includes("文件与当前密文一致"));
    expect(host.textContent).toContain("未保存");
    enter("textarea", "different");
    expect(host.textContent).not.toContain("文件与当前密文一致");
    await unlockSource(backup, code);
    const next = await newCode();
    enter("#ov-code", next);
    click("确认并在本机打开");
    await eventually(() => !!field("textarea"));
    expect(field("textarea").value === large).toBe(true);
    expect(button("保存").disabled).toBe(true);
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true })));
    expect(save).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    enter("textarea", "中" + "x".repeat(MAX_MARKDOWN - 2));
    expect(button("保存").disabled).toBe(true);
    const reduced = "中" + "x".repeat(MAX_MARKDOWN - 3);
    enter("textarea", reduced);
    expect(button("保存").disabled).toBe(false);
    expect(save).not.toHaveBeenCalled();
    click("保存");
    await eventually(() => onStored.mock.calls.length === 1);
    const [ref, envelope, version] = save.mock.calls[0]!;
    expect(ref.id).not.toBe(original.documentId);
    expect(version).toBe(0);
    const opened = await openVault({ ...original, documentId: ref.id }, envelope, {
      recoveryCode: next,
    });
    expect(opened.archive.markdown === reduced).toBe(true);
    opened.session.lock();
  });

  it("stops on file read failures or an ID collision without attempting a write", async () => {
    const { file } = await sourceFile();
    const broken = backupFile({});
    vi.spyOn(broken, "arrayBuffer").mockRejectedValue(new Error("private path"));
    restore(broken);
    await eventually(() => host.textContent!.includes("无法读取文件"));
    expect(host.textContent).not.toContain("private path");
    vi.spyOn(crypto, "randomUUID").mockReturnValue(
      original.documentId as ReturnType<Crypto["randomUUID"]>,
    );
    restore(file);
    await eventually(() => host.textContent!.includes("无法识别备份"));
    expect(field("#ov-code")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(onStored).not.toHaveBeenCalled();
  });

  it("locally validates a downloaded backup, creates only a freshly sealed copy and stays open", async () => {
    const { file, code, envelope } = await sourceFile();
    const save = vi.spyOn(api, "saveVault").mockImplementation(async (ref, _envelope, version) => ({
      ...entry,
      ...ref,
      version: version + 1,
    }));
    await unlockSource(file, code);
    const next = await newCode();
    expect(next).not.toBe(code);
    expect(field("textarea")).toBeNull();
    expect(host.textContent).not.toContain(contents.title);
    expect(host.textContent).not.toContain(next);
    enter("#ov-code", code);
    click("确认并创建私密副本");
    await eventually(() => !!host.querySelector('[role="alert"]'));
    expect(save).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    enter("#ov-code", next);
    click("确认并创建私密副本");
    await eventually(() => onStored.mock.calls.length === 1);
    expect(save).toHaveBeenCalledTimes(1);
    const [target, ciphertext, version] = save.mock.calls[0]!;
    expect(target.owner).toBe(user.id);
    expect(target.id).not.toBe(original.documentId);
    expect(target.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(version).toBe(0);
    expect(ciphertext).not.toBe(envelope);
    for (const secret of [
      code,
      next,
      contents.title,
      contents.markdown,
      "私密素材.txt",
      original.documentId,
    ]) {
      expect(JSON.stringify(save.mock.calls[0])).not.toContain(secret);
    }
    const context = { accountId: user.id, documentId: target.id };
    expect((await openVault(context, ciphertext, { recoveryCode: next })).archive).toEqual(
      sourceDraft,
    );
    await expect(openVault(context, ciphertext, { recoveryCode: code })).rejects.toMatchObject({
      code: "AUTH_FAILED",
    });
    await expect(openVault(original, ciphertext, { recoveryCode: next })).rejects.toMatchObject({
      code: "AUTH_FAILED",
    });
    expect((await openVault(original, envelope, { recoveryCode: code })).archive).toEqual(
      sourceDraft,
    );
    expect(field("textarea").value).toBe(contents.markdown);
    expect(field(".ov-title").value).toBe(contents.title);
    expect(onClose).not.toHaveBeenCalled();
    click("附件 1");
    expect(host.textContent).toContain("私密素材.txt");
    click("锁定");
    await eventually(() => !!field("#ov-code"));
    enter("#ov-code", next);
    click("用恢复码解锁");
    await eventually(() => !!field("textarea"));
    enter("textarea", "edited copy");
    click("保存");
    await eventually(() => onStored.mock.calls.length === 2);
    expect(save.mock.calls[1]![0]).toEqual(target);
    expect(save.mock.calls[1]![2]).toBe(1);
    click("返回文档库");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("refuses oversize input before reading and rejects invalid UTF-8, duplicate or extra fields and foreign accounts", async () => {
    const { file, envelope } = await sourceFile();
    const big = backupFile({});
    Object.defineProperty(big, "size", { value: MAX_LOCAL_FILE + 1 });
    const read = vi.spyOn(big, "arrayBuffer");
    const duplicate = (await file.text()).replace(
      '{"accountId"',
      '{"accountId":"duplicate","accountId"',
    );
    for (const invalid of [
      big,
      new File([], "empty.twvault"),
      new File([new Uint8Array([255])], "bad.twvault"),
      new File([duplicate], "duplicate.twvault"),
      new File([await file.text()], "wrong.json"),
      backupFile({ ...original, envelope, more: true }),
      backupFile({ ...original, envelope, documentId: "../unsafe" }),
      backupFile({ ...original, envelope, accountId: "b".repeat(64) }),
      backupFile({ ...original, envelope: "{}" }),
    ]) {
      restore(invalid);
      await eventually(() => !!host.querySelector('[role="alert"]'));
      expect(field("#ov-code")).toBeNull();
      expect(field("textarea")).toBeNull();
    }
    expect(read).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("authenticates the original context and rejects malformed decrypted business data before creating a copy", async () => {
    const source = await sourceFile();
    await unlockSource(
      backupFile({ ...original, envelope: source.envelope, documentId: crypto.randomUUID() }),
      source.code,
    );
    await eventually(() => host.textContent!.includes("无法解锁"));
    for (const archive of [
      { ...sourceDraft, extra: "unknown" },
      { ...sourceDraft, title: 23 },
      { ...sourceDraft, assets: [{ name: "../unsafe", dataBase64: "YWJj" }] },
      { ...sourceDraft, assets: [{ name: "asset", dataBase64: "!!!!" }] },
      { ...sourceDraft, assets: [{ name: "asset", dataBase64: "YQ==", extra: 1 }] },
    ]) {
      const { file, code } = await sourceFile(archive);
      await unlockSource(file, code);
      await eventually(() => !!host.querySelector('[role="alert"]'));
      expect(host.querySelector("code")).toBeNull();
      expect(field("textarea")).toBeNull();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("discards a slow read after changing files or accounts and forgets pending plaintext on page hide", async () => {
    const { file, code } = await sourceFile();
    const slow = backupFile({});
    const pending = deferred<ArrayBuffer>();
    vi.spyOn(slow, "arrayBuffer").mockReturnValue(pending.promise);
    restore(slow);
    await eventually(() => vi.mocked(slow.arrayBuffer).mock.calls.length > 0);
    await unlockSource(file, code);
    await eventually(() => !!host.querySelector("code"));
    await act(async () => pending.resolve(new ArrayBuffer(0)));
    expect(host.querySelector("code")).not.toBeNull();
    act(() => window.dispatchEvent(new Event("pagehide")));
    expect(host.querySelector("code")).toBeNull();
    expect(host.textContent).toContain("解锁原始备份");
    restore(file, { ...user, id: "b".repeat(64) });
    await eventually(() => host.textContent!.includes("其他账号"));
    expect(field("#ov-code")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("accepts an original PRF key but does not carry it into the new recovery-only copy", async () => {
    const key = await crypto.subtle.importKey("raw", new Uint8Array(32).fill(7), "HKDF", false, [
      "deriveKey",
    ]);
    vi.spyOn(passkeys, "canTryPasskey").mockReturnValue(true);
    vi.spyOn(passkeys, "enrollPasskey").mockResolvedValue({ id: new Uint8Array([1]), key });
    const read = vi.spyOn(passkeys, "readPasskey").mockResolvedValue(key);
    const { file } = await sourceFile(sourceDraft, true);
    const save = vi
      .spyOn(api, "saveVault")
      .mockImplementation(async (ref) => ({ ...entry, ...ref }));
    restore(file);
    await eventually(() => !!field("#ov-code"));
    click("使用通行密钥解锁");
    const next = await newCode();
    expect(read).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    enter("#ov-code", next);
    click("确认并创建私密副本");
    await eventually(() => onStored.mock.calls.length === 1);
    expect(JSON.parse(save.mock.calls[0]![1]).passkey).toBeNull();
    expect(field("textarea").value).toBe(contents.markdown);
  });

  it("keeps a failed upload local, retries at version zero and never switches to the original ID", async () => {
    const { file, code } = await sourceFile();
    const save = vi
      .spyOn(api, "saveVault")
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new ApiError(409, "conflict", "ignored"));
    await unlockSource(file, code);
    const next = await newCode();
    enter("#ov-code", next);
    click("确认并创建私密副本");
    await eventually(() => host.textContent!.includes("未能确认保存结果"));
    expect(field("textarea").value).toBe(contents.markdown);
    click("保存");
    await eventually(() => host.textContent!.includes("其他版本"));
    expect(save.mock.calls[0]).toEqual(save.mock.calls[1]);
    expect(save.mock.calls[0]![0].id).not.toBe(original.documentId);
    expect(save.mock.calls[0]![2]).toBe(0);
    expect(onStored).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
