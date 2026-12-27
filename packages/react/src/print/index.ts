import type { ThatsWritePlugin } from "@thatswrite/core";

export { PrintButton, type PrintButtonProps } from "./PrintButton.js";

/** Hosts mount PrintButton only while this tool is enabled. */
export function printPlugin(): ThatsWritePlugin {
  return { name: "print" };
}
