import { t } from "@thatswrite/core";
import { Printer, RectangleHorizontal, RectangleVertical, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useLocale } from "../hooks/use-locale.js";
import { Dialog, Modal, ModalOverlay } from "react-aria-components";
import {
  papers,
  printDocument,
  sheet,
  type PageSettings,
  type PrintSource,
} from "./print-document.js";

export interface PrintButtonProps extends PrintSource {
  /** A file menu can close itself and open this same dialog in one update. */
  isOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function PrintButton({ isOpen, onOpenChange, ...source }: PrintButtonProps) {
  useLocale();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = isOpen ?? internalOpen;
  const [settings, setSettings] = useState<PageSettings>({
    paper: "A4",
    landscape: false,
    margin: 16,
  });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const job = useRef<AbortController | null>(null);
  const { width, height } = sheet(settings);

  function changeOpen(value: boolean) {
    if (isOpen === undefined) setInternalOpen(value);
    onOpenChange?.(value);
  }

  useLayoutEffect(() => {
    setBusy(false);
    setFailed(false);
    return () => {
      job.current?.abort();
      job.current = null;
    };
  }, [open, source.markdown, source.title]);

  async function print() {
    if (job.current || !trigger.current) return;
    const current = new AbortController();
    job.current = current;
    setBusy(true);
    setFailed(false);
    try {
      const direction =
        getComputedStyle(trigger.current).direction || document.documentElement.dir || "ltr";
      await printDocument(source, settings, direction, current.signal);
      if (!current.signal.aborted) changeOpen(false);
    } catch {
      if (!current.signal.aborted) setFailed(true);
    } finally {
      if (job.current === current) {
        job.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <>
      <button
        type="button"
        className="tw-print-trigger"
        ref={trigger}
        aria-label={t("打印")}
        title={t("打印或保存为 PDF")}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => changeOpen(true)}
      >
        <Printer size={16} aria-hidden="true" />
      </button>
      {open && (
        <ModalOverlay
          className="tw-print-overlay"
          restoreFocus={trigger}
          isOpen
          isDismissable
          onOpenChange={changeOpen}
        >
          <Modal className="tw-print-modal">
            <Dialog aria-label={t("打印设置")} className="tw-print-dialog">
              <header>
                <div>
                  <h2>{t("打印设置")}</h2>
                  <bdi>{source.title}</bdi>
                </div>
                <button type="button" aria-label={t("关闭")} onClick={() => changeOpen(false)}>
                  <X size={18} aria-hidden="true" />
                </button>
              </header>
              <div className="tw-print-geometry">
                <div
                  aria-hidden="true"
                  className="tw-print-paper"
                  style={{ aspectRatio: `${width} / ${height}` }}
                >
                  <div
                    style={{
                      inset: `${(settings.margin * 100) / height}% ${(settings.margin * 100) / width}%`,
                    }}
                  />
                </div>
                <span dir="ltr">
                  {width} × {height} mm
                </span>
              </div>
              <fieldset disabled={busy}>
                <label>
                  {t("纸张")}
                  <select
                    value={settings.paper}
                    onChange={(event) =>
                      setSettings({
                        ...settings,
                        paper: event.target.value as PageSettings["paper"],
                      })
                    }
                  >
                    {Object.keys(papers).map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                </label>
                <div className="tw-print-direction" role="group" aria-label={t("方向")}>
                  <span>{t("方向")}</span>
                  <button
                    type="button"
                    aria-pressed={!settings.landscape}
                    onClick={() => setSettings({ ...settings, landscape: false })}
                  >
                    <RectangleVertical size={16} aria-hidden="true" />
                    {t("纵向")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={settings.landscape}
                    onClick={() => setSettings({ ...settings, landscape: true })}
                  >
                    <RectangleHorizontal size={16} aria-hidden="true" />
                    {t("横向")}
                  </button>
                </div>
                <label>
                  {t("页边距")}
                  <select
                    value={settings.margin}
                    onChange={(event) =>
                      setSettings({ ...settings, margin: Number(event.target.value) })
                    }
                  >
                    {[0, 8, 12, 16, 20, 24, 32].map((n) => (
                      <option key={n} value={n} dir="ltr">
                        {n} mm
                      </option>
                    ))}
                  </select>
                </label>
              </fieldset>
              {failed ? (
                <p role="alert">{t("打印准备失败，请检查浏览器的打印权限或重试。")}</p>
              ) : (
                <p role="status">
                  {busy ? t("正在准备文稿，请稍候…") : t("可在系统打印窗口选择「另存为 PDF」。")}
                </p>
              )}
              <footer>
                <button type="button" onClick={() => changeOpen(false)}>
                  {t("取消")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className="tw-print-submit"
                  onClick={() => void print()}
                >
                  <Printer size={16} aria-hidden="true" />
                  {t("打印")}
                </button>
              </footer>
            </Dialog>
          </Modal>
        </ModalOverlay>
      )}
    </>
  );
}
