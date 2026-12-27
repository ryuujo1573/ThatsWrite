// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { migrateToDrive } from "./migrate";
import { DriveError, type DriveDestination, type MigrationFile } from "./types";

function source(path: string, bytes = new Blob(["# 说明\n![x](assets/logo.png)"])) {
  return {
    path,
    version: "v1",
    read: vi.fn(async () => bytes),
    currentVersion: vi.fn(async () => "v1"),
  } satisfies MigrationFile;
}

function setup() {
  const createFolder = vi.fn(async (name: string, parent?: string) => ({
    name,
    id: (parent ?? "root") + "/" + name,
    version: "1",
  }));
  const createFile = vi.fn(async (name: string, _data: Blob, parent: string) => ({
    name,
    id: parent + "/" + name,
    version: "1",
  }));
  const verify = vi.fn(async () => {});
  const destination = vi.fn((signal = new AbortController().signal): DriveDestination => ({
    createFolder,
    createFile,
    verify,
    signal,
  }));
  return { destination, createFolder, createFile, verify };
}

const folderName = "新导出";

describe("migrateToDrive", () => {
  it("keeps Markdown, nested assets and opaque archives byte-for-byte and reports verified paths", async () => {
    const drive = setup();
    const archive = new Blob([new Uint8Array([0, 255, 1, 0, 254])]);
    const files = [
      source("a/说明.md"),
      source("a/assets/logo.png", new Blob(["png"])),
      source("a/assets/another.png", new Blob(["png2"])),
      source("b/说明.md"),
      source("sealed.zip", archive),
    ];
    const onProgress = vi.fn();
    const result = await migrateToDrive(drive, { folderName, files, onProgress });
    expect(result).toEqual({
      folderId: "root/新导出",
      files: files.map(({ path }) => ({ path, id: "root/新导出/" + path })),
    });
    expect(drive.createFolder.mock.calls).toEqual([
      [folderName],
      ["a", "root/新导出"],
      ["assets", "root/新导出/a"],
      ["b", "root/新导出"],
    ]);
    expect(drive.createFile.mock.calls[4]?.[1]).toBe(archive);
    expect(await drive.createFile.mock.calls[0]?.[1].text()).toBe("# 说明\n![x](assets/logo.png)");
    expect(onProgress.mock.calls).toEqual(
      files.map(({ path }, index) => [{ completed: index + 1, total: 5, path }]),
    );
    expect(drive.verify).toHaveBeenCalledOnce();
  });

  it.each(["../secret", "/abs", "a\\b", "./x", "a//x", "x/", "a/\0", "x/\u202e"])(
    "rejects invalid path %j before any operations",
    async (path) => {
      const drive = setup();
      await expect(
        migrateToDrive(drive, { folderName, files: [source(path)] }),
      ).rejects.toMatchObject({ code: "invalid" });
      expect(drive.destination).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["logo", "logo"],
    ["a/logo", "A/logo"],
    ["a", "a/logo"],
    ["a/logo", "a"],
    ["é.md", "e\u0301.md"],
  ])("rejects ambiguous paths %s and %s without renaming", async (a, b) => {
    const drive = setup();
    await expect(
      migrateToDrive(drive, { folderName, files: [source(a), source(b)] }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(drive.destination).not.toHaveBeenCalled();
  });
  it("does not create a root if a later source revision is already stale", async () => {
    const drive = setup();
    const stale = source("b.md");
    stale.currentVersion.mockResolvedValue("v2");
    await expect(
      migrateToDrive(drive, { folderName, files: [source("a.md"), stale] }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(drive.createFolder).not.toHaveBeenCalled();
  });

  it.each([2, 3, 4])("detects concurrent source changes at check %i", async (change) => {
    const drive = setup();
    const file = source("a.md");
    let count = 0;
    file.currentVersion.mockImplementation(async () => (++count >= change ? "v2" : "v1"));
    await expect(
      migrateToDrive(drive, { folderName, files: [file, source("b.md")] }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(drive.createFile).toHaveBeenCalledTimes(change === 2 ? 0 : change === 3 ? 1 : 2);
  });

  it("cancels after a completed file, skips further source reads and performs no cleanup writes", async () => {
    const drive = setup();
    const controller = new AbortController();
    const next = source("next.md");
    await expect(
      migrateToDrive(drive, {
        folderName,
        files: [source("a.md"), next],
        signal: controller.signal,
        onProgress: () => controller.abort(),
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(next.read).not.toHaveBeenCalled();
    expect(drive.createFile).toHaveBeenCalledOnce();
    expect(drive.destination).toHaveBeenCalledWith(controller.signal);
  });

  it("does not count unverified writes or accept an invalidated destination", async () => {
    const drive = setup();
    const onProgress = vi.fn();
    const options = { folderName, files: [source("a.md")], onProgress };
    drive.createFile.mockRejectedValueOnce(new DriveError("verification"));
    await expect(migrateToDrive(drive, options)).rejects.toMatchObject({ code: "verification" });
    expect(onProgress).not.toHaveBeenCalled();
    drive.verify.mockRejectedValueOnce(new DriveError("conflict"));
    await expect(migrateToDrive(drive, options)).rejects.toMatchObject({ code: "conflict" });
  });
});
