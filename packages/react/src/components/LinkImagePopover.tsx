import { isSafeUrl } from "@thatswrite/core";
import { Image, Link2 } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { Button, Dialog, DialogTrigger, Popover } from "react-aria-components";

export interface LinkImageSubmitPayload {
  url: string;
  label: string;
}

export interface LinkImagePopoverProps {
  kind: "link" | "image";
  active?: boolean;
  disabled?: boolean;
  editorTarget?: HTMLElement;
  onSubmit: (payload: LinkImageSubmitPayload) => void;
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
  const [isOpen, setIsOpen] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);

  const urlInputId = useId();
  const labelInputId = useId();

  const isImage = kind === "image";
  const title = isImage ? "插入图片" : "插入链接";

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
    const trimmedUrl = url.trim();
    if (!trimmedUrl) {
      setError(isImage ? "请输入图片地址" : "请输入链接地址");
      return;
    }
    if (!isSafeUrl(trimmedUrl, { allowDataImage: isImage })) {
      setError(
        isImage
          ? "仅支持 https://、http://、相对路径或安全 data:image 地址"
          : "仅支持 https://、http://、mailto:、tel: 或相对路径链接",
      );
      return;
    }

    onSubmit({ url: trimmedUrl, label: label.trim() });
    returnFocus.current = editorTarget ?? null;
    setUrl("");
    setLabel("");
    setError(null);
    setIsOpen(false);
  };

  return (
    <DialogTrigger isOpen={isOpen} onOpenChange={handleOpenChange}>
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
        restoreFocus={returnFocus}
      >
        <Dialog className="tw-popover-dialog" aria-label={title}>
          <p className="tw-popover-title">{title}</p>
          <form className="tw-popover-form" onSubmit={handleFormSubmit} noValidate>
            <div className="tw-form-field">
              <label className="tw-form-label" htmlFor={urlInputId}>
                {isImage ? "图片 URL" : "链接 URL"}
              </label>
              <input
                id={urlInputId}
                type="url"
                className="tw-form-input"
                placeholder={isImage ? "https://example.com/cover.png" : "https://example.com"}
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  if (error) setError(null);
                }}
                autoFocus
              />
            </div>

            <div className="tw-form-field">
              <label className="tw-form-label" htmlFor={labelInputId}>
                {isImage ? "替代文本（Alt，可选）" : "显示文字（可选）"}
              </label>
              <input
                id={labelInputId}
                type="text"
                className="tw-form-input"
                placeholder={isImage ? "图片说明" : "留空则使用选中文字或 URL"}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>

            {error ? (
              <p className="tw-form-error" role="alert">
                {error}
              </p>
            ) : null}

            <div className="tw-form-actions">
              <button
                type="button"
                className="tw-btn-secondary"
                onClick={() => handleOpenChange(false)}
              >
                取消
              </button>
              <button type="submit" className="tw-btn-primary">
                插入
              </button>
            </div>
          </form>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
