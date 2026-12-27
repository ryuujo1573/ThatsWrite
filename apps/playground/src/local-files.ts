import { t } from "@thatswrite/core";
// Disk snapshots are separate from CodeMirror's LF-normalized Markdown.
// A File from <input> has no authority to overwrite anything on disk.
export interface LocalFile {
  name: string;
  raw: string;
  handle?: FileSystemFileHandle;
  linkId?: string;
}

export interface FileAccessWindow extends Window {
  showOpenFilePicker?: (options: typeof pickerOptions) => Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?: (
    options: typeof pickerOptions & { suggestedName: string },
  ) => Promise<FileSystemFileHandle>;
  launchQueue?: {
    setConsumer(callback: (launch: { files?: FileSystemHandle[] }) => void): void;
  };
}

export const fileAccess = window as FileAccessWindow;
export const extensions = [".md", ".markdown", ".mdown", ".mkd"];
export const pickerOptions = {
  types: [{ description: "Markdown", accept: { "text/markdown": extensions } }],
  excludeAcceptAllOption: true,
};

export class FileProblem extends Error {}

export function checkName(name: string) {
  if (!extensions.some((ext) => name.toLowerCase().endsWith(ext))) {
    throw new FileProblem(t("请打开 Markdown 文件（{types}）。", { types: extensions.join(", ") }));
  }
}

export function describeProblem(error: unknown, fallback: string): string {
  if (error instanceof FileProblem) return error.message;
  if (error instanceof DOMException) {
    switch (error.name) {
      case "NotAllowedError":
      case "SecurityError":
        return t("未获得文件访问权限。请重新授权或下载副本。");
      case "NotFoundError":
        return t("找不到文件，可能已移动或删除。请重新选择文件。");
      case "NoModificationAllowedError":
        return t("文件正被占用，请稍后重试或另存为。");
    }
  }
  return fallback;
}

async function readRaw(file: File): Promise<string> {
  const bytes = await file.arrayBuffer();
  try {
    // Keep any BOM in the disk snapshot. Never write back replacement characters.
    const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!raw.includes("\0")) return raw;
  } catch {
    // Invalid UTF-8.
  }
  throw new FileProblem(t("文件不是有效的 UTF-8 文本，请转换编码后再打开。"));
}

export function markdownOf(raw: string) {
  return raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

export function encodeMarkdown(text: string, raw = "") {
  if (text === markdownOf(raw)) return raw;
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const eol = raw.match(/\r\n?|\n/)?.[0] ?? "\n";
  return bom + text.replaceAll("\n", eol);
}

// Cancellation only applies to system pickers. AbortError during a write
// (e.g. failing a browser safety check) must reach the error banner.
export function pickerCancelled(error: unknown): undefined {
  if (error instanceof DOMException && error.name === "AbortError") return;
  throw error;
}

export async function readMarkdown(source: FileSystemFileHandle | File): Promise<LocalFile> {
  checkName(source.name);
  const handle = "getFile" in source ? source : undefined;
  const file = "getFile" in source ? await source.getFile() : source;
  return { name: source.name, raw: await readRaw(file), handle };
}

export async function writeMarkdown(
  target: FileSystemFileHandle,
  text: string,
  original?: LocalFile,
): Promise<LocalFile> {
  checkName(target.name);
  const same =
    original?.handle && (original.handle === target || (await target.isSameEntry(original.handle)));
  const raw = encodeMarkdown(text, original?.raw);
  // The save picker confirms replacement of a different destination. If it
  // points back to our current file, Save As must still check the old snapshot.
  const expected = same ? original.raw : await readRaw(await target.getFile());
  const checkDisk = async () => {
    if ((await readRaw(await target.getFile())) !== expected) {
      throw new FileProblem(t("磁盘文件已被其他程序修改，未覆盖原文件。请另存为或下载副本。"));
    }
  };
  await checkDisk();
  const options = { keepExistingData: false, mode: "exclusive" };
  const stream = await target.createWritable(options);
  try {
    await stream.write(raw);
    // Permission prompts can take time. Recheck before committing the swap file.
    await checkDisk();
    await stream.close();
  } catch (error) {
    await stream.abort().catch(() => {});
    throw error;
  }
  if ((await readRaw(await target.getFile())) !== raw) {
    throw new FileProblem(t("保存后校验失败，草稿已保留。请检查磁盘文件或下载副本。"));
  }
  return { name: target.name, handle: target, raw, linkId: same ? original.linkId : undefined };
}

export function downloadMarkdown(name: string, text: string, original?: LocalFile) {
  const data = new Blob([encodeMarkdown(text, original?.raw)], {
    type: "text/markdown;charset=utf-8",
  });
  const url = URL.createObjectURL(data);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// The browser only exposes the drag data store synchronously during drop.
export async function droppedFile(data: DataTransfer) {
  if (data.files.length !== 1) throw new FileProblem(t("请一次拖入一个 Markdown 文件。"));
  const file = data.files[0]!;
  const item = Array.from(data.items ?? []).find((item) => item.kind === "file") as
    | (DataTransferItem & { getAsFileSystemHandle?(): Promise<FileSystemHandle | null> })
    | undefined;
  const handle = await item?.getAsFileSystemHandle?.().catch(() => null);
  if (handle?.kind === "directory") throw new FileProblem(t("请拖入文件，而非文件夹。"));
  return handle?.kind === "file" ? (handle as FileSystemFileHandle) : file;
}
