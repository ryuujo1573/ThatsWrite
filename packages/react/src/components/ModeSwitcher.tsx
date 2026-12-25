import type { EditorMode } from "@thatswrite/core";
import { Code2, Eye, Sparkles } from "lucide-react";

interface ModeOption {
  value: EditorMode;
  label: string;
  tooltip: string;
}

const MODE_OPTIONS: readonly ModeOption[] = [
  {
    value: "pure",
    label: "纯编辑",
    tooltip: "纯编辑模式：所见即所得，隐藏 Markdown 语法符号，自动保护排版",
  },
  {
    value: "live",
    label: "实时预览",
    tooltip: "实时预览模式：光标所在语法节点展开轻色标记并铺弱底色，移开自动折叠",
  },
  {
    value: "source",
    label: "源代码",
    tooltip: "源代码模式：完整显示原始 Markdown 文本与轻色语法高亮",
  },
] as const;

export interface ModeSwitcherProps {
  mode: EditorMode;
  onChange: (mode: EditorMode) => void;
}

/**
 * Three-mode editor switcher (`纯编辑` / `实时预览` / `源代码`).
 * Collapses text labels to icons on narrow containers via CSS `@container`.
 */
export function ModeSwitcher({ mode, onChange }: ModeSwitcherProps) {
  return (
    <div className="tw-mode-switcher" role="group" aria-label="编辑模式切换">
      {MODE_OPTIONS.map((option) => {
        const isActive = mode === option.value;
        return (
          <button
            key={option.value}
            type="button"
            className="tw-mode-btn"
            aria-pressed={isActive}
            aria-label={option.label}
            title={option.tooltip}
            data-mode={option.value}
            onClick={() => onChange(option.value)}
          >
            {option.value === "pure" ? (
              <Sparkles size={13} aria-hidden="true" />
            ) : option.value === "live" ? (
              <Eye size={13} aria-hidden="true" />
            ) : (
              <Code2 size={13} aria-hidden="true" />
            )}
            <span className="tw-mode-label">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
