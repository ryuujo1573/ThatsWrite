import { CjkEmphasisExtension } from "../markdown/cjk-emphasis-extension.js";
import type { ThatsWritePlugin } from "../types.js";

export const CJK_EMPHASIS_PLUGIN_NAME = "cjk-emphasis";

/**
 * Built-in plugin enabling CJK punctuation-adjacent `*` / `**` / `***` emphasis
 * (e.g. `中文**“加粗”**中文`, `中文*“斜体”*中文`).
 */
export function cjkEmphasisPlugin(): ThatsWritePlugin {
  return {
    name: CJK_EMPHASIS_PLUGIN_NAME,
    markdownExtensions: [CjkEmphasisExtension],
  };
}
