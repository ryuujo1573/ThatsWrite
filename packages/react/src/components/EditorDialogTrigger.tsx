import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { DialogTrigger } from "react-aria-components";

/** Set to true while a host modal owns focus. Editors and views stay mounted. */
export const SuspendEditorPopovers = createContext(false);

const ToolbarPopovers = createContext<{
  active: string | null;
  setActive: Dispatch<SetStateAction<string | null>>;
  focusTarget: RefObject<(() => HTMLElement | null) | null>;
} | null>(null);

export function ToolbarPopoverGroup({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<string | null>(null);
  const focusTarget = useRef<(() => HTMLElement | null) | null>(null);
  return <ToolbarPopovers value={{ active, setActive, focusTarget }}>{children}</ToolbarPopovers>;
}

/** Standalone controls and the read-only view keep independent open state. */
export function useEditorPopover() {
  const group = useContext(ToolbarPopovers);
  const id = useId();
  const [localOpen, setLocalOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const open = group ? group.active === id : localOpen;
  const focusTarget = group?.focusTarget;

  useEffect(() => {
    // A virtual press may defer focus beyond removal of the previous
    // dialog. Keep Escape reachable without disturbing an autofocused input.
    if (!open || !focusTarget) return;
    queueMicrotask(() => {
      const dialog = scrollRef.current;
      if (
        dialog &&
        focusTarget.current?.() === dialog &&
        dialog.ownerDocument.activeElement === dialog.ownerDocument.body
      ) {
        dialog.focus({ preventScroll: true });
      }
    });
  }, [open, focusTarget]);

  function setOpen(next: boolean) {
    if (!group) return setLocalOpen(next);
    if (next) {
      // React Aria restores focus on the next frame. A superseded dialog
      // must resolve the latest destination, even after a rapid Escape.
      group.focusTarget.current = () =>
        scrollRef.current ?? returnFocus.current ?? triggerRef.current;
    }
    group.setActive((current) => (next ? id : current === id ? null : current));
  }

  function restoreFocus() {
    const target = focusTarget?.current?.() ?? null;
    const toolbar = target?.closest(".tw-toolbar");
    if (target && toolbar && target.matches('[aria-haspopup="dialog"]')) {
      // On keyboard re-entry Toolbar may redirect focus to the previous
      // trigger. Correct only that redirect, never a host's focus change.
      queueMicrotask(() => {
        const focused = target.ownerDocument.activeElement;
        if (
          focused !== target &&
          focused?.matches('[aria-haspopup="dialog"]') &&
          toolbar.contains(focused) &&
          focusTarget?.current?.() === target
        ) {
          target.focus({ preventScroll: true });
        }
      });
    }
    return target;
  }

  return {
    open,
    setOpen,
    triggerRef,
    scrollRef,
    returnFocus,
    restoreFocus: group ? restoreFocus : returnFocus,
  };
}

export function EditorDialogTrigger({
  isOpen,
  onOpenChange,
  ...props
}: ComponentProps<typeof DialogTrigger>) {
  const suspended = useContext(SuspendEditorPopovers);
  // A programmatic host action has no outside pointer event for React Aria
  // to dismiss on. Close through each trigger's normal cleanup path.
  useLayoutEffect(() => {
    if (suspended && isOpen) onOpenChange?.(false);
  }, [isOpen, onOpenChange, suspended]);

  return (
    <DialogTrigger
      {...props}
      isOpen={!suspended && isOpen}
      onOpenChange={suspended ? undefined : onOpenChange}
    />
  );
}
