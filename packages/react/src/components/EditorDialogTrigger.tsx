import { createContext, useContext, useLayoutEffect, type ComponentProps } from "react";
import { DialogTrigger } from "react-aria-components";

/** Set to true while a host modal owns focus. Editors and views stay mounted. */
export const SuspendEditorPopovers = createContext(false);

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
