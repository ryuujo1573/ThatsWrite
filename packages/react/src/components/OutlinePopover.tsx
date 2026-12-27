import {
  t,
  getEditorHeadings,
  goToHeading,
  insertHeadingLink,
  type OutlineHeading,
  type ThatsWriteEditorInstance,
} from "@thatswrite/core";
import { Link2, ListTree, Search } from "lucide-react";
import { Fragment, useId, useState } from "react";
import { Button, Dialog, Popover } from "react-aria-components";
import { useLocale } from "../hooks/use-locale.js";
import { EditorDialogTrigger, useEditorPopover } from "./EditorDialogTrigger.js";
import { PopoverError } from "./LinkImagePopover.js";

type OutlineSource =
  | { view: ThatsWriteEditorInstance["view"] | null; readOnly: boolean }
  | {
      headings: readonly OutlineHeading[];
      onNavigate: (heading: OutlineHeading) => HTMLElement | null;
    };

export function OutlinePopover(props: OutlineSource) {
  useLocale();
  const { open, setOpen, triggerRef, scrollRef, returnFocus, restoreFocus } = useEditorPopover();
  const [query, setQuery] = useState("");
  const [failedSlug, setFailedSlug] = useState<string | null>(null);
  const errorId = useId();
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
      setFailedSlug(heading.slug);
      return;
    }
    returnFocus.current = view.contentDOM;
    setOpen(false);
  }

  return (
    <EditorDialogTrigger
      isOpen={open}
      onOpenChange={(value) => {
        returnFocus.current = null;
        setFailedSlug(null);
        setQuery("");
        setOpen(value);
      }}
    >
      <Button
        ref={triggerRef}
        aria-haspopup="dialog"
        aria-label={t("文档大纲")}
        className="tw-toolbar-btn tw-outline-trigger"
        isDisabled={"view" in props && !view}
      >
        <ListTree size={16} aria-hidden="true" />
        <span className="tw-tool-label">{t("大纲")}</span>
      </Button>
      <Popover
        className="tw-popover"
        placement="bottom start"
        offset={8}
        scrollRef={scrollRef}
        restoreFocus={restoreFocus}
      >
        <Dialog ref={scrollRef} className="tw-popover-dialog tw-outline" aria-label={t("文档大纲")}>
          <div className="tw-tool-heading">
            <span>{t("文档大纲")}</span>
            <span>{t("{n} 个标题", { n: items.length })}</span>
          </div>
          {items.length > 0 ? (
            <div className="tw-outline-search">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                aria-label={t("搜索标题")}
                placeholder={t("搜索标题")}
                value={query}
                onChange={(event) => {
                  setFailedSlug(null);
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
          <nav className="tw-outline-list" aria-label={t("章节导航")}>
            {matches.map((item) => (
              <Fragment key={item.slug}>
                <div
                  className="tw-outline-item"
                  data-level={needle ? 1 : item.level}
                  data-current={item === current || undefined}
                >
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
                      title={t("插入链接 #{slug}", { slug: item.slug })}
                      aria-label={t("插入章节链接 #{slug}", { slug: item.slug })}
                      aria-describedby={failedSlug === item.slug ? errorId : undefined}
                    >
                      <Link2 size={14} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
                {"view" in props && !props.readOnly && failedSlug === item.slug && (
                  <PopoverError
                    id={errorId}
                    feedback={t("请先将光标放在正文或空行中，也可以选中一行内的文字作为链接。")}
                  />
                )}
              </Fragment>
            ))}
            {!matches.length && (
              <span className="tw-tool-note">
                {needle ? t("未找到匹配标题") : t("添加标题后即可在这里跳转")}
              </span>
            )}
          </nav>
        </Dialog>
      </Popover>
    </EditorDialogTrigger>
  );
}
