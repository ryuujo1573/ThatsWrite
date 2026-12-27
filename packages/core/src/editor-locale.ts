import { StateEffect, type Transaction } from "@codemirror/state";
import { subscribeLocale } from "./i18n.js";

/** Invalidate translated attributes and viewport decorations without changing the document. */
export const refreshLocale = StateEffect.define<string>();

export function localeChanged(tr: Transaction) {
  return tr.effects.some((effect) => effect.is(refreshLocale));
}

// Fence widgets can outlive many transactions. Update their controls in place,
// including in-flight previews, without disturbing native focus or scroll.
const bindings = new WeakMap<HTMLElement, () => void>();

export function bindWidgetLocale(dom: HTMLElement, render: () => void) {
  render();
  bindings.set(dom, subscribeLocale(render));
}

export function unbindWidgetLocale(dom: HTMLElement) {
  bindings.get(dom)?.();
  bindings.delete(dom);
}
