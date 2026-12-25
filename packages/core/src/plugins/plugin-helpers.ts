import type { MarkdownConfig } from "@lezer/markdown";
import type { ThatsWritePlugin } from "../types.js";
import { cjkEmphasisPlugin } from "./cjk-emphasis-plugin.js";
import { highlightPlugin } from "./highlight-plugin.js";
import { treeBlockPlugin } from "./tree-block-plugin.js";

/**
 * Convenience preset containing ThatsWrite's recommended non-GFM syntax plugins:
 * 7-color highlighter + CJK punctuation-adjacent emphasis + `tree` block table renderer.
 */
export const recommendedPlugins: readonly ThatsWritePlugin[] = [
  highlightPlugin(),
  cjkEmphasisPlugin(),
  treeBlockPlugin(),
];

/**
 * Returns true if a plugin with the given name is present in `plugins`.
 */
export function hasPlugin(plugins: readonly ThatsWritePlugin[] | undefined, name: string): boolean {
  if (!plugins || plugins.length === 0) return false;
  return plugins.some((plugin) => plugin.name === name);
}

/**
 * Collects all Lezer Markdown extensions contributed by the given plugins.
 */
export function getPluginMarkdownExtensions(
  plugins: readonly ThatsWritePlugin[] | undefined,
): MarkdownConfig[] {
  if (!plugins || plugins.length === 0) return [];
  return plugins.flatMap((plugin) => plugin.markdownExtensions ?? []);
}
