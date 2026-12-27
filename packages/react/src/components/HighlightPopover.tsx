import { t, HIGHLIGHT_COLORS, type HighlightColor } from "@thatswrite/core";
import { Eraser, Highlighter } from "lucide-react";
import { Button, Dialog, Popover } from "react-aria-components";
import { useLocale } from "../hooks/use-locale.js";
import { EditorDialogTrigger, useEditorPopover } from "./EditorDialogTrigger.js";

export interface HighlightPopoverProps {
  activeColor: HighlightColor | null;
  disabled?: boolean;
  editorTarget?: HTMLElement;
  onSelectColor: (color: HighlightColor | null) => void;
}

/**
 * Accessible 7-color highlighter picker built on React Aria Popover (no native `showPopover()`).
 */
export function HighlightPopover({
  activeColor,
  disabled = false,
  editorTarget,
  onSelectColor,
}: HighlightPopoverProps) {
  useLocale();
  const HIGHLIGHT_LABELS: Record<HighlightColor, string> = {
    yellow: t("黄色"),
    pink: t("粉色"),
    purple: t("紫色"),
    cyan: t("青色"),
    red: t("红色"),
    orange: t("橙色"),
    gray: t("灰色"),
  };

  const { open, setOpen, triggerRef, scrollRef, returnFocus, restoreFocus } = useEditorPopover();

  const handleChoose = (color: HighlightColor | null) => {
    onSelectColor(color);
    returnFocus.current = editorTarget ?? null;
    setOpen(false);
  };

  return (
    <EditorDialogTrigger
      isOpen={open}
      onOpenChange={(open) => {
        returnFocus.current = null;
        setOpen(open);
      }}
    >
      <Button
        ref={triggerRef}
        aria-haspopup="dialog"
        aria-label={t("荧光笔高亮")}
        className="tw-toolbar-btn tw-toolbar-btn-hl"
        data-active={activeColor !== null ? "true" : "false"}
        isDisabled={disabled}
      >
        <Highlighter size={15} aria-hidden="true" />
        <span className="tw-hl-indicator" data-color={activeColor ?? "yellow"} aria-hidden="true" />
      </Button>
      <Popover
        className="tw-popover"
        placement="bottom start"
        offset={8}
        scrollRef={scrollRef}
        restoreFocus={restoreFocus}
      >
        <Dialog ref={scrollRef} className="tw-popover-dialog" aria-label={t("选择荧光笔颜色")}>
          <p className="tw-popover-title">{t("七色荧光笔")}</p>
          <div className="tw-hl-grid" role="group" aria-label={t("高亮颜色列表")}>
            {HIGHLIGHT_COLORS.map((color) => {
              const label = HIGHLIGHT_LABELS[color];
              const isSelected = activeColor === color;
              return (
                <button
                  key={color}
                  type="button"
                  disabled={disabled}
                  className="tw-hl-swatch-btn"
                  data-active={isSelected ? "true" : "false"}
                  aria-label={t("{label}高亮", { label })}
                  aria-pressed={isSelected}
                  onClick={() => handleChoose(color)}
                >
                  <span className="tw-hl-dot" data-color={color} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            disabled={disabled}
            className="tw-hl-clear-btn"
            onClick={() => handleChoose(null)}
          >
            <Eraser size={13} aria-hidden="true" />
            <span>{t("清除高亮")}</span>
          </button>
        </Dialog>
      </Popover>
    </EditorDialogTrigger>
  );
}
