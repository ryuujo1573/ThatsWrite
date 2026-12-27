import { copyCodeText, getLocale, t } from "@thatswrite/core";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
  dirty,
  draftDocument,
  localizeSample,
  notesId,
  readRecent,
  sampleDoc,
  type BackupState,
  type PaneState,
  type Startup,
  type WorkDocument,
} from "./document-session.js";
import { newId, type Draft, type RecentFile } from "./document-store.js";
import {
  describeProblem,
  downloadMarkdown,
  droppedFile,
  fileAccess,
  FileProblem,
  markdownOf,
  pickerCancelled,
  pickerOptions,
  readMarkdown,
  writeMarkdown,
  type LocalFile,
} from "./local-files.js";
import { fileLink, localLink, parseOpenRequest, pathId, type LinkedHandle } from "./file-links.js";

type FileDialog =
  | { kind: "menu"; section?: "recent" | "drafts" }
  | { kind: "pick" }
  | { kind: "path"; path: string; name: string; id?: string }
  | { kind: "grant"; handle: LinkedHandle; id?: string };

async function findOpen(docs: WorkDocument[], handle: FileSystemFileHandle) {
  for (const doc of docs) {
    const other = doc.file?.handle;
    if (other && (other === handle || (await handle.isSameEntry(other)))) return doc;
  }
}

export function useDocuments(
  initial: Startup,
  { layout, secondary: side, readOnly }: PaneState,
  onActivate: (notes: boolean) => void,
) {
  const notes = layout === "dual" && side;
  const { recovery } = initial;
  const [docs, setDocs] = useState(initial.docs);
  const locale = getLocale();
  const previousLocale = useRef(locale);
  useLayoutEffect(() => {
    if (previousLocale.current !== locale) {
      previousLocale.current = locale;
      setDocs((open) => open.map(localizeSample));
    }
  }, [locale]);
  const [activeId, setActiveId] = useState(initial.activeId);
  const [recent, setRecent] = useState(initial.recent);
  const [otherDrafts, setOtherDrafts] = useState(initial.otherDrafts);
  const [backup, setBackup] = useState<BackupState>(recovery ? "ready" : "failed");
  const [historyError, setHistoryError] = useState(false);
  const primary = docs.find((doc) => doc.id === activeId)!;
  const secondary = docs.find((doc) => doc.id === notesId)!;
  const current = notes ? secondary : primary;
  const suggestedName =
    current.file?.name ?? (current.sample?.id === "blank" ? t("未命名") : current.title) + ".md";
  const canWrite = Boolean(current.file?.handle || fileAccess.showSaveFilePicker);
  const [dialog, setDialog] = useState<FileDialog | null>(() => {
    if (initial.grant) return { kind: "grant", ...initial.grant };
    const section = new URLSearchParams(location.search).get("library");
    return section === "recent" || section === "drafts" ? { kind: "menu", section } : null;
  });
  useEffect(() => {
    // Manifest shortcuts are launch actions, not persistent view preferences.
    const url = new URL(location.href);
    if (url.searchParams.has("library")) {
      url.searchParams.delete("library");
      history.replaceState(history.state, "", url);
    }
  }, []);
  const [notice, setNotice] = useState(initial.notice);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const nextId = () => "local-" + newId();

  useLayoutEffect(() => {
    recovery?.update({ docs, activeId, panes: { layout, secondary: side, readOnly } }, setBackup);
  }, [docs, activeId, layout, side, readOnly, recovery]);

  function patch(id: string, change: Partial<WorkDocument>) {
    setDocs((prev) => prev.map((doc) => (doc.id === id ? { ...doc, ...change } : doc)));
  }

  function select(id: string) {
    if (id !== notesId) setActiveId(id);
    onActivate(id === notesId);
    setDialog(null);
    setNotice(undefined);
  }

  function create() {
    const id = nextId();
    setDocs((prev) => [...prev, { id, title: t("未命名"), text: "", saved: "" }]);
    select(id);
  }

  function close() {
    if (current.sample || notes || busy) return;
    if (
      dirty(current) &&
      !window.confirm(t("放弃「{name}」尚未保存的修改？", { name: current.title }))
    )
      return;
    setDocs((prev) => prev.filter((doc) => doc.id !== current.id));
    select(docs.find((doc) => doc.sample?.id === "blank")!.id);
  }

  async function perform(task: () => Promise<void>, failure: string) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      await task();
    } catch (error) {
      const text = describeProblem(error, failure);
      if (text) setNotice({ text, error: true });
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  // Recording history is independent of the user's actual open/save. A quota
  // or serialization error must never make a successful disk write look failed.
  async function remember(file: LocalFile, knownCopyId?: string) {
    if (!recovery) return;
    try {
      const id = await recovery.store.remember(file, knownCopyId);
      setRecent(await recovery.store.recents());
      setHistoryError(false);
      return id;
    } catch {
      setHistoryError(true);
    }
  }

  useEffect(() => {
    if (!recovery || dialog?.kind !== "menu") return;
    let ignore = false;
    void Promise.all([
      recovery.store.recents(),
      recovery.store.drafts().then((rows) => recovery.available(rows)),
    ]).then(
      ([items, drafts]) => {
        if (ignore) return;
        setRecent(items);
        setOtherDrafts(drafts);
      },
      () => {
        if (!ignore) setHistoryError(true);
      },
    );
    return () => {
      ignore = true;
    };
  }, [dialog, recovery]);

  async function open(
    source: FileSystemFileHandle | File,
    linkId?: string,
    binding?: Extract<FileDialog, { kind: "path" }>,
  ) {
    if (binding && source.name.normalize() !== binding.name.normalize()) {
      throw new FileProblem(t("文件名与链接不一致，请选择「{name}」。", { name: binding.name }));
    }
    const file = await readMarkdown(source);
    if (binding?.id && file.handle) {
      // add(), never put(): an existing association in another tab wins.
      await fileLink(binding.id, file.handle);
      linkId = binding.id;
    }
    await showFile({ ...file, linkId });
    if (binding && !linkId)
      setNotice({ text: t("文件已打开。此浏览器无法记住关联，下次请重新选择。") });
  }

  async function showFile(file: LocalFile, knownCopyId?: string) {
    const existing = file.handle
      ? await findOpen(docs, file.handle)
      : knownCopyId && docs.find((doc) => doc.recentId === knownCopyId);
    const recentId = await remember(file, knownCopyId);
    if (existing) {
      patch(existing.id, {
        recentId: recentId ?? existing.recentId,
        ...(file.linkId ? { file: { ...existing.file!, linkId: file.linkId } } : {}),
      });
      select(existing.id);
      setNotice({ text: t("已切回打开的「{name}」，保留当前草稿。", { name: existing.title }) });
      return;
    }
    const text = markdownOf(file.raw);
    const id = nextId();
    setDocs((prev) => [
      ...prev,
      {
        id,
        title: file.name,
        text,
        saved: text,
        file,
        recentId,
      },
    ]);
    select(id);
  }

  function reopen(item: RecentFile) {
    void perform(async () => {
      if (
        item.handle?.requestPermission &&
        (await item.handle.requestPermission({ mode: "read" })) !== "granted"
      ) {
        throw new FileProblem(t("读取权限未获批准，文件记录已保留。"));
      }
      await showFile(await readRecent(item), item.id);
    }, t("无法重新打开文件，请重新选择。"));
  }

  function forgetRecent(item?: RecentFile) {
    if (!recovery || working.current) return;
    if (
      !item &&
      !window.confirm(
        t("清空最近打开的文件记录和导入副本？未保存的草稿、快捷链接和磁盘文件会保留。"),
      )
    )
      return;
    void perform(async () => {
      if (item) await recovery.store.removeRecent(item.id);
      else await recovery.store.clearRecent();
      setRecent(await recovery.store.recents());
    }, t("未能更新最近打开记录，请重试。"));
  }

  function recoverDraft(row: Draft, discard = false) {
    if (!recovery || working.current) return;
    if (
      discard &&
      !window.confirm(t("删除「{name}」的这份本机草稿？磁盘文件不会更改。", { name: row.title }))
    )
      return;
    void perform(async () => {
      const available = (await recovery.available(await recovery.store.drafts())).find(
        (entry) => entry.id === row.id,
      );
      if (!available) throw new FileProblem(t("这份草稿已在其他窗口更新，请重新打开文件菜单。"));
      if (discard) {
        await recovery.store.replaceDrafts([row.id], []);
      } else {
        const doc = draftDocument(available, nextId());
        const handle = doc.file?.handle;
        if (handle && (await findOpen(docs, handle))) {
          // An existing editor already owns this handle. Do not replace its
          // text, or give two divergent buffers the same implicit Save target.
          doc.file = { ...doc.file!, handle: undefined, linkId: undefined };
          doc.recentId = undefined;
          doc.title = t("{name}（恢复副本）", { name: doc.title });
        }
        recovery.resume(doc.id, available);
        setDocs((prev) => [...prev, doc]);
        select(doc.id);
        setNotice({ text: t("已恢复本机草稿，原文件未更改。") });
      }
      setOtherDrafts((prev) => prev.filter((entry) => entry.id !== row.id));
    }, t("无法处理这份草稿，请重试。"));
  }

  function pick() {
    if (!fileAccess.showOpenFilePicker) {
      input.current?.click();
      return;
    }
    void perform(async () => {
      const selection = await fileAccess.showOpenFilePicker!(pickerOptions).catch(pickerCancelled);
      const handle = selection?.[0];
      if (handle) await open(handle, undefined, dialog?.kind === "path" ? dialog : undefined);
    }, t("无法打开或关联文件。请再试一次，或直接打开本地文件。"));
  }

  function download() {
    downloadMarkdown(suggestedName, current.text, current.file);
    setDialog(null);
    setNotice({ text: t("已请求下载「{name}」的副本，原文件未更改。", { name: suggestedName }) });
  }

  function save(as = false) {
    if (readOnly || working.current) return;
    if (!canWrite) return download();
    void perform(async () => {
      const handle =
        (!as && current.file?.handle) ||
        (await fileAccess.showSaveFilePicker!({
          ...pickerOptions,
          suggestedName,
        }).catch(pickerCancelled));
      if (!handle) return;
      if (handle === current.file?.handle) {
        const grant = handle as LinkedHandle;
        if (
          grant.requestPermission &&
          (await grant.requestPermission({ mode: "readwrite" })) !== "granted"
        ) {
          throw new FileProblem(t("未获得文件写入权限，草稿已保留。请重新授权或另存为。"));
        }
      }
      const existing = await findOpen(docs, handle);
      if (existing && existing.id !== current.id) {
        throw new FileProblem(t("该文件已在另一个文稿中打开，请选择其他文件名。"));
      }
      const file = await writeMarkdown(handle, current.text, current.file);
      const recentId =
        (await remember(file)) ?? (current.file?.handle === handle ? current.recentId : undefined);
      // Keep the editor key, live text, selection and history, even if the user
      // typed more or switched panes while the OS was writing this snapshot.
      patch(current.id, {
        file,
        recentId,
        sample: undefined,
        title: file.name,
        saved: current.text,
      });
      if (current.sample) {
        const fresh = sampleDoc(current.sample, nextId());
        setDocs((prev) => [...prev, fresh]);
      }
      setDialog(null);
      setNotice({ text: t("已保存「{name}」。", { name: file.name }) });
    }, t("保存失败，草稿已保留。请检查文件权限或下载副本。"));
  }

  function copyLink(protocol: boolean) {
    const file = current.file;
    if (!file?.handle) return;
    const handle = file.handle;
    void perform(async () => {
      const id = file.linkId ?? crypto.randomUUID();
      if (!file.linkId) {
        await fileLink(id, handle);
        patch(current.id, { file: { ...file, linkId: id } });
      }
      const url = localLink(id, protocol);
      if (!(await copyCodeText(url)))
        throw new FileProblem(t("剪贴板不可用，请手动复制 {url}", { url }));
      setDialog(null);
      setNotice({
        text: protocol
          ? t("已复制 PWA 链接。重新打开时读取磁盘文件。")
          : t("已复制本机链接。重新打开时读取磁盘文件。"),
      });
    }, t("无法保存文件关联，请检查浏览器是否允许本地存储。"));
  }

  function forget() {
    const file = current.file;
    const id = dialog?.kind === "grant" ? dialog.id : file?.linkId;
    if (!id) return;
    void perform(async () => {
      await fileLink(id, "delete");
      if (file?.linkId === id) patch(current.id, { file: { ...file, linkId: undefined } });
      setDialog(null);
      setNotice({ text: t("已解除此链接的关联，磁盘文件未更改。") });
    }, t("解除关联失败，请重试。"));
  }

  function grant() {
    if (dialog?.kind !== "grant") return;
    const { handle, id } = dialog;
    void perform(async () => {
      if (
        handle.requestPermission &&
        (await handle.requestPermission({ mode: "read" })) !== "granted"
      ) {
        throw new FileProblem(t("读取权限未获批准，请重试或重新选择文件。"));
      }
      await open(handle, id);
    }, t("无法重新打开文件，请确认文件仍存在。"));
  }

  const acceptLink = useEffectEvent(() => {
    const url = new URL(location.href);
    if (!/^#(?:open(?:=|$)|protocol=)/.test(url.hash)) {
      // A same-page anchor creates a new history entry with no tab pointer.
      // Keep the fragment and attach the current workspace to that entry.
      recovery?.restoreHistoryState();
      return;
    }
    // Consume each launch once, including under StrictMode, and remove paths
    // from the address bar. Unrelated heading fragments are left alone.
    history.replaceState(history.state, "", url.pathname + url.search);
    recovery?.restoreHistoryState();
    void perform(async () => {
      const request = parseOpenRequest(url);
      if (!request || request.kind === "pick") return setDialog({ kind: "pick" });
      let id: string;
      let handle: LinkedHandle | undefined;
      try {
        id = request.kind === "link" ? request.id : await pathId(request.path);
        handle = await fileLink(id, "get");
      } catch (error) {
        if (request.kind === "path") return setDialog(request);
        throw error;
      }
      if (!handle) {
        if (request.kind === "path") return setDialog({ ...request, id });
        throw new FileProblem(t("此浏览器没有该文件的关联。请在创建链接的设备和浏览器中打开。"));
      }
      if (
        handle.queryPermission &&
        (await handle.queryPermission({ mode: "read" })) !== "granted"
      ) {
        return setDialog({ kind: "grant", handle, id });
      }
      await open(handle, id);
    }, t("无法读取本机文件关联，请通过「文件」重新打开。"));
  });

  const acceptLaunch = useEffectEvent((files: FileSystemHandle[]) => {
    void perform(async () => {
      for (const handle of files) {
        if (handle.kind === "file") await open(handle as FileSystemFileHandle);
      }
    }, t("无法打开系统传入的文件，请重新选择。"));
  });

  useEffect(() => {
    acceptLink();
    const change = () => acceptLink();
    window.addEventListener("hashchange", change);
    fileAccess.launchQueue?.setConsumer(({ files }) => {
      if (files?.length) acceptLaunch(files);
    });
    return () => {
      window.removeEventListener("hashchange", change);
      fileAccess.launchQueue?.setConsumer(() => {});
    };
  }, []);

  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.shiftKey ||
      event.altKey ||
      !(event.metaKey || event.ctrlKey)
    )
      return;
    const key = event.key.toLowerCase();
    if (key !== "o" && key !== "s") return;
    event.preventDefault();
    if (event.repeat || busy) return;
    if (!dialog && event.target instanceof Element && event.target.closest('[role="dialog"]'))
      return;
    if (dialog?.kind === "grant" || (key === "s" && dialog && dialog.kind !== "menu")) return;
    if (key === "o") pick();
    else save();
  });
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => shortcut(event);
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);

  const unsaved = docs.some(dirty);
  useEffect(() => {
    if (!recovery && !unsaved && !busy) return;
    function checkpoint() {
      recovery?.checkpoint();
    }
    function hide() {
      if (document.visibilityState === "hidden") checkpoint();
    }
    function warn(event: BeforeUnloadEvent) {
      const safe = recovery?.checkpoint();
      if (!busy && (!unsaved || (safe && recovery?.status !== "failed"))) return;
      event.preventDefault();
      event.returnValue = true;
    }
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", checkpoint);
    window.addEventListener("beforeunload", warn);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", checkpoint);
      window.removeEventListener("beforeunload", warn);
    };
  }, [unsaved, busy, recovery]);

  const title = (dirty(current) ? "• " : "") + current.title + " — ThatsWrite";
  useEffect(() => {
    const previous = document.title;
    document.title = title;
    return () => {
      document.title = previous;
    };
  }, [title]);
  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = window.setTimeout(() => setNotice(undefined), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return {
    primary,
    secondary,
    current,
    dirty,
    notes,
    readOnly,
    canWrite,
    documents: docs.filter((doc) => doc.id !== notesId),
    edit: (doc: WorkDocument, text: string) => patch(doc.id, { text, edited: true }),
    create,
    close,
    select,
    save,
    pick,
    download,
    copyLink,
    forget,
    grant,
    input,
    dialog,
    setDialog,
    notice,
    setNotice,
    busy,
    recent,
    otherDrafts,
    reopen,
    forgetRecent,
    recoverDraft,
    historyError,
    backup,
    retryBackup: recovery && (() => recovery.retry()),
    importFile(file: File) {
      void perform(
        () => open(file, undefined, dialog?.kind === "path" ? dialog : undefined),
        t("读取文件失败，草稿未更改。"),
      );
    },
    drop(data: DataTransfer) {
      void perform(async () => open(await droppedFile(data)), t("读取拖入的文件失败。"));
    },
  };
}

export type Documents = ReturnType<typeof useDocuments>;
