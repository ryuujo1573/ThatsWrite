import {
  getEditorHeadings,
  goToHeading,
  insertHeadingLink,
  type OutlineHeading,
  type ThatsWriteEditorInstance,
} from "@thatswrite/core";
import { Link2, ListTree, Search } from "lucide-react";
import { useRef, useState } from "react";
import { Button, Dialog, DialogTrigger, Popover } from "react-aria-components";

type OutlineSource =
  | { view: ThatsWriteEditorInstance["view"] | null; readOnly: boolean }
  | {
      headings: readonly OutlineHeading[];
      onNavigate: (heading: OutlineHeading) => HTMLElement | null;
    };

export function OutlinePopover(props: OutlineSource) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const returnFocus = useRef<HTMLElement | null>(null);
  const view = "view" in props ? props.view : null;
  const items = "headings" in props ? props.headings : open && view ? getEditorHeadings(view) : [];
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? items.filter((item) => item.text.toLowerCase().includes(needle) || item.slug.includes(needle))
    : items;
  const current = view && items.findLast((item) => item.from <= view.state.selection.main.head);

  function navigate(heading: OutlineHeading) {
    if ("onNavigate" in props) returnFocus.current = props.onNavigate(heading);
    else if (view && goToHeading(view, heading)) returnFocus.current = view.contentDOM;
    setOpen(false);
  }

  function addLink(heading: OutlineHeading) {
    if (!view || view.state.readOnly) return;
    if (!insertHeadingLink(view, heading)) {
      setMessage("请先将光标放在正文或空行中，也可以选中一行内的文字作为链接。");
      return;
    }
    returnFocus.current = view.contentDOM;
    setOpen(false);
  }

  return (
    <DialogTrigger
      isOpen={open}
      onOpenChange={(value) => {
        returnFocus.current = null;
        setMessage("");
        setQuery("");
        setOpen(value);
      }}
    >
      <Button
        aria-label="文档大纲"
        className="tw-toolbar-btn tw-outline-trigger"
        isDisabled={"view" in props && !view}
      >
        <ListTree size={16} aria-hidden="true" />
        <span className="tw-tool-label">大纲</span>
      </Button>
      <Popover
        className="tw-popover"
        placement="bottom start"
        offset={8}
        restoreFocus={returnFocus}
      >
        <Dialog className="tw-popover-dialog tw-outline" aria-label="文档大纲">
          <div className="tw-tool-heading">
            <span>文档大纲</span>
            <span>{items.length} 个标题</span>
          </div>
          {items.length > 0 ? (
            <div className="tw-outline-search">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                aria-label="搜索标题"
                placeholder="搜索标题"
                value={query}
                onChange={(event) => {
                  setMessage("");
                  setQuery(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing && matches[0]) {
                    event.preventDefault();
                    navigate(matches[0]);
                  }
                }}
              />
            </div>
          ) : null}
          {message && (
            <p className="tw-form-error" role="status">
              {message}
            </p>
          )}
          <nav className="tw-outline-list" aria-label="章节导航">
            {matches.map((item) => (
              <div className="tw-outline-item" key={item.slug} data-level={needle ? 1 : item.level}>
                <button
                  type="button"
                  className="tw-tool-option"
                  onClick={() => navigate(item)}
                  aria-current={item === current ? "location" : undefined}
                  title={item.text + "  #" + item.slug}
                >
                  <span className="tw-outline-level">H{item.level}</span>
                  <span className="tw-outline-name">{item.text}</span>
                </button>
                {"view" in props && !props.readOnly ? (
                  <button
                    type="button"
                    className="tw-toolbar-btn"
                    onClick={() => addLink(item)}
                    title={"插入链接 #" + item.slug}
                    aria-label={"插入章节链接 #" + item.slug}
                  >
                    <Link2 size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ))}
            {!matches.length && (
              <span className="tw-tool-note">
                {needle ? "未找到匹配标题" : "添加标题后即可在这里跳转"}
              </span>
            )}
          </nav>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
