import { copyCodeText, getLocale, t } from "@thatswrite/core";
import {
  AppWindow,
  Check,
  ChevronDown,
  Copy,
  Download,
  FilePlus2,
  FileText,
  FolderOpen,
  History,
  Link2,
  MonitorDown,
  Printer,
  Save,
  SaveAll,
  Smartphone,
  Trash2,
  Unlink,
  X,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { Dialog, Modal, ModalOverlay } from "react-aria-components";
import { extensions, fileAccess } from "./local-files.js";
import type { Pwa } from "./use-pwa.js";
import type { Documents } from "./use-documents.js";

const firefoxTipKey = "thatswrite:playground:firefox-install-dismissed";

export function FirefoxInstallGuide({ dismissible = false }: { dismissible?: boolean }) {
  const [hidden, setHidden] = useState(() => {
    try {
      return dismissible && localStorage.getItem(firefoxTipKey) === "1";
    } catch {
      return false;
    }
  });

  if (hidden) return null;
  return (
    <aside className="pg-install-guide" aria-label={t("安装 ThatsWrite")}>
      <Smartphone size={20} aria-hidden="true" />
      <div>
        <strong>{t("安装 ThatsWrite")}</strong>
        {t("在 Firefox 的 ⋮ 菜单中选择「安装」，再确认添加到主屏幕。")}
      </div>
      {dismissible && (
        <button
          type="button"
          className="pg-button icon-only"
          aria-label={t("关闭安装提示")}
          onClick={() => {
            setHidden(true);
            try {
              localStorage.setItem(firefoxTipKey, "1");
            } catch {
              // Dismiss for this page even when storage is unavailable.
            }
          }}
        >
          <X size={18} aria-hidden="true" />
        </button>
      )}
    </aside>
  );
}

export function FileNotice({ files }: { files: Documents }) {
  if (!files.notice) return null;
  return (
    <div className="pg-file-notice" role={files.notice.error ? "alert" : "status"}>
      <span>{files.notice.text}</span>
      <button
        type="button"
        className="pg-button icon-only"
        aria-label={t("关闭文件提示")}
        onClick={() => files.setNotice(undefined)}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

const shortDate = () =>
  new Intl.DateTimeFormat(getLocale(), {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

function FileHistory({ files, section }: { files: Documents; section?: "drafts" | "recent" }) {
  const { recent, otherDrafts, busy } = files;
  const date = shortDate();
  return (
    <>
      {section === "drafts" && !otherDrafts.length && <p>{t("没有可恢复的本机草稿。")}</p>}
      {section === "recent" && !recent.length && <p>{t("最近没有打开过的文件。")}</p>}
      {section !== "recent" && otherDrafts.length > 0 && (
        <section className="pg-file-section" aria-label={t("本机草稿")}>
          <strong>{t("本机草稿")}</strong>
          <p>{t("上次关闭页面时留下的草稿，打开后可继续编辑。")}</p>
          {otherDrafts.map((draft) => (
            <div className="pg-history-row" key={draft.id}>
              <button
                type="button"
                className="pg-button pg-file-action"
                disabled={busy}
                onClick={() => files.recoverDraft(draft)}
              >
                <FileText size={16} aria-hidden="true" />
                <span>
                  <bdi>{draft.title}</bdi>
                  <small>
                    {date.format(draft.updated)} {t("· 未保存到文件")}
                  </small>
                </span>
              </button>
              <button
                type="button"
                className="pg-button icon-only"
                disabled={busy}
                aria-label={t("删除本机草稿「{name}」", { name: draft.title })}
                onClick={() => files.recoverDraft(draft, true)}
              >
                <Trash2 size={16} aria-hidden="true" />
              </button>
            </div>
          ))}
        </section>
      )}
      {section !== "drafts" && recent.length > 0 && (
        <section className="pg-file-section" aria-label={t("最近打开")}>
          <div className="pg-history-row">
            <strong>{t("最近打开")}</strong>
            <button
              className="pg-button"
              type="button"
              aria-label={t("清空最近打开记录")}
              disabled={busy}
              onClick={() => files.forgetRecent()}
            >
              {t("清空")}
            </button>
          </div>
          {recent.map((item) => (
            <div className="pg-history-row" key={item.id}>
              <button
                type="button"
                className="pg-button pg-file-action"
                disabled={busy}
                onClick={() => files.reopen(item)}
              >
                <History size={16} aria-hidden="true" />
                <span>
                  <bdi>{item.name}</bdi>
                  <small>
                    {date.format(item.opened)} · {item.handle ? t("本地文件") : t("导入副本")}
                  </small>
                </span>
              </button>
              <button
                type="button"
                className="pg-button icon-only"
                disabled={busy}
                aria-label={t("从最近打开移除「{name}」", { name: item.name })}
                onClick={() => files.forgetRecent(item)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

function Action({
  icon: Icon,
  label,
  run,
  shortcut,
  disabled,
}: {
  icon: LucideIcon;
  label: string;
  run(): void;
  shortcut?: string;
  disabled?: boolean;
}) {
  return (
    <button type="button" className="pg-button pg-file-action" onClick={run} disabled={disabled}>
      <Icon size={16} aria-hidden="true" />
      {label}
      {shortcut && <kbd aria-hidden="true">{shortcut}</kbd>}
    </button>
  );
}

export function FileControls({
  files,
  pwa,
  onPrint,
}: {
  files: Documents;
  pwa: Pwa;
  onPrint?: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const { dialog, current, busy, readOnly, primary, dirty } = files;
  const local = files.documents.filter((doc) => !doc.sample);
  const samples = files.documents.filter((doc) => doc.sample);
  const saveLabel = files.notes
    ? files.canWrite
      ? t("保存速记")
      : t("下载速记")
    : files.canWrite
      ? t("保存")
      : t("下载");
  const status = dirty(current)
    ? files.backup === "ready"
      ? t("草稿已备份到此浏览器，尚未保存到文件")
      : t("有未保存的修改")
    : current.file?.handle
      ? t("与打开或保存时一致")
      : current.file
        ? t("本地副本")
        : t("临时草稿");
  const modifier = /Mac|iPad|iPhone/.test(navigator.platform) ? "⌘" : "Ctrl + ";
  const title =
    dialog?.kind === "menu"
      ? t("文件")
      : dialog?.kind === "grant"
        ? t("重新授权")
        : t("打开本地文件");
  function dismiss() {
    files.setDialog(null);
    files.setNotice(undefined);
  }
  const options = (docs: Documents["documents"]) =>
    docs.map((doc) => (
      <option value={doc.id} key={doc.id}>
        {dirty(doc) ? "• " : ""}
        {doc.title}
      </option>
    ));
  return (
    <div className="pg-samples">
      <input
        type="file"
        hidden
        ref={files.input}
        aria-label={t("选择本地 Markdown 文件")}
        accept={extensions.join(",")}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) files.importFile(file);
        }}
      />
      <button
        type="button"
        ref={trigger}
        className="pg-button pg-files"
        aria-label={t("文件")}
        aria-haspopup="dialog"
        aria-expanded={Boolean(dialog)}
        title={t("文件 · 打开、保存和安装应用")}
        onClick={() => {
          files.setNotice(undefined);
          files.setDialog({ kind: "menu" });
        }}
      >
        <FolderOpen size={16} aria-hidden="true" />
        <span className="pg-action-label">{t("文件")}</span>
      </button>
      <div className="pg-document">
        <select
          id="sample-doc-select"
          aria-label={t("切换主稿文档")}
          value={primary.id}
          title={primary.title}
          onChange={(event) => files.select(event.currentTarget.value)}
        >
          {local.length > 0 && <optgroup label={t("本地文档")}>{options(local)}</optgroup>}
          <optgroup label={t("示例与草稿")}>{options(samples)}</optgroup>
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </div>
      {!readOnly && (
        <button
          type="button"
          className={"pg-button pg-save" + (dirty(current) ? " accent" : "")}
          aria-label={saveLabel}
          aria-keyshortcuts="Meta+S Control+S"
          title={t("{action}「{name}」 · {key}", {
            action: saveLabel,
            name: current.title,
            key: modifier + "S",
          })}
          disabled={busy}
          onClick={() => files.save()}
        >
          {files.canWrite ? (
            <Save size={16} aria-hidden="true" />
          ) : (
            <Download size={16} aria-hidden="true" />
          )}
          <span className="pg-action-label">{saveLabel}</span>
        </button>
      )}
      {dialog && (
        <ModalOverlay
          className="pg-overlay"
          restoreFocus={trigger}
          isOpen
          isDismissable
          onOpenChange={(open) => {
            if (!open) dismiss();
          }}
        >
          <Modal className="pg-sheet">
            <Dialog className="pg-sheet-content" aria-label={title}>
              <div className="library-heading">
                <h2>{title}</h2>
                <button
                  className="pg-button icon-only"
                  type="button"
                  aria-label={t("关闭")}
                  onClick={dismiss}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
              <div className="pg-file-body">
                <FileNotice files={files} />
                {dialog.kind === "menu" && dialog.section && (
                  <FileHistory files={files} section={dialog.section} />
                )}
                {dialog.kind === "grant" ? (
                  <>
                    <p>
                      {t("浏览器需要你再次允许读取「{name}」。只有在保存时才会申请写入。", {
                        name: dialog.handle.name,
                      })}
                    </p>
                    <Action
                      icon={FolderOpen}
                      label={t("允许读取并打开")}
                      disabled={busy}
                      run={files.grant}
                    />
                    {dialog.id && (
                      <Action
                        icon={Unlink}
                        label={t("解除此链接的关联")}
                        disabled={busy}
                        run={files.forget}
                      />
                    )}
                  </>
                ) : (
                  <>
                    {dialog.kind === "path" ? (
                      <>
                        <bdi className="pg-path">{dialog.path}</bdi>
                        <Action
                          icon={Copy}
                          label={t("复制路径")}
                          run={async () => {
                            const ok = await copyCodeText(dialog.path);
                            files.setNotice({
                              text: !ok
                                ? t("复制失败，请手动复制路径。")
                                : /Mac/.test(navigator.platform)
                                  ? t("路径已复制。打开文件选择窗口后按 ⇧⌘G，粘贴路径并确认。")
                                  : t("已复制路径。"),
                              error: !ok,
                            });
                          }}
                        />
                        <p>
                          {t("请核对目录并选择同名文件。浏览器无法验证完整路径。")}
                          {dialog.id && fileAccess.showOpenFilePicker
                            ? t("关联后，本机再次打开此链接会读取你选择的文件。")
                            : t("此浏览器每次都需要重新选择。")}
                        </p>
                      </>
                    ) : (
                      <p>{t("可将 Markdown 文件拖到工作台，或从设备中选择。正文仅在本机处理。")}</p>
                    )}
                    <Action
                      icon={FolderOpen}
                      label={
                        dialog.kind === "path" && dialog.id && fileAccess.showOpenFilePicker
                          ? t("选择并关联文件")
                          : t("打开文件…")
                      }
                      disabled={busy}
                      run={files.pick}
                      shortcut={modifier + "O"}
                    />
                  </>
                )}
                {dialog.kind === "menu" && (
                  <>
                    <Action
                      icon={FilePlus2}
                      label={t("新建文档")}
                      run={files.create}
                      disabled={busy}
                    />
                    {pwa.firefoxGuide && <FirefoxInstallGuide />}
                    {!pwa.installed && pwa.install && (
                      <Action
                        icon={MonitorDown}
                        label={t("安装 ThatsWrite")}
                        run={() => {
                          void pwa.install!().catch(() =>
                            files.setNotice({
                              text: t("暂时无法安装，请使用浏览器菜单重试。"),
                              error: true,
                            }),
                          );
                        }}
                      />
                    )}
                    <div className="pg-file-section">
                      <strong>
                        <bdi>{current.title}</bdi>
                      </strong>
                      <p>
                        {files.notes ? t("侧边速记") + " · " : ""}
                        {readOnly ? t("只读") + " · " : ""}
                        {status}
                      </p>
                      {files.backup === "failed" ? (
                        <>
                          <p role="alert">{t("本机备份不可用，请在刷新前保存文件或下载副本。")}</p>
                          {files.retryBackup && (
                            <Action icon={History} label={t("重试备份")} run={files.retryBackup} />
                          )}
                        </>
                      ) : (
                        <p>{t("刷新会恢复当前文稿和草稿。清除站点数据会删除本机记录。")}</p>
                      )}
                      {files.historyError && (
                        <p role="alert">{t("未能更新本机记录，请检查浏览器存储空间。")}</p>
                      )}
                    </div>
                    {!readOnly && files.canWrite && (
                      <Action
                        icon={Save}
                        label={saveLabel}
                        shortcut={modifier + "S"}
                        run={() => files.save()}
                        disabled={busy}
                      />
                    )}
                    {onPrint && (
                      <Action
                        icon={Printer}
                        label={t("打印或保存为 PDF")}
                        shortcut={modifier + "P"}
                        run={() => {
                          dismiss();
                          onPrint();
                        }}
                        disabled={busy}
                      />
                    )}
                    {!readOnly && current.file?.handle && fileAccess.showSaveFilePicker && (
                      <Action
                        icon={SaveAll}
                        label={t("另存为…")}
                        run={() => files.save(true)}
                        disabled={busy}
                      />
                    )}
                    <Action
                      icon={Download}
                      label={t("下载副本")}
                      run={files.download}
                      disabled={busy}
                      shortcut={!readOnly && !files.canWrite ? modifier + "S" : undefined}
                    />
                    {!current.sample && !files.notes && (
                      <Action icon={X} label={t("关闭此文档")} run={files.close} disabled={busy} />
                    )}
                    {!readOnly && (current.sample || files.notes) && dirty(current) && (
                      <Action
                        icon={Trash2}
                        label={t("放弃未保存的修改")}
                        disabled={busy}
                        run={() => {
                          if (
                            !window.confirm(
                              t("放弃「{name}」尚未保存的修改？", { name: current.title }),
                            )
                          )
                            return;
                          files.edit(current, current.saved);
                          dismiss();
                        }}
                      />
                    )}
                    {!dialog.section && <FileHistory files={files} />}
                    {current.file?.handle && (
                      <>
                        <div className="pg-file-section">
                          <strong>{t("快速打开")}</strong>
                          <p>
                            {t(
                              "复制链接会在此浏览器记住文件关联。链接只读取磁盘版本，未保存的修改不会随链接传递。",
                            )}
                          </p>
                        </div>
                        <Action
                          icon={Link2}
                          label={t("复制本机链接")}
                          run={() => files.copyLink(false)}
                          disabled={busy}
                        />
                        <Action
                          icon={AppWindow}
                          label={t("复制 PWA 链接")}
                          run={() => files.copyLink(true)}
                          disabled={busy}
                        />
                        {current.file.linkId && (
                          <Action
                            icon={Unlink}
                            label={t("解除此链接的关联")}
                            run={files.forget}
                            disabled={busy}
                          />
                        )}
                      </>
                    )}
                    <div className="pg-file-section">
                      {pwa.offline && (
                        <strong className="pg-ready">
                          <Check size={16} aria-hidden="true" />
                          {t("已可离线使用")}
                        </strong>
                      )}
                      {!pwa.installed && !pwa.android && (
                        <p>
                          {t(
                            "用桌面 Chrome 或 Edge 安装 ThatsWrite 后，可从系统的「打开方式」打开 .md 文件，也可使用 web+thatswrite 链接。",
                          )}
                        </p>
                      )}
                      {!pwa.installed && !pwa.install && !pwa.firefoxGuide && (
                        <p>{t("请在浏览器菜单中选择「安装应用」或「添加到主屏幕」。")}</p>
                      )}
                    </div>
                  </>
                )}
              </div>
            </Dialog>
          </Modal>
        </ModalOverlay>
      )}
    </div>
  );
}
