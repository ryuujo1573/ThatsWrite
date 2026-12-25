import { type ReactElement, useEffect, useRef, useState } from "react";

/** Keep the table semantic and leave scrolling to the browser, including arrow keys. */
export function ScrollableBlock({ label, children }: { label: string; children: ReactElement }) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);

  useEffect(() => {
    const scroller = ref.current;
    const table = scroller?.firstElementChild;
    const Observer = scroller?.ownerDocument.defaultView?.ResizeObserver;
    if (!scroller || !table || !Observer) return;

    // Both host resizing and content changes (including loaded fonts) can change overflow.
    const observer = new Observer(() => {
      setOverflow(scroller.clientWidth > 0 && scroller.scrollWidth > scroller.clientWidth);
    });
    observer.observe(scroller);
    observer.observe(table);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className="tw-table-scroll"
      role={overflow ? "region" : undefined}
      aria-label={overflow ? label : undefined}
      tabIndex={overflow ? 0 : undefined}
    >
      {children}
    </div>
  );
}
