import {
  flattenTreeNodes,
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
import { type ReactNode, useMemo } from "react";

interface ViewRenderFlags {
  allowHighlight: boolean;
  allowTreeBlock: boolean;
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
  const urlNode = node.getChild("URL");
  const url = urlNode ? source.slice(urlNode.from, urlNode.to).trim() : "";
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

  if (isSafeUrl(url)) {
    return (
      <a key={key} href={url} target="_blank" rel="noopener noreferrer">
        {labelChildren.length > 0 ? labelChildren : url}
      </a>
    );
  }

  return (
    <span key={key} className="tw-view-unsafe-link" title="已拦截不安全的链接协议">
      {labelChildren.length > 0 ? labelChildren : url}
    </span>
  );
}

function renderImageNode(
  node: SyntaxNode,
  source: string,
  key: string,
  asFigure = false,
): ReactNode {
  const urlNode = node.getChild("URL");
  const url = urlNode ? source.slice(urlNode.from, urlNode.to).trim() : "";
  const linkMarks = node.getChildren("LinkMark");
  const openBracket = linkMarks[0];
  const closeBracket = linkMarks[1];
  const alt =
    openBracket && closeBracket
      ? source.slice(openBracket.to, closeBracket.from)
      : "";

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
      {`[已拦截不安全图片：${alt || url}]`}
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
    const contentStart = marker
      ? marker.to + (source[marker.to] === " " ? 1 : 0)
      : taskNode.from;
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
          aria-label={checked ? "已完成任务" : "未完成任务"}
        />
        <span>
          {renderInlineChildren(
            taskNode,
            source,
            flags,
            `${key}-t`,
            contentStart,
            taskNode.to,
          )}
          {restChildren}
        </span>
      </li>
    );
  }

  // Regular list item: unwrap single paragraph for clean inline list layout
  if (children.length === 1 && children[0]!.name === "Paragraph") {
    return (
      <li key={key}>
        {renderInlineChildren(children[0]!, source, flags, `${key}-p`)}
      </li>
    );
  }

  return (
    <li key={key}>
      {children.map((c, idx) => renderNode(c, source, flags, `${key}-${idx}`))}
    </li>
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
      <table className="tw-tree-table">
        <tbody>
          {rows.map((row, idx) => {
            const { node, prefix } = row;
            return (
              <tr key={`${key}-r-${idx}`} className={`tw-tree-row tw-tree-kind-${node.kind}`}>
                <td className="tw-tree-cell-name">
                  {prefix ? <span className="tw-tree-prefix">{prefix}</span> : null}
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
    </div>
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
      return getDirectChildren(node).map((c, idx) =>
        renderNode(c, source, flags, `${key}-${idx}`),
      );

    case "ATXHeading1":
    case "SetextHeading1":
      return <h1 key={key}>{renderHeadingContent(node, source, flags, key)}</h1>;
    case "ATXHeading2":
    case "SetextHeading2":
      return <h2 key={key}>{renderHeadingContent(node, source, flags, key)}</h2>;
    case "ATXHeading3":
    case "SetextHeading3":
      return <h3 key={key}>{renderHeadingContent(node, source, flags, key)}</h3>;
    case "ATXHeading4":
      return <h4 key={key}>{renderHeadingContent(node, source, flags, key)}</h4>;
    case "ATXHeading5":
      return <h5 key={key}>{renderHeadingContent(node, source, flags, key)}</h5>;
    case "ATXHeading6":
      return <h6 key={key}>{renderHeadingContent(node, source, flags, key)}</h6>;

    case "Paragraph": {
      const children = getDirectChildren(node);
      if (children.length === 1 && children[0]!.name === "Image") {
        const imgNode = children[0]!;
        const before = source.slice(node.from, imgNode.from).trim();
        const after = source.slice(imgNode.to, node.to).trim();
        if (!before && !after) {
          return renderImageNode(imgNode, source, `${key}-fig`, true);
        }
      }
      return <p key={key}>{renderInlineChildren(node, source, flags, key)}</p>;
    }

    case "Blockquote":
      return (
        <blockquote key={key}>
          {getDirectChildren(node)
            .filter((c) => c.name !== "QuoteMark")
            .map((c, idx) => renderNode(c, source, flags, `${key}-${idx}`))}
        </blockquote>
      );

    case "FencedCode": {
      const codeTextNode = node.getChild("CodeText");
      const infoNode = node.getChild("CodeInfo");
      const lang = infoNode ? source.slice(infoNode.from, infoNode.to).trim() : undefined;
      const code = codeTextNode ? source.slice(codeTextNode.from, codeTextNode.to) : "";
      if (flags.allowTreeBlock && lang?.toLowerCase() === "tree") {
        const treeTable = renderTreeBlockTable(code, key);
        if (treeTable) return treeTable;
      }
      return (
        <pre key={key} data-lang={lang}>
          <code>{code}</code>
        </pre>
      );
    }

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
          {getDirectChildren(node).map((c, idx) =>
            renderNode(c, source, flags, `${key}-${idx}`),
          )}
        </ul>
      );

    case "OrderedList":
      return (
        <ol key={key}>
          {getDirectChildren(node).map((c, idx) =>
            renderNode(c, source, flags, `${key}-${idx}`),
          )}
        </ol>
      );

    case "ListItem":
      return renderListItem(node, source, flags, key);

    case "Table": {
      const children = getDirectChildren(node);
      const header = children.find((c) => c.name === "TableHeader");
      const rows = children.filter((c) => c.name === "TableRow");
      return (
        <table key={key}>
          {header ? (
            <thead>
              <tr>
                {getDirectChildren(header)
                  .filter((c) => c.name === "TableCell")
                  .map((cell, idx) => (
                    <th key={`${key}-th-${idx}`}>
                      {renderInlineChildren(cell, source, flags, `${key}-th-${idx}`)}
                    </th>
                  ))}
              </tr>
            </thead>
          ) : null}
          {rows.length > 0 ? (
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={`${key}-tr-${rIdx}`}>
                  {getDirectChildren(row)
                    .filter((c) => c.name === "TableCell")
                    .map((cell, cIdx) => (
                      <td key={`${key}-td-${rIdx}-${cIdx}`}>
                        {renderInlineChildren(
                          cell,
                          source,
                          flags,
                          `${key}-td-${rIdx}-${cIdx}`,
                        )}
                      </td>
                    ))}
                </tr>
              ))}
            </tbody>
          ) : null}
        </table>
      );
    }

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
      return renderImageNode(node, source, key);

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
 * Defaults to strict CommonMark + GFM; non-GFM extensions (7-color highlighter,
 * CJK punctuation-adjacent emphasis) activate only when passed via `plugins`.
 */
export function ThatsWriteView({
  value,
  plugins,
  className,
  ariaLabel = "只读 Markdown 预览",
}: ThatsWriteViewProps) {
  const allowHighlight = hasPlugin(plugins, HIGHLIGHT_PLUGIN_NAME);
  const allowTreeBlock = hasPlugin(plugins, TREE_BLOCK_PLUGIN_NAME);
  const pluginKey = (plugins ?? []).map((p) => p.name).join("\0");

  const rendered = useMemo(() => {
    const normalized = value.replace(/\r\n?/g, "\n");
    const extraExtensions = getPluginMarkdownExtensions(plugins);
    const tree = parseMarkdown(normalized, extraExtensions);
    return renderNode(tree.topNode, normalized, { allowHighlight, allowTreeBlock }, "twv");
  }, [value, allowHighlight, allowTreeBlock, pluginKey, plugins]);

  const rootClassName = className ? `tw-view ${className}` : "tw-view";

  return (
    <article className={rootClassName} aria-label={ariaLabel}>
      {rendered}
    </article>
  );
}
