import { t, isSafeUrl } from "@thatswrite/core";
import { Image, Link2 } from "lucide-react";
import { type FormEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { Button, Dialog, Popover } from "react-aria-components";
import { useLocale } from "../hooks/use-locale.js";
import { EditorDialogTrigger } from "./EditorDialogTrigger.js";

export interface LinkImageSubmitPayload {
  url: string;
  label: string;
}

export interface LinkImagePopoverProps {
  kind: "link" | "image";
  active?: boolean;
  disabled?: boolean;
  editorTarget?: HTMLElement;
  /** Only explicit false rejects the command. Existing void callbacks still succeed. */
  onSubmit: (payload: LinkImageSubmitPayload) => boolean | void;
}

/** Keep feedback next to its control. Never scroll the page or cover a focused field. */
export function PopoverError({
  id,
  role = "status",
  feedback,
}: {
  id?: string;
  role?: "alert" | "status";
  feedback: string | { message: () => string };
}) {
  const message = typeof feedback === "string" ? feedback : feedback.message();
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const error = ref.current;
    const dialog = error?.closest<HTMLElement>(".tw-popover-dialog");
    if (!error || !dialog) return;
    const bounds = dialog.getBoundingClientRect();
    const rect = error.getBoundingClientRect();
    const control = dialog.querySelector(":focus");
    const focused = control?.getBoundingClientRect();
    let delta =
      rect.top < bounds.top ? rect.top - bounds.top : Math.max(0, rect.bottom - bounds.bottom);
    // A touch on a distant action may leave focus on an offscreen search
    // field. Only bring it back when it is the field that needs correction.
    const isTarget = id && control?.getAttribute("aria-describedby") === id;
    if (focused && (isTarget || (focused.top >= bounds.top && focused.bottom <= bounds.bottom))) {
      // In a very short viewport, prefer keeping the field fully visible.
      delta = Math.min(focused.top - bounds.top, Math.max(delta, focused.bottom - bounds.bottom));
    }
    if (delta) dialog.scrollTop += delta;
  }, [feedback, id, message]);
  return (
    <p ref={ref} id={id} className="tw-form-error" role={role}>
      {message}
    </p>
  );
}

/**
 * Accessible Link / Image insertion form built on React Aria Popover with URL protocol validation.
 */
export function LinkImagePopover({
  kind,
  active = false,
  disabled = false,
  editorTarget,
  onSubmit,
}: LinkImagePopoverProps) {
  useLocale();
  const [isOpen, setIsOpen] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [error, setError] = useState<{ field: boolean; message: () => string } | null>(null);

  const urlInputId = useId();
  const urlErrorId = useId();
  const labelInputId = useId();

  const isImage = kind === "image";
  const title = isImage ? t("插入图片") : t("插入链接");
  const commandError = disabled
    ? t("当前只读或暂时无法编辑，恢复编辑后可重新提交。")
    : error?.field
      ? null
      : error;

  const handleOpenChange = (open: boolean) => {
    returnFocus.current = null;
    setIsOpen(open);
    if (!open) {
      setError(null);
    }
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (disabled) return;
    const trimmedUrl = url.trim();
    if (!trimmedUrl || !isSafeUrl(trimmedUrl, { allowDataImage: isImage })) {
      urlRef.current?.focus({ preventScroll: true });
      const missing = () => (isImage ? t("请输入图片地址") : t("请输入链接地址"));
      const unsupported = () =>
        isImage
          ? t("仅支持 https://、http://、相对路径或安全 data:image 地址")
          : t("仅支持 https://、http://、mailto:、tel: 或相对路径链接");
      setError({ field: true, message: trimmedUrl ? unsupported : missing });
      return;
    }

    if (onSubmit({ url: trimmedUrl, label: label.trim() }) === false) {
      setError({
        field: false,
        message: () =>
          isImage
            ? t("未能插入图片，请确认编辑权限和光标位置后重试。")
            : t("未能插入链接，请确认编辑权限和光标位置后重试。"),
      });
      return;
    }
    returnFocus.current = editorTarget ?? null;
    setUrl("");
    setLabel("");
    setError(null);
    setIsOpen(false);
  };

  return (
    <EditorDialogTrigger isOpen={isOpen} onOpenChange={handleOpenChange}>
      <Button
        aria-label={title}
        className="tw-toolbar-btn"
        data-active={active ? "true" : "false"}
        isDisabled={disabled}
      >
        {isImage ? <Image size={15} aria-hidden="true" /> : <Link2 size={15} aria-hidden="true" />}
      </Button>
      <Popover
        className="tw-popover"
        placement="bottom start"
        offset={8}
        scrollRef={scrollRef}
        restoreFocus={returnFocus}
      >
        <Dialog ref={scrollRef} className="tw-popover-dialog" aria-label={title}>
          <p className="tw-popover-title">{title}</p>
          <form className="tw-popover-form" onSubmit={handleFormSubmit} noValidate>
            <div className="tw-form-field">
              <label className="tw-form-label" htmlFor={urlInputId}>
                {isImage ? t("图片 URL") : t("链接 URL")}
              </label>
              <input
                ref={urlRef}
                id={urlInputId}
                aria-invalid={error?.field || undefined}
                aria-describedby={error?.field ? urlErrorId : undefined}
                type="url"
                className="tw-form-input"
                placeholder={
                  isImage ? t("https://example.com/cover.png") : t("https://example.com")
                }
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  if (error) setError(null);
                }}
                autoFocus
              />
              {error?.field && <PopoverError id={urlErrorId} role="alert" feedback={error} />}
            </div>

            <div className="tw-form-field">
              <label className="tw-form-label" htmlFor={labelInputId}>
                {isImage ? t("替代文本（Alt，可选）") : t("显示文字（可选）")}
              </label>
              <input
                id={labelInputId}
                type="text"
                className="tw-form-input"
                placeholder={isImage ? t("图片说明") : t("留空则使用选中文字或 URL")}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>

            <div className="tw-form-actions">
              <button
                type="button"
                className="tw-btn-secondary"
                onClick={() => handleOpenChange(false)}
              >
                {t("取消")}
              </button>
              <button type="submit" className="tw-btn-primary" disabled={disabled}>
                {t("插入")}
              </button>
            </div>
            {commandError && <PopoverError role="alert" feedback={commandError} />}
          </form>
        </Dialog>
      </Popover>
    </EditorDialogTrigger>
  );
}
