import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dirty,
  loadWorkspace,
  notesId,
  type Startup,
  type WorkDocument,
} from "./document-session.js";
import { connectDocuments, DocumentStore, type Draft } from "./document-store.js";
import type { LinkedHandle } from "./file-links.js";
import { markdownOf } from "./local-files.js";

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  sessionStorage.clear();
  history.replaceState({ other: 1 }, "", "/?doc=blank");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  history.replaceState({}, "", "/");
});

function documentOf(state: Startup, id = state.activeId): WorkDocument {
  return state.docs.find((doc) => doc.id === id)!;
}

async function persist(state: Startup) {
  const recovery = state.recovery!;
  recovery.update(state, () => {});
  await vi.waitFor(() => expect(recovery.status).toBe("ready"));
}

async function addCopy(state: Startup, id: string, raw: string) {
  const file = { name: "同名.md", raw };
  const recentId = await state.recovery!.store.remember(file);
  const saved = markdownOf(raw);
  state.docs.push({ id, title: file.name, file, recentId, text: saved, saved });
  state.activeId = id;
}

describe("recent files", () => {
  it("keeps same-named imports separate, reorders by use and only prunes history", async () => {
    const store = await connectDocuments();
    const original = { name: "重复.md", raw: "甲" };
    const a = await store.remember(original);
    const b = await store.remember({ ...original, raw: "乙" });
    expect(a).not.toBe(b);
    expect(await store.remember(original, a)).toBe(a);
    expect((await store.recents()).map((item) => item.id)).toEqual([a, b]);
    const draft = {
      id: "draft",
      updated: Date.now(),
      title: original.name,
      text: "改",
      saved: "乙",
      recentId: b,
    };
    await store.replaceDrafts([], [draft]);
    for (let i = 0; i < 19; i++) await store.remember({ name: i + ".md", raw: "" });
    const recent = await store.recents();
    expect(recent).toHaveLength(20);
    expect(recent.at(-1)?.id).toBe(a);
    expect(recent.some((item) => item.id === b)).toBe(false);
    await store.removeRecent(a);
    expect(await store.recents()).toHaveLength(19);
    await store.clearRecent();
    expect(await store.recents()).toEqual([]);
    expect(await store.drafts()).toEqual([draft]);
  });

  it("keeps the previous draft when the replacement cannot be stored", async () => {
    const store = await connectDocuments();
    const row: Draft = { id: "old", updated: 1, title: "draft", saved: "", text: "old text" };
    await store.replaceDrafts([], [row]);
    await expect(store.replaceDrafts(["old"], [{ ...row, text: "new" }])).rejects.toThrow();
    expect(await store.drafts()).toEqual([row]);
  });
});

describe("workspace recovery", () => {
  it("restores dirty copies, blank draft, empty edits, notes and the active pane", async () => {
    const startup = await loadWorkspace();
    expect(startup.notice).toBeUndefined();
    documentOf(startup).text = "空白页的草稿";
    await addCopy(startup, "a", "\uFEFF# A\r\n");
    documentOf(startup).text = "";
    await addCopy(startup, "b", "# B");
    documentOf(startup).text = "# B\n追加";
    documentOf(startup, notesId).text = "笔记";
    startup.panes = { layout: "dual", secondary: true, readOnly: true };
    await persist(startup);
    expect(history.state.other).toBe(1);
    const restored = await loadWorkspace();
    expect(restored.activeId).toBe("b");
    expect(restored.panes).toEqual(startup.panes);
    expect(documentOf(restored).text).toBe("# B\n追加");
    expect(documentOf(restored, "blank").text).toBe("空白页的草稿");
    expect(documentOf(restored, notesId).text).toBe("笔记");
    expect(documentOf(restored, "a")).toMatchObject({
      text: "",
      saved: "# A\n",
      file: { raw: "\uFEFF# A\r\n" },
    });
    expect(restored.otherDrafts).toEqual([]);
    expect(restored.recent).toHaveLength(2);
    expect(restored.docs.filter(dirty)).toHaveLength(4);
    await restored.recovery!.store.clearRecent();
    documentOf(restored).saved = documentOf(restored).text;
    restored.docs = restored.docs.filter((doc) => doc.id !== "a");
    await persist(restored);
    expect((await restored.recovery!.store.drafts()).map((row) => row.text).sort()).toEqual(
      ["空白页的草稿", "笔记"].sort(),
    );
  });

  it("opens explicit new URLs independently and leaves the other window's drafts available", async () => {
    const state = await loadWorkspace();
    documentOf(state).text = "其他窗口";
    await persist(state);
    const old = history.state;
    history.replaceState({}, "", "/?doc=mermaid");
    const next = await loadWorkspace();
    expect(next.activeId).toBe("mermaid");
    expect(documentOf(next, "blank").text).toBe("");
    expect(next.otherDrafts.map((d) => d.text)).toEqual(["其他窗口"]);
    history.replaceState(old, "", "/#open=test.md");
    const launch = await loadWorkspace();
    expect(launch.activeId).toBe("blank");
    expect(documentOf(launch).text).toBe("");
    expect(launch.otherDrafts.map((d) => d.text)).toEqual(["其他窗口"]);
  });

  it("keeps the link identity and waits for consent when read permission expires", async () => {
    const startup = await loadWorkspace();
    await addCopy(startup, "file", "原文");
    const file = documentOf(startup);
    file.file!.linkId = "original";
    await persist(startup);
    const handle = {
      name: file.title,
      queryPermission: vi.fn().mockResolvedValue("prompt"),
      requestPermission: vi.fn(),
      getFile: vi.fn(),
    } as unknown as LinkedHandle;
    vi.spyOn(DocumentStore.prototype, "recents").mockResolvedValue([
      { id: file.recentId!, handle, name: file.title, opened: 1 },
    ]);
    const restored = await loadWorkspace();
    expect(restored.grant).toEqual({ handle, id: "original" });
    expect(handle.requestPermission).not.toHaveBeenCalled();
    expect(handle.getFile).not.toHaveBeenCalled();
    expect(restored.recent).toHaveLength(1);
  });

  it("forks duplicated tabs and excludes drafts belonging to another active window", async () => {
    const state = await loadWorkspace();
    documentOf(state).text = "原窗口";
    await persist(state);
    const store = state.recovery!.store;
    const [first] = await store.drafts();
    const held = [{ name: first!.owner }];
    const locks = {
      query: async () => ({ held }),
      request: async (name: string, _options: unknown, callback: (lock: object | null) => void) =>
        callback(name === first!.owner ? null : { name }),
    };
    vi.stubGlobal("navigator", { locks });
    const fork = await loadWorkspace();
    expect(documentOf(fork).text).toBe("原窗口");
    documentOf(fork).text = "副窗口";
    await persist(fork);
    const rows = await store.drafts();
    expect(rows.map((row) => row.text).sort()).toEqual(["原窗口", "副窗口"].sort());
    expect(await fork.recovery!.available(rows)).toEqual([]);
    held.length = 0;
    expect(await fork.recovery!.available(rows)).toEqual([first]);
  });

  it("coalesces rapid edits while an earlier transaction is running and never reuses its backup key", async () => {
    const state = await loadWorkspace();
    const recovery = state.recovery!;
    const writes = vi.spyOn(recovery.store, "replaceDrafts");
    const versions = ["a", "b", "c", "d"];
    for (const text of versions) {
      documentOf(state).text = text;
      recovery.update(state, () => {});
    }
    await vi.waitFor(() => expect(recovery.status).toBe("ready"));
    expect(writes).toHaveBeenCalledTimes(2);
    const rows = await recovery.store.drafts();
    expect(rows.map((row) => row.text)).toEqual(["d"]);
    expect(rows[0]!.id).not.toBe(writes.mock.calls[0]![1][0]!.id);
    expect(documentOf(await loadWorkspace()).text).toBe("d");
  });

  it("restores the last keystroke even if pagehide interrupts a pending backup", async () => {
    const state = await loadWorkspace();
    const recovery = state.recovery!;
    await addCopy(state, "import", "# 已打开");
    documentOf(state).text = "已备份";
    await persist(state);
    vi.spyOn(recovery.store, "replaceDrafts").mockImplementationOnce(() => new Promise(() => {}));
    documentOf(state).text = "中间状态";
    recovery.update(state, () => {});
    documentOf(state).text = "最后一字";
    recovery.update(state, () => {});
    expect(recovery.status).toBe("pending");
    expect(recovery.checkpoint()).toBe(true);
    const restored = await loadWorkspace();
    expect(documentOf(restored).text).toBe("最后一字");
    await persist(restored);
    expect((await restored.recovery!.store.drafts()).map((d) => d.text)).toEqual(["最后一字"]);
    expect(sessionStorage.getItem(sessionStorage.key(0)!)).not.toContain("最后一字");
  });

  it("keeps the old backup after a failed write and lets the user retry", async () => {
    const startup = await loadWorkspace();
    const recovery = startup.recovery!;
    documentOf(startup).text = "原草稿";
    await persist(startup);
    vi.spyOn(recovery.store, "replaceDrafts").mockRejectedValueOnce(
      new DOMException("full", "QuotaExceededError"),
    );
    documentOf(startup).text = "修改后";
    recovery.update(startup, () => {});
    await vi.waitFor(() => expect(recovery.status).toBe("failed"));
    expect((await recovery.store.drafts()).map((d) => d.text)).toEqual(["原草稿"]);
    await persist(startup);
    expect(documentOf(await loadWorkspace()).text).toBe("修改后");
  });

  it("recovers the newest text while storage remains full and retries without duplicate versions", async () => {
    const state = await loadWorkspace();
    documentOf(state).text = "已备份";
    await persist(state);
    const writes = vi
      .spyOn(DocumentStore.prototype, "replaceDrafts")
      .mockRejectedValue(new DOMException("full", "QuotaExceededError"));
    documentOf(state).text = "尚未备份";
    state.recovery!.update(state, () => {});
    await vi.waitFor(() => expect(state.recovery!.status).toBe("failed"));
    expect(state.recovery!.checkpoint()).toBe(true);
    const restored = await loadWorkspace();
    expect(documentOf(restored).text).toBe("尚未备份");
    const recovery = restored.recovery!;
    recovery.update(restored, () => {});
    await vi.waitFor(() => expect(recovery.status).toBe("failed"));
    expect((await recovery.store.drafts()).map((row) => row.text)).toEqual(["已备份"]);
    writes.mockRestore();
    recovery.retry();
    await vi.waitFor(() => expect(recovery.status).toBe("ready"));
    expect((await recovery.store.drafts()).map((row) => row.text)).toEqual(["尚未备份"]);
    expect(documentOf(await loadWorkspace()).text).toBe("尚未备份");
  });

  it("does not retire a readable backup when the exit checkpoint is malformed", async () => {
    const state = await loadWorkspace();
    documentOf(state).text = "保留原稿";
    await persist(state);
    const store = state.recovery!.store;
    const [previous] = await store.drafts();
    const key = sessionStorage.key(0)!;
    const tab = JSON.parse(sessionStorage.getItem(key)!);
    const invalid = JSON.stringify({ ...tab, pending: [null], obsolete: [previous!.id] });
    sessionStorage.setItem(key, invalid);
    const startup = await loadWorkspace();
    expect(startup.notice?.error).toBe(true);
    expect(startup.recovery).toBeUndefined();
    expect(sessionStorage.getItem(key)).toBe(invalid);
    expect(await store.drafts()).toEqual([previous]);
  });

  it("does not overwrite an unreadable session or suppress the failure", async () => {
    history.replaceState({ thatsWriteTab: "bad" }, "");
    const key = "thatswrite:tab:v1:bad";
    sessionStorage.setItem(key, "{invalid");
    const startup = await loadWorkspace();
    expect(startup.notice?.error).toBe(true);
    expect(startup.recovery).toBeUndefined();
    expect(sessionStorage.getItem(key)).toBe("{invalid");
  });
});
