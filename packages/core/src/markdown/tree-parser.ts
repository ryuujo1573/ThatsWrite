export type TreeNodeKind = "folder" | "file" | "ellipsis" | "pair" | "root";

export interface TreeNode {
  /** Display label (YAML key for `pair`, path/name for other kinds). */
  label: string;
  /** Optional value for YAML `key: value` entries. */
  value?: string;
  /** Optional trailing comment extracted from `\t# ...` or ` # ...` (excluding URL fragments). */
  comment?: string;
  /** Semantic node kind for icon and typography styling. */
  kind: TreeNodeKind;
  /** 0-based depth in the tree. */
  depth: number;
  /** Nested child nodes. */
  children: TreeNode[];
}

export interface FlatTreeRow {
  node: TreeNode;
  depth: number;
  /** Box-drawing tree prefix (e.g. `""`, `"├── "`, `"│   └── "`). */
  prefix: string;
  /** True if this node is the last sibling at its level. */
  isLast: boolean;
  /** For each ancestor level (1 .. depth-1), true if a vertical continuation bar `│` is needed. */
  ancestorHasNext: boolean[];
}

/**
 * Extracts an inline `# comment` preceded by whitespace (`\t` or space) outside quotes,
 * without mangling URL fragments like `https://example.com#section`.
 */
function extractInlineComment(rawLine: string): { content: string; comment?: string } {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < rawLine.length; i++) {
    const ch = rawLine[i]!;
    if (quote) {
      if (ch === "\\" && i + 1 < rawLine.length) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#" && i > 0) {
      const prev = rawLine[i - 1]!;
      if (prev === " " || prev === "\t") {
        const content = rawLine.slice(0, i).trimEnd();
        const comment = rawLine.slice(i + 1).trim();
        return comment ? { content, comment } : { content };
      }
    }
  }
  return { content: rawLine.trimEnd() };
}

interface RawLineInfo {
  leadingTabs: number;
  leadingSpaces: number;
  bulletCount: number;
  text: string;
  comment?: string;
}

function measureLeadingWhitespace(line: string): {
  leadingTabs: number;
  leadingSpaces: number;
  rest: string;
} {
  let i = 0;
  let leadingTabs = 0;
  let leadingSpaces = 0;
  while (i < line.length) {
    const ch = line[i]!;
    if (ch === "\t") {
      leadingTabs++;
      i++;
    } else if (ch === " ") {
      leadingSpaces++;
      i++;
    } else {
      break;
    }
  }
  return { leadingTabs, leadingSpaces, rest: line.slice(i) };
}

function stripBullets(rest: string): { bulletCount: number; text: string } {
  // Multi-level repeated `- ` syntax (e.g. `- - dome`, `- - - leaf`)
  const repeatedDash = /^((?:-\s+)+)(.*)$/.exec(rest);
  if (repeatedDash?.[1]) {
    const count = (repeatedDash[1].match(/-\s+/g) ?? []).length;
    return { bulletCount: count, text: (repeatedDash[2] ?? "").trim() };
  }

  // Standard single Markdown list bullet (`* ` or `+ `)
  const singleBullet = /^([*+])\s+(.*)$/.exec(rest);
  if (singleBullet) {
    return { bulletCount: 1, text: (singleBullet[2] ?? "").trim() };
  }

  return { bulletCount: 0, text: rest.trim() };
}

function classifyContent(text: string): {
  label: string;
  value?: string;
  kind: TreeNodeKind;
} {
  if (text === "..." || text === "…") {
    return { label: text, kind: "ellipsis" };
  }

  // Check YAML `key:` or `key: value` without splitting URL schemes (`scheme://...`)
  const colonIdx = text.indexOf(":");
  if (colonIdx > 0) {
    const afterColon = text.slice(colonIdx + 1);
    const isUrlScheme = afterColon.startsWith("//");
    const isYamlKeyOnly = afterColon.length === 0;
    const isYamlKeyValue = !isUrlScheme && /^\s+/.test(afterColon);

    if (isYamlKeyOnly) {
      const label = text.slice(0, colonIdx).trim();
      return { label, kind: "folder" };
    }
    if (isYamlKeyValue) {
      const label = text.slice(0, colonIdx).trim();
      const value = afterColon.trim();
      return { label, value, kind: "pair" };
    }
  }

  if (text.endsWith("/")) {
    return { label: text, kind: "folder" };
  }

  return { label: text, kind: "file" };
}

/**
 * Parses the body of a ` ```tree ` fenced code block into a hierarchical `TreeNode[]`.
 *
 * Supports all 4 formats (including mixed usage):
 * 1. Multi-level repeated `-` bullets (`viking://resources/` -> `  - INDEX.md` -> `  - - dome`)
 * 2. Standard indented Markdown lists (`- a` -> `  - b` -> `    - c`, supporting `-`, `*`, `+`)
 * 3. Pure indentation (Tab = 1 level, or auto-inferred space `tabSize >= 2` from first non-zero indent)
 * 4. YAML object & list trees (`key:`, `key: value`, `- item`, `- key: value`)
 *
 * Also extracts trailing `# comment` annotations (preserving URL `#fragments`).
 */
export function parseTreeBlock(source: string): TreeNode[] {
  const rawLines = source.replace(/\r\n?/g, "\n").split("\n");
  const parsedLines: RawLineInfo[] = [];

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const { content, comment } = extractInlineComment(rawLine);
    if (!content.trim()) continue;

    const { leadingTabs, leadingSpaces, rest } = measureLeadingWhitespace(content);
    const { bulletCount, text } = stripBullets(rest);
    if (!text) continue;

    parsedLines.push({
      leadingTabs,
      leadingSpaces,
      bulletCount,
      text,
      ...(comment !== undefined ? { comment } : {}),
    });
  }

  if (parsedLines.length === 0) return [];

  // Infer space tabSize >= 2 from the first non-zero space indentation
  let tabSize = 2;
  for (const line of parsedLines) {
    if (line.leadingTabs === 0 && line.leadingSpaces >= 2) {
      tabSize = line.leadingSpaces;
      break;
    }
  }

  const firstLine = parsedLines[0]!;
  const hasUnbulletedRoot =
    firstLine.bulletCount === 0 && firstLine.leadingTabs === 0 && firstLine.leadingSpaces === 0;

  const roots: TreeNode[] = [];
  const stack: TreeNode[] = [];

  for (const line of parsedLines) {
    const indentLevel = line.leadingTabs + Math.floor(line.leadingSpaces / tabSize);
    let rawDepth = indentLevel + (line.bulletCount > 0 ? line.bulletCount - 1 : 0);

    // Handle root-level unindented bullets under an unbulleted root (e.g. `root/` then `- child` or YAML `routes:` then `- item`)
    if (hasUnbulletedRoot && indentLevel === 0 && line.bulletCount > 0) {
      rawDepth += 1;
    }

    const depth = Math.min(rawDepth, stack.length);
    while (stack.length > depth) {
      stack.pop();
    }

    const classified = classifyContent(line.text);
    const node: TreeNode = {
      label: classified.label,
      ...(classified.value !== undefined ? { value: classified.value } : {}),
      ...(line.comment !== undefined ? { comment: line.comment } : {}),
      kind: classified.kind,
      depth: stack.length,
      children: [],
    };

    if (stack.length === 0) {
      if (node.kind === "folder" && node.label.includes("://")) {
        node.kind = "root";
      }
      roots.push(node);
    } else {
      const parent = stack[stack.length - 1]!;
      if (parent.kind === "file") {
        parent.kind = "folder";
      }
      parent.children.push(node);
    }

    stack.push(node);
  }

  return roots;
}

/**
 * Flattens a `TreeNode[]` hierarchy into table rows with precomputed box-drawing
 * tree prefixes (`├── `, `└── `, `│   `, `    `) so editor widgets and read-only
 * views render identically.
 */
export function flattenTreeNodes(nodes: readonly TreeNode[]): FlatTreeRow[] {
  const rows: FlatTreeRow[] = [];

  function walk(siblings: readonly TreeNode[], depth: number, ancestorHasNext: boolean[]) {
    for (let i = 0; i < siblings.length; i++) {
      const node = siblings[i]!;
      const isLast = i === siblings.length - 1;

      let prefix = "";
      if (depth > 0) {
        const bars = ancestorHasNext.map((hasNext) => (hasNext ? "│   " : "    ")).join("");
        prefix = `${bars}${isLast ? "└── " : "├── "}`;
      }

      rows.push({
        node,
        depth,
        prefix,
        isLast,
        ancestorHasNext: [...ancestorHasNext],
      });

      if (node.children.length > 0) {
        const nextAncestors = depth === 0 ? ancestorHasNext : [...ancestorHasNext, !isLast];
        walk(node.children, depth + 1, nextAncestors);
      }
    }
  }

  walk(nodes, 0, []);
  return rows;
}
