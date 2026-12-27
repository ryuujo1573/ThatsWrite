import { useLayoutEffect, useRef, useState } from "react";
import { Archive, Download } from "lucide-react";
import { ApiError, get } from "../client/api.js";
import type { prepareBackup } from "../client/backup.js";
import { downloadBlob } from "../client/download.js";
import { bytesLabel, type Session } from "../shared/model.js";
import { Sheet, Warning } from "./chrome.js";

type ArchiveResult = Awaited<ReturnType<typeof prepareBackup>>;
type Job = { done: number; total: number } | null;

function reason(err: unknown) {
  if (
    err instanceof ApiError &&
    (err.status === 401 || err.status === 403 || err.code === "account_changed")
  )
    return "账号或访问权限已变化，请重新登录后再试。";
  switch (err && typeof err === "object" && "code" in err && err.code) {
    case "empty":
      return "暂时没有可迁出的文档。新建或恢复文档后再试。";
    case "changed":
    case "conflict":
      return "准备期间文档库有变化，请重新生成备份。";
    case "incomplete":
      return "未能读取完整文档库，请稍后重试。";
    default:
      return "未能完成备份。请检查网络和设备的可用空间，然后重试。";
  }
}

export function BackupPanel({ accountId, close }: { accountId: string; close: () => void }) {
  const active = useRef<AbortController | null>(null);
  const [progress, update] = useState<Job>(null);
  const [archive, store] = useState<ArchiveResult | null>(null);
  const [error, warn] = useState("");
  useLayoutEffect(() => {
    function cancel() {
      active.current?.abort();
      active.current = null;
    }
    window.addEventListener("pagehide", cancel);
    return () => {
      cancel();
      window.removeEventListener("pagehide", cancel);
    };
  }, [accountId]);
  async function run() {
    if (active.current) return;
    const controller = (active.current = new AbortController());
    const { signal } = controller;
    warn("");
    update({ done: 0, total: 0 });
    try {
      if (archive) {
        // A second tab can switch accounts between generation and the save gesture.
        const { user } = await get<Session>("/api/session", signal);
        signal.throwIfAborted();
        if (user?.id !== accountId) throw new ApiError(409, "account_changed", "账号已切换");
        downloadBlob(archive.blob, "ThatsWrite-" + new Date().toISOString().slice(0, 10) + ".zip");
        close();
      } else {
        const { prepareBackup } = await import("../client/backup.js");
        signal.throwIfAborted();
        const result = await prepareBackup(accountId, signal, (done, total) => {
          if (!signal.aborted) update({ done, total });
        });
        if (!signal.aborted) store(result);
      }
    } catch (e) {
      if (!signal.aborted) {
        store(null);
        warn(reason(e));
      }
    } finally {
      if (!signal.aborted) {
        active.current = null;
        update(null);
      }
    }
  }
  return (
    <Sheet title="备份文档库" compact close={close}>
      <div className="od-info">
        <h3>下载到本机</h3>
        <p>
          将自己拥有的当前 Markdown 和附件打包成 ZIP。高密文档只包含 .twvault
          密文，恢复码请单独保管。
        </p>
        <p>不含回收站、他人分享的文档、评论和历史版本。原稿仍留在文档库。</p>
        <p>普通文档和附件未加密，请将备份保存在可信位置。</p>
        {progress ? (
          <div className="od-archive-progress" role="status">
            {archive
              ? "正在确认账号…"
              : progress.total
                ? "正在准备文件 " + progress.done + " / " + progress.total
                : "正在核对文档清单…"}
            <progress
              aria-label="备份进度"
              max={progress.total || 1}
              value={progress.total ? progress.done : undefined}
            />
          </div>
        ) : archive ? (
          <strong role="status">
            已就绪 · {archive.documents} 篇文档，{archive.files} 个文件，
            {bytesLabel(archive.blob.size)}
          </strong>
        ) : null}
        {error && <Warning>{error}</Warning>}
      </div>
      <div className="od-actions">
        <button className="od-btn" onClick={close}>
          {progress ? "取消备份" : "取消"}
        </button>
        <button className="od-btn od-primary" onClick={() => void run()} disabled={!!progress}>
          {archive ? (
            <>
              <Download />
              下载 ZIP
            </>
          ) : (
            <>
              <Archive />
              生成备份
            </>
          )}
        </button>
      </div>
    </Sheet>
  );
}
