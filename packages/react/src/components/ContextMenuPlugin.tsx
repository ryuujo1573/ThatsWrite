import {
  CONTEXT_MENU_PLUGIN_NAME,
  createContextMenuExtension,
  getLocale,
  subscribeLocale,
  t,
  type ContextMenuOptions,
  type ContextMenuSession,
  type ThatsWritePlugin,
} from "@thatswrite/core";
import { Bold, Code, Highlighter, Italic, Strikethrough } from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useLayoutEffect,
  useRef,
} from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider, Popover } from "react-aria-components";

export {
  CONTEXT_MENU_PLUGIN_NAME,
  type ContextMenuContext,
  type ContextMenuItem,
  type ContextMenuOptions,
} from "@thatswrite/core";

const icons = new Map([
  ["bold", Bold],
  ["italic", Italic],
  ["highlight", Highlighter],
  ["strikethrough", Strikethrough],
  ["inlineCode", Code],
]);

function ContextMenu({
  session,
  anchor,
  popover,
}: {
  session: ContextMenuSession;
  anchor: HTMLElement;
  popover: RefObject<HTMLDivElement | null>;
}) {
  const trigger = useRef(anchor);
  const scroll = useRef<HTMLDivElement>(null);
  const search = useRef({ text: "", time: 0 });
  // A small command list needs no collection or selection model. Keep the
  // shared React Aria popover for positioning, dismissal and focus containment.
  const choices = () =>
    Array.from(
      scroll.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:enabled') ?? [],
    );
  useLayoutEffect(() => {
    (choices()[0] ?? scroll.current)?.focus({ preventScroll: true });
  }, []);
  function navigate(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const buttons = choices();
    const current = buttons.findIndex((button) => button === event.target);
    const { key } = event;
    let next: HTMLButtonElement | undefined;
    if (key === "Tab") {
      event.preventDefault();
      session.close(true);
      return;
    }
    if (key === "Enter" || key === " ") {
      event.preventDefault();
      if (!event.repeat) buttons[current]?.click();
      return;
    }
    if (key === "Home") next = buttons[0];
    else if (key === "End") next = buttons.at(-1);
    else if (key === "ArrowDown") next = buttons[current + 1] ?? buttons[0];
    else if (key === "ArrowUp") next = buttons[current - 1] ?? buttons.at(-1);
    else if (key.length === 1) {
      const now = event.timeStamp;
      const previous = now - search.current.time < 600 ? search.current.text : "";
      const text = (previous + key).toLocaleLowerCase(getLocale());
      search.current = { time: now, text };
      const ordered = buttons.slice(current + 1).concat(buttons.slice(0, current + 1));
      next = ordered.find((button) =>
        button.textContent?.trim().toLocaleLowerCase(getLocale()).startsWith(text),
      );
    } else return;
    event.preventDefault();
    next?.focus();
  }
  return (
    <Popover
      ref={popover}
      className="tw-popover tw-context-menu"
      isOpen
      isNonModal
      triggerRef={trigger}
      scrollRef={scroll}
      placement="bottom start"
      offset={4}
      containerPadding={8}
      shouldFlip
      restoreFocus={() => null}
      onOpenChange={(open) => {
        if (!open) session.close();
      }}
    >
      <div
        role="menu"
        tabIndex={-1}
        ref={scroll}
        className="tw-context-menu-list"
        aria-label={t("编辑器右键菜单")}
        onKeyDown={navigate}
      >
        {session.items.map((item) => {
          const Icon = icons.get(item.id);
          return (
            <button
              key={item.id}
              role="menuitem"
              type="button"
              tabIndex={-1}
              className="tw-context-menu-item"
              disabled={item.disabled}
              aria-disabled={item.disabled || undefined}
              onClick={() => session.choose(item.id)}
              onPointerMove={(event) => {
                if (event.pointerType === "mouse" && !item.disabled)
                  event.currentTarget.focus({ preventScroll: true });
              }}
            >
              <span aria-hidden="true">{Icon && <Icon size={16} />}</span>
              {item.label}
            </button>
          );
        })}
      </div>
    </Popover>
  );
}

function present(session: ContextMenuSession) {
  const { view, coords } = session.context;
  const doc = view.dom.ownerDocument;
  const win = doc.defaultView;
  const anchor = doc.createElement("div");
  // An empty point in viewport coordinates. React Aria measures, flips and
  // constrains its portal independently of the editor's scrolling ancestors.
  anchor.style.position = "fixed";
  anchor.style.left = coords.x + "px";
  anchor.style.top = coords.y + "px";
  anchor.style.pointerEvents = "none";
  doc.body.append(anchor);
  const root = createRoot(anchor);
  const popover: RefObject<HTMLDivElement | null> = { current: null };
  root.render(
    <I18nProvider locale={getLocale()}>
      <ContextMenu session={session} anchor={anchor} popover={popover} />
    </I18nProvider>,
  );

  const dismissOutside = (event: Event) => {
    if (!popover.current || !event.composedPath().includes(popover.current)) session.close();
  };
  const close = () => session.close();
  const keydown = (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    if (
      event.key === "Escape" ||
      event.key === "Tab" ||
      event.key === "ContextMenu" ||
      (event.key === "F10" && event.shiftKey)
    ) {
      event.preventDefault();
      event.stopPropagation();
      session.close(true);
    }
  };
  const unsubscribe = subscribeLocale(close);
  doc.addEventListener("keydown", keydown, true);
  doc.addEventListener("pointerdown", dismissOutside, true);
  doc.addEventListener("contextmenu", dismissOutside, true);
  doc.addEventListener("focusin", dismissOutside, true);
  win?.addEventListener("scroll", dismissOutside, true);
  win?.addEventListener("resize", close);
  win?.addEventListener("blur", close);
  return () => {
    unsubscribe();
    doc.removeEventListener("keydown", keydown, true);
    doc.removeEventListener("pointerdown", dismissOutside, true);
    doc.removeEventListener("contextmenu", dismissOutside, true);
    doc.removeEventListener("focusin", dismissOutside, true);
    win?.removeEventListener("scroll", dismissOutside, true);
    win?.removeEventListener("resize", close);
    win?.removeEventListener("blur", close);
    anchor.remove();
    // setPlugins/destroy may run in a host component's React commit.
    queueMicrotask(() => root.unmount());
  };
}

/** Opt in per editor. No additional provider or component wrapper is needed. */
export function contextMenuPlugin(options: ContextMenuOptions = {}): ThatsWritePlugin {
  return {
    name: CONTEXT_MENU_PLUGIN_NAME,
    cmExtensions: [createContextMenuExtension(options, present)],
  };
}
