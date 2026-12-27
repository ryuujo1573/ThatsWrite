import {
  t,
  getLocale,
  CALLOUT_LABELS,
  CALLOUT_PLUGIN_NAME,
  CODE_BLOCK_PLUGIN_NAME,
  MATH_BLOCK_PLUGIN_NAME,
  MERMAID_BLOCK_PLUGIN_NAME,
  OUTLINE_PLUGIN_NAME,
  TASK_LIST_PLUGIN_NAME,
  WRITING_STATS_PLUGIN_NAME,
  collectHeadings,
  computeWritingStats,
  flattenTreeNodes,
  formatWritingStats,
  getCalloutHeader,
  getLinkDestination,
  getTaskProgress,
  isCodeBlockSupported,
  mountMathBlock,
  mountMermaidBlock,
  resolveHeading,
  type OutlineHeading,
  getPluginMarkdownExtensions,
  HIGHLIGHT_PLUGIN_NAME,
  hasPlugin,
  isSafeUrl,
  parseMarkdown,
  parseTreeBlock,
  resolveHighlightColor,
  TREE_BLOCK_PLUGIN_NAME,
  type ThatsWritePlugin,
  type TreeNodeKind,
} from "@thatswrite/core";
import { type ReactNode, useCallback, useId, useMemo, useRef } from "react";
import { useLocale } from "../hooks/use-locale.js";
import { OutlinePopover } from "../components/OutlinePopover.js";
import { CodeBlock } from "./CodeBlock.js";
import { ScrollableBlock } from "./ScrollableBlock.js";

interface ViewRenderFlags {
  allowImage: (url: string) => boolean;
  allowHighlight: boolean;
  allowTreeBlock: boolean;
  allowCallout: boolean;
  allowCode: boolean;
  syntaxHighlight: boolean;
  allowMath: boolean;
  allowMermaid: boolean;
  outline?: {
    headings: readonly OutlineHeading[];
    id: (position: number) => string;
    navigate: (heading: OutlineHeading) => HTMLElement | null;
  };
}

const TREE_KIND_ICONS: Record<TreeNodeKind, string> = {
  root: "◈",
  folder: "▸",
  file: "•",
  pair: "◦",
  ellipsis: "…",
};

type ParsedTree = ReturnType<typeof parseMarkdown>;
type SyntaxNode = ParsedTree["topNode"];

export interface ThatsWriteViewProps {
  value: string;
  plugins?: readonly ThatsWritePlugin[];
  className?: string;
  ariaLabel?: string;
}

const SKIPPED_MARK_NODES = new Set([
  "HeaderMark",
  "QuoteMark",
  "ListMark",
  "EmphasisMark",
  "StrikethroughMark",
  "CodeMark",
  "HighlightMark",
  "HighlightAttr",
  "TableDelimiter",
]);

function getDirectChildren(node: SyntaxNode): SyntaxNode[] {
  const result: SyntaxNode[] = [];
  let child = node.firstChild;
  while (child) {
    result.push(child);
    child = child.nextSibling;
  }
  return result;
}

function renderInlineChildren(
  node: SyntaxNode,
  source: string,
  flags: ViewRenderFlags,
  keyPrefix: string,
  startOffset = node.from,
  endOffset = node.to,
): ReactNode[] {
  const children = getDirectChildren(node);
  const out: ReactNode[] = [];
  let cursor = startOffset;
  let idx = 0;

  for (const child of children) {
    if (child.to <= startOffset || child.from >= endOffset) continue;
    const clampedFrom = Math.max(child.from, startOffset);
    if (clampedFrom > cursor) {
      out.push(source.slice(cursor, clampedFrom));
    }

    if (!SKIPPED_MARK_NODES.has(child.name)) {
      const rendered = renderNode(child, source, flags, `${keyPrefix}-${idx++}`);
      if (rendered !== null) {
        out.push(rendered);
      }
    }

    cursor = Math.min(child.to, endOffset);
  }

  if (endOffset > cursor) {
    out.push(source.slice(cursor, endOffset));
  }
  return out;
}

function renderHeadingContent(
  node: SyntaxNode,
  source: string,
  flags: ViewRenderFlags,
  keyPrefix: string,
): ReactNode[] {
  const headerMark = node.getChild("HeaderMark");
  if (node.name.startsWith("SetextHeading") && headerMark) {
    const end = source.lastIndexOf("\n", headerMark.from);
    return renderInlineChildren(node, source, flags, keyPrefix, node.from, end);
  }
  let contentStart = node.from;
  if (headerMark) {
    contentStart = headerMark.to;
    while (contentStart < node.to && source[contentStart] === " ") {
      contentStart++;
    }
  }
  let contentEnd = node.to;
  // Trim trailing ATX closing hashes if present
  const marks = node.getChildren("HeaderMark");
  if (marks.length > 1) {
    const closing = marks[marks.length - 1]!;
    contentEnd = closing.from;
    while (contentEnd > contentStart && source[contentEnd - 1] === " ") {
      contentEnd--;
    }
  }
  return renderInlineChildren(node, source, flags, keyPrefix, contentStart, contentEnd);
}

function renderLinkNode(
  node: SyntaxNode,
  source: string,
  flags: ViewRenderFlags,
  key: string,
): ReactNode {
  const raw = source.slice(node.from, node.to);
  const url = getLinkDestination(node, source);
  const linkMarks = node.getChildren("LinkMark");

  // Compute label range between opening `[` and closing `]`
  const openBracket = linkMarks[0];
  const closeBracket = linkMarks[1];
  const labelStart = openBracket ? openBracket.to : node.from + 1;
  const labelEnd = closeBracket ? closeBracket.from : node.to;
  const labelChildren = renderInlineChildren(
    node,
    source,
    flags,
    `${key}-lbl`,
    labelStart,
    labelEnd,
  );

  if (!url) {
    return raw;
  }

  if (url.startsWith("#") && flags.outline) {
    const { headings, id, navigate } = flags.outline;
    const heading = resolveHeading(headings, url);
    if (!heading) {
      return (
        <span key={key} className="tw-missing-anchor" title={t("未找到章节 {url}", { url })}>
          {labelChildren.length > 0 ? labelChildren : url}
        </span>
      );
    }
    return (
      <a
        key={key}
        href={`#${id(heading.from)}`}
        onClick={(event) => {
          event.preventDefault();
          navigate(heading);
        }}
      >
        {labelChildren.length > 0 ? labelChildren : url}
      </a>
    );
  }

  if (isSafeUrl(url)) {
    return (
      <a key={key} href={url} target="_blank" rel="noopener noreferrer">
        {labelChildren.length > 0 ? labelChildren : url}
      </a>
    );
  }

  return (
    <span key={key} className="tw-view-unsafe-link" title={t("已拦截不安全的链接协议")}>
      {labelChildren.length > 0 ? labelChildren : url}
    </span>
  );
}

function renderImageNode(
  node: SyntaxNode,
  source: string,
  flags: ViewRenderFlags,
  key: string,
  asFigure = false,
): ReactNode {
  const urlNode = node.getChild("URL");
  const url = urlNode ? source.slice(urlNode.from, urlNode.to).trim() : "";
  const linkMarks = node.getChildren("LinkMark");
  const openBracket = linkMarks[0];
  const closeBracket = linkMarks[1];
  const alt = openBracket && closeBracket ? source.slice(openBracket.to, closeBracket.from) : "";

  if (!flags.allowImage(url)) return source.slice(node.from, node.to);
  if (isSafeUrl(url, { allowDataImage: true })) {
    if (asFigure) {
      return (
        <figure key={key}>
          <img src={url} alt={alt} loading="lazy" />
          {alt ? <figcaption>{alt}</figcaption> : null}
        </figure>
      );
    }
    return (
      <span key={key} className="tw-image-card">
        <img src={url} alt={alt} loading="lazy" />
        {alt ? <span className="tw-image-caption">{alt}</span> : null}
      </span>
    );
  }

  return (
    <span key={key} className="tw-image-fallback">
      {t("[已拦截不安全图片：{alt}]", { alt: alt || url })}
    </span>
  );
}

function renderListItem(
  node: SyntaxNode,
  source: string,
  flags: ViewRenderFlags,
  key: string,
): ReactNode {
  const children = getDirectChildren(node).filter((c) => c.name !== "ListMark");
  const taskNode = children.find((c) => c.name === "Task");
  if (taskNode) {
    const marker = taskNode.getChild("TaskMarker");
    const markerText = marker ? source.slice(marker.from, marker.to) : "[ ]";
    const checked = markerText.toLowerCase() === "[x]";
    const contentStart = marker ? marker.to + (source[marker.to] === " " ? 1 : 0) : taskNode.from;
    const restChildren = children
      .filter((c) => c !== taskNode)
      .map((c, idx) => renderNode(c, source, flags, `${key}-sub-${idx}`));

    return (
      <li
        key={key}
        className={checked ? "tw-view-task-item tw-view-task-done" : "tw-view-task-item"}
      >
        <input
          type="checkbox"
          className="tw-task-checkbox"
          checked={checked}
          readOnly
          disabled
          aria-label={checked ? t("已完成任务") : t("未完成任务")}
        />
        <div>
          <span>
            {renderInlineChildren(taskNode, source, flags, `${key}-t`, contentStart, taskNode.to)}
          </span>
          {restChildren}
        </div>
      </li>
    );
  }

  // Regular list item: unwrap single paragraph for clean inline list layout
  if (children.length === 1 && children[0]!.name === "Paragraph") {
    return <li key={key}>{renderInlineChildren(children[0]!, source, flags, `${key}-p`)}</li>;
  }

  return (
    <li key={key}>{children.map((c, idx) => renderNode(c, source, flags, `${key}-${idx}`))}</li>
  );
}

function renderTreeBlockTable(code: string, key: string): ReactNode | null {
  const treeNodes = parseTreeBlock(code);
  const rows = flattenTreeNodes(treeNodes);
  if (rows.length === 0) return null;

  const hasComments = rows.some((row) => Boolean(row.node.comment));

  return (
    <div key={key} className="tw-tree-block">
      <div className="tw-tree-header">
        <span className="tw-tree-badge">TREE</span>
      </div>
      <ScrollableBlock label={t("目录树，横向滚动")}>
        <table className="tw-tree-table">
          <tbody>
            {rows.map((row, idx) => {
              const { node, prefix } = row;
              return (
                <tr key={`${key}-r-${idx}`} className={`tw-tree-row tw-tree-kind-${node.kind}`}>
                  <td className="tw-tree-cell-name">
                    {prefix ? (
                      <span className="tw-tree-prefix" aria-hidden="true">
                        {prefix}
                      </span>
                    ) : null}
                    <span className="tw-tree-icon" aria-hidden="true">
                      {TREE_KIND_ICONS[node.kind]}
                    </span>
                    <span className="tw-tree-label">{node.label}</span>
                    {node.value !== undefined ? (
                      <>
                        <span className="tw-tree-sep">: </span>
                        <span className="tw-tree-value">{node.value}</span>
                      </>
                    ) : null}
                  </td>
                  {hasComments ? (
                    <td className="tw-tree-cell-comment">{node.comment ?? ""}</td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollableBlock>
    </div>
  );
}

function FencePreview({ language, source }: { language: "math" | "mermaid"; source: string }) {
  // React 19 runs the ref cleanup before the next mount, including core's sibling fit button.
  const ref = useCallback(
    (container: HTMLDivElement | null) => {
      if (!container) return;
      const mount = language === "math" ? mountMathBlock : mountMermaidBlock;
      return mount(container, source);
    },
    [language, source],
  );
  return (
    <div className={`tw-${language}-block`}>
      <div className={`tw-${language}-content`} ref={ref}>
        {source}
      </div>
    </div>
  );
}

function renderQuote(node: SyntaxNode, source: string, flags: ViewRenderFlags, key: string) {
  const header = flags.allowCallout ? getCalloutHeader(node, source) : null;
  const children = getDirectChildren(node)
    .filter((child) => child.name !== "QuoteMark")
    .map((child, index) => {
      const childKey = `${key}-${index}`;
      // The header and the first body line can share a single Paragraph.
      if (header && index === 0) {
        const newline = source.indexOf("\n", header.to);
        if (newline < 0 || newline >= child.to) return null;
        return (
          <p key={childKey}>{renderInlineChildren(child, source, flags, childKey, newline + 1)}</p>
        );
      }
      return renderNode(child, source, flags, childKey);
    });
  if (!header) return <blockquote key={key}>{children}</blockquote>;
  return (
    <aside key={key} className="tw-callout" data-callout={header.kind}>
      <div className="tw-callout-title">{CALLOUT_LABELS[header.kind]}</div>
      {children}
    </aside>
  );
}

function renderFence(node: SyntaxNode, source: string, flags: ViewRenderFlags, key: string) {
  const info = node.getChild("CodeInfo");
  const lang = info ? source.slice(info.from, info.to).trim() : undefined;
  const topLevel = node.parent?.name === "Document";
  const close = node.lastChild;
  const closed = close?.name === "CodeMark" && close.from > node.from;
  const firstBreak = source.indexOf("\n", node.from);
  const end = closed ? source.lastIndexOf("\n", close.from) : node.to;
  // Exclude only structural newlines. Blank lines and indentation are part of the example.
  const code = topLevel
    ? firstBreak === -1 || firstBreak >= node.to
      ? ""
      : source.slice(firstBreak + 1, end)
    : node
        .getChildren("CodeText")
        .map((text) => source.slice(text.from, text.to))
        .join("");
  if (topLevel && closed) {
    const language = lang?.toLowerCase();
    if (flags.allowTreeBlock && language === "tree") {
      const treeTable = renderTreeBlockTable(code, key);
      if (treeTable) return treeTable;
    }
    if (
      ((flags.allowMath && language === "math") ||
        (flags.allowMermaid && language === "mermaid")) &&
      code.trim()
    ) {
      return <FencePreview key={key} language={language} source={code} />;
    }
  }
  if (flags.allowCode && topLevel && isCodeBlockSupported(lang ?? "")) {
    return (
      <CodeBlock
        key={key}
        info={lang ?? ""}
        code={code}
        hasBodyLine={firstBreak !== -1 && firstBreak < end}
        syntaxHighlight={flags.syntaxHighlight}
      />
    );
  }
  return (
    <pre key={key} data-lang={lang}>
      <code>{code}</code>
    </pre>
  );
}

// Empty GFM cells have delimiters but no TableCell nodes. Keep their slots so
// pressing Tab in the editor cannot move preview text into the wrong column.
function renderTable(node: SyntaxNode, source: string, flags: ViewRenderFlags, key: string) {
  const header = node.getChild("TableHeader");
  const rule = node.getChild("TableDelimiter");
  if (!header || !rule) return source.slice(node.from, node.to);
  const alignment = source
    .slice(rule.from, rule.to)
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => {
      const text = cell.trim();
      if (text.endsWith(":")) return text.startsWith(":") ? "center" : "right";
      return text.startsWith(":") ? "left" : undefined;
    });
  function cells(row: SyntaxNode, rowKey: string) {
    const contents: Array<SyntaxNode | undefined> = [];
    let index = 0;
    for (const token of getDirectChildren(row)) {
      if (token.name === "TableDelimiter" && token.from !== row.from) index++;
      if (token.name === "TableCell") contents[index] = token;
    }
    const Cell = row.name === "TableHeader" ? "th" : "td";
    return alignment.map((align, col) => {
      const cell = contents[col];
      return (
        <Cell key={col} data-align={align} scope={Cell === "th" ? "col" : undefined}>
          {cell && renderInlineChildren(cell, source, flags, `${rowKey}-${col}`)}
        </Cell>
      );
    });
  }
  return (
    <ScrollableBlock key={key} label={t("表格，横向滚动")}>
      <table>
        <thead>
          <tr>{cells(header, key + "-header")}</tr>
        </thead>
        <tbody>
          {node.getChildren("TableRow").map((row, index) => (
            <tr key={index}>{cells(row, key + "-" + index)}</tr>
          ))}
        </tbody>
      </table>
    </ScrollableBlock>
  );
}

function renderNode(
  node: SyntaxNode,
  source: string,
  flags: ViewRenderFlags,
  key: string,
): ReactNode {
  switch (node.name) {
    case "Document":
      return getDirectChildren(node).map((c, idx) => renderNode(c, source, flags, `${key}-${idx}`));

    case "ATXHeading1":
    case "SetextHeading1":
    case "ATXHeading2":
    case "SetextHeading2":
    case "ATXHeading3":
    case "ATXHeading4":
    case "ATXHeading5":
    case "ATXHeading6": {
      const Heading = `h${node.name.at(-1)}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      return (
        <Heading
          key={key}
          id={flags.outline?.id(node.from)}
          data-tw-heading-offset={flags.outline ? node.from : undefined}
          tabIndex={flags.outline ? -1 : undefined}
        >
          {renderHeadingContent(node, source, flags, key)}
        </Heading>
      );
    }

    case "Paragraph": {
      const children = getDirectChildren(node);
      if (children.length === 1 && children[0]!.name === "Image") {
        const imgNode = children[0]!;
        const before = source.slice(node.from, imgNode.from).trim();
        const after = source.slice(imgNode.to, node.to).trim();
        if (!before && !after) {
          return renderImageNode(imgNode, source, flags, `${key}-fig`, true);
        }
      }
      return <p key={key}>{renderInlineChildren(node, source, flags, key)}</p>;
    }

    case "Blockquote":
      return renderQuote(node, source, flags, key);

    case "FencedCode":
      return renderFence(node, source, flags, key);

    case "CodeBlock":
      return (
        <pre key={key}>
          <code>{source.slice(node.from, node.to)}</code>
        </pre>
      );

    case "HorizontalRule":
      return <hr key={key} />;

    case "BulletList":
      return (
        <ul key={key}>
          {getDirectChildren(node).map((c, idx) => renderNode(c, source, flags, `${key}-${idx}`))}
        </ul>
      );

    case "OrderedList": {
      const mark = node.firstChild?.getChild("ListMark");
      const first = mark ? Number.parseInt(source.slice(mark.from, mark.to), 10) : 1;
      return (
        <ol key={key} start={Number.isFinite(first) && first !== 1 ? first : undefined}>
          {getDirectChildren(node).map((c, idx) => renderNode(c, source, flags, `${key}-${idx}`))}
        </ol>
      );
    }

    case "ListItem":
      return renderListItem(node, source, flags, key);

    case "Table":
      return renderTable(node, source, flags, key);

    case "StrongEmphasis":
      return <strong key={key}>{renderInlineChildren(node, source, flags, key)}</strong>;

    case "Emphasis":
      return <em key={key}>{renderInlineChildren(node, source, flags, key)}</em>;

    case "Strikethrough":
      return <del key={key}>{renderInlineChildren(node, source, flags, key)}</del>;

    case "InlineCode": {
      const marks = node.getChildren("CodeMark");
      const open = marks[0];
      const close = marks[marks.length - 1];
      const code =
        open && close && close !== open
          ? source.slice(open.to, close.from)
          : source.slice(node.from, node.to);
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (parent.name === "TableCell")
          return <code key={key}>{code.replaceAll("\\|", "|")}</code>;
      }
      return <code key={key}>{code}</code>;
    }

    case "Highlight": {
      if (!flags.allowHighlight) {
        return source.slice(node.from, node.to);
      }
      const afterSlice = source.slice(node.to, Math.min(source.length, node.to + 20));
      const { color } = resolveHighlightColor(afterSlice);
      return (
        <mark
          key={key}
          className={`tw-highlight tw-highlight-${color}`}
          data-highlight-color={color}
        >
          {renderInlineChildren(node, source, flags, key)}
        </mark>
      );
    }

    case "HighlightAttr":
      return null;

    case "Link":
      return renderLinkNode(node, source, flags, key);

    case "Image":
      return renderImageNode(node, source, flags, key);

    case "Autolink": {
      const raw = source.slice(node.from, node.to);
      const url = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
      if (isSafeUrl(url)) {
        return (
          <a key={key} href={url} target="_blank" rel="noopener noreferrer">
            {url}
          </a>
        );
      }
      return raw;
    }

    case "Escape":
      return source.slice(node.from + 1, node.to);

    case "HardBreak":
      return <br key={key} />;

    // Never execute raw HTML — render strictly as literal text
    case "HTMLBlock":
    case "HTMLTag":
      return source.slice(node.from, node.to);

    default:
      if (SKIPPED_MARK_NODES.has(node.name)) return null;
      return source.slice(node.from, node.to);
  }
}

/**
 * Readonly Markdown view powered by `@thatswrite/core`'s shared Lezer parser.
 * Extra renderers and document tools are activated only by explicit plugins.
 */
export function ThatsWriteView({ value, plugins, className, ariaLabel }: ThatsWriteViewProps) {
  const locale = useLocale();
  const article = useRef<HTMLElement>(null);
  const instanceId = useId();
  const rendered = useMemo(() => {
    const normalized = value.replace(/\r\n?/g, "\n");
    const tree = parseMarkdown(normalized, getPluginMarkdownExtensions(plugins));
    const id = (position: number) => `tw-${instanceId}-${position}`;
    const outline = hasPlugin(plugins, OUTLINE_PLUGIN_NAME)
      ? {
          headings: collectHeadings(normalized, tree),
          id,
          navigate(heading: OutlineHeading) {
            // Separate SSR roots can reuse an id. Also work inside shadow roots.
            const target = article.current?.querySelector<HTMLElement>(
              `[data-tw-heading-offset="${heading.from}"]`,
            );
            if (!target) return null;
            target.focus({ preventScroll: true });
            target.scrollIntoView?.({ block: "center" });
            return target;
          },
        }
      : undefined;
    const flags: ViewRenderFlags = {
      allowImage: (url) => !plugins?.some((plugin) => plugin.allowImagePreview?.(url) === false),
      allowHighlight: hasPlugin(plugins, HIGHLIGHT_PLUGIN_NAME),
      allowTreeBlock: hasPlugin(plugins, TREE_BLOCK_PLUGIN_NAME),
      allowCallout: hasPlugin(plugins, CALLOUT_PLUGIN_NAME),
      allowCode: hasPlugin(plugins, CODE_BLOCK_PLUGIN_NAME),
      syntaxHighlight: !plugins?.some((plugin) => plugin.allowCodeHighlight === false),
      allowMath: hasPlugin(plugins, MATH_BLOCK_PLUGIN_NAME),
      allowMermaid: hasPlugin(plugins, MERMAID_BLOCK_PLUGIN_NAME),
      outline,
    };
    const stats = hasPlugin(plugins, WRITING_STATS_PLUGIN_NAME)
      ? computeWritingStats(normalized, tree, undefined, {
          callouts: flags.allowCallout,
          wordLocale: getLocale(),
        })
      : null;
    const progress = hasPlugin(plugins, TASK_LIST_PLUGIN_NAME)
      ? getTaskProgress(normalized, tree)
      : null;
    return (
      <>
        {outline && <OutlinePopover headings={outline.headings} onNavigate={outline.navigate} />}
        {renderNode(tree.topNode, normalized, flags, "twv")}
        {stats || progress?.total ? (
          <div className="tw-writing-stats">
            {stats && <span>{t("全文 {stats}", { stats: formatWritingStats(stats) })}</span>}
            {progress && progress.total > 0 && (
              <span>
                {t("任务 {done}/{total}", { done: progress.done, total: progress.total })}
              </span>
            )}
          </div>
        ) : null}
      </>
    );
  }, [value, instanceId, plugins, locale]);

  const rootClassName = className ? `tw-view ${className}` : "tw-view";

  return (
    <article
      ref={article}
      className={rootClassName}
      aria-label={ariaLabel ?? t("只读 Markdown 预览")}
    >
      {rendered}
    </article>
  );
}
