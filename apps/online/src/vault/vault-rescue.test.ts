// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../client/api";
import { MAX_ARCHIVE, type Entry } from "../shared/model";
import { beginVault, openVault } from "./crypto";
import { inspectVaultBackup, MAX_LOCAL_ENVELOPE, MAX_LOCAL_FILE } from "./vault-backup";
import { VaultWorkspace } from "./vault-workspace";

const owner = "b".repeat(64);
const ref = { owner, id: "13df8439-eec2-4675-85aa-76d28d66730c" };
const downloads: Blob[] = [];
const stored = vi.fn();
const entry: Entry = {
  ...ref,
  kind: "vault",
  role: "owner",
  title: "高密文档",
  updated: 123,
  version: 1,
  bytes: 1,
  trashed: false,
  starred: false,
  requests: 0,
};
beforeEach(() => {
  downloads.length = 0;
  stored.mockClear();
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  vi.stubGlobal("document", { createElement: () => ({ click: vi.fn() }) });
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    downloads.push(blob as Blob);
    return "blob:private";
  });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error()));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function createWorkspace() {
  const workspace = new VaultWorkspace(ref, null);
  const dispose = workspace.mount(stored);
  workspace.start();
  const code = workspace.snapshot().code;
  workspace.confirmBackup();
  await workspace.unlock(code, false);
  return { workspace, dispose, code };
}

describe("bounded local vault recovery", () => {
  it("recovers the 8 MB + 900 KB attachments and 200 KB text example, then re-seals the reduced copy", async () => {
    const save = vi
      .spyOn(api, "saveVault")
      .mockImplementation(async (target) => ({ ...entry, ...target }));
    const { workspace, dispose, code } = await createWorkspace();
    await workspace.attach(new File([new Uint8Array(8_000_000)], "大文件.bin"));
    await workspace.attach(new File([new Uint8Array(900_000)], "小文件.bin"));
    expect(workspace.snapshot().draft?.assets.length).toBe(2);
    const markdown = "m".repeat(200_000);
    workspace.change({ markdown });
    expect(workspace.snapshot().limit).toBe("archive");
    await workspace.save();
    await workspace.lock();
    await workspace.backup();
    expect(downloads).toHaveLength(1);
    const file = new File([downloads[0]!], "rescue.twvault");
    expect(file.size).toBeGreaterThan(MAX_ARCHIVE + 1024);
    expect(file.size).toBeLessThan(MAX_LOCAL_FILE);
    dispose();
    const result = await inspectVaultBackup(file, owner);
    if ("error" in result) throw new Error(result.error);
    expect(result.refDoc.id).not.toBe(ref.id);
    const copy = new VaultWorkspace(result.refDoc, null, result.source);
    const close = copy.mount(stored);
    await copy.unlock(code, false);
    expect(copy.snapshot().phase).toBe("backup");
    const recoveryCode = copy.snapshot().code;
    copy.confirmBackup();
    await copy.unlock(recoveryCode, false);
    expect(copy.snapshot().limit).toBe("archive");
    expect(copy.snapshot().draft?.assets.map((a) => a.name)).toEqual(["大文件.bin", "小文件.bin"]);
    expect(copy.snapshot().draft?.markdown === markdown).toBe(true);
    await copy.save();
    expect(save).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    const reduced = copy.snapshot().draft!.assets.slice(1);
    copy.change({ assets: reduced });
    expect(copy.snapshot().limit).toBe("ok");
    await copy.save();
    expect(save).toHaveBeenCalledTimes(1);
    const [target, envelope, version] = save.mock.calls[0]!;
    expect(version).toBe(0);
    expect(target).toEqual(result.refDoc);
    const restored = await openVault({ accountId: owner, documentId: target.id }, envelope, {
      recoveryCode,
    });
    expect(restored.archive.assets).toEqual(reduced);
    restored.session.lock();
    close();
  });

  it("never emits a stale backup above the local cap, and preserves the over-limit edits through lock", async () => {
    const { workspace, dispose, code } = await createWorkspace();
    const tooLarge = "你".repeat(MAX_LOCAL_ENVELOPE / 4);
    workspace.change({ markdown: tooLarge });
    expect(workspace.snapshot().limit).toBe("blocked");
    await workspace.backup();
    await workspace.save();
    await workspace.lock();
    expect(workspace.snapshot().draft).toBeNull();
    await workspace.backup();
    expect(downloads).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
    await workspace.unlock("wrong", false);
    expect(workspace.snapshot().draft).toBeNull();
    await workspace.unlock(code, false);
    expect(workspace.snapshot().draft?.markdown === tooLarge).toBe(true);
    workspace.change({ markdown: "recoverable" });
    await workspace.backup();
    expect(downloads).toHaveLength(1);
    dispose();
  });

  it("predicts actual v1 envelope size for escaped text, UTF-8, and every Base64 remainder", async () => {
    const setup = beginVault();
    const { session } = await setup.create(
      { accountId: owner, documentId: ref.id },
      setup.recoveryCode,
      {},
    );
    for (const suffix of ["", "a", "ab"]) {
      const draft = {
        title: '"密文"',
        markdown: "😀\n" + suffix,
        assets: [{ name: "a", dataBase64: "AA==" }],
      };
      const bytes = new TextEncoder().encode(JSON.stringify(draft)).byteLength;
      expect(session.envelopeBytes(bytes)).toBe((await session.seal(draft)).length);
    }
    session.lock();
  });
});
