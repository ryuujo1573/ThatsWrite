import "./markdown-lint-browser.js";
import { applyFix, applyFixes, type Configuration, type LintError } from "markdownlint";
import { lint as lintSync } from "markdownlint/sync";

export interface LintRequest {
  id: number;
  source: string;
  config?: Configuration;
  format?: FormatLine[];
}

// One-based, matching markdownlint. A block start allows insertion *before*
// the block but grants no permission to edit its contents.
export type FormatLine =
  | "locked"
  | "block"
  | "blank"
  | "text"
  | "continued"
  | "heading"
  | "list"
  | "item";
export interface FormatEdit {
  rule: string;
  line: number;
  from: number;
  to: number;
  insert: string;
}

export interface LintIssue {
  rule: string;
  line: number;
  column: number;
  length?: number;
  fix?: { offset: number; remove: number; insert: string };
}

export interface LintResponse {
  id: number;
  issues: LintIssue[] | null;
  preview?: { edits: FormatEdit[]; skipped: number };
}

// Keep edit coordinates relative to the original line. Never serialize the
// engine's context, error detail, links or a rewritten document to the UI.
function lineFix(error: LintError, line: string): LintIssue["fix"] {
  const info = error.fixInfo;
  if (!info || (info.lineNumber ?? error.lineNumber) !== error.lineNumber) return;
  const offset = (info.editColumn ?? 1) - 1;
  const remove = info.deleteCount ?? 0;
  if (remove < 0 || offset < 0 || offset + remove > line.length) return;
  const fixed = applyFix(line, info);
  if (fixed === null || fixed === line) return;
  const insert = fixed.slice(offset, fixed.length - (line.length - offset - remove));
  switch (error.ruleNames[0]) {
    case "MD009":
      if (insert || !/^ +$/.test(line.slice(offset)) || offset + remove !== line.length) return;
      break;
    case "MD018":
      if (insert !== " " || remove || !/^#{1,6}$/.test(line.slice(0, offset))) return;
      break;
    case "MD019":
      if (insert || !/^ +$/.test(line.slice(offset, offset + remove))) return;
      break;
    case "MD047":
      if (insert !== "\n" || remove || offset !== line.length) return;
      break;
    default:
      return;
  }
  return { offset, remove, insert };
}

function lint(source: string, config?: Configuration) {
  return lintSync({ strings: { document: source }, config, noInlineConfig: true }).document!;
}

function permitted(error: LintError, lines: string[], scope: FormatLine[]) {
  const info = error.fixInfo!;
  const n = info.lineNumber ?? error.lineNumber;
  const text = lines[n - 1]!;
  const kind = scope[n];
  if (!kind || kind === "locked") return false;
  const rule = error.ruleNames[0];
  const offset = (info.editColumn ?? 1) - 1;
  const remove = info.deleteCount ?? 0;
  const insert = info.insertText ?? "";
  if (rule === "MD012") {
    // Always retain a separator. Even maximum: 0 must not merge two blocks.
    return kind === "blank" && scope[n - 1] === "blank" && remove === -1 && !insert;
  }
  if (rule === "MD022" || rule === "MD031" || rule === "MD032" || rule === "MD058") {
    return (
      kind !== "item" &&
      kind !== "continued" &&
      kind !== "blank" &&
      !offset &&
      !remove &&
      /^\n+$/.test(insert)
    );
  }
  if (kind === "block" || kind === "blank" || n !== error.lineNumber) return false;
  if (rule === "MD029" || rule === "MD030") {
    if (kind !== "list" && kind !== "item") return false;
    const marker = /^([-+*]|\d{1,9}[.)])( +)\S/.exec(text);
    if (!marker) return false;
    if (rule === "MD029") {
      // Renumber subsequent items only. The first number affects rendering.
      return (
        kind === "item" && !offset && remove === marker[1]!.length - 1 && /^\d{1,9}$/.test(insert)
      );
    }
    return offset === marker[1]!.length && remove === marker[2]!.length && /^ {1,4}$/.test(insert);
  }
  if (!lineFix(error, text)) return false;
  switch (rule) {
    case "MD018":
      return kind === "text";
    case "MD019":
      return kind === "heading";
    case "MD009":
      return text[offset - 1] !== "\\" && (remove === 1 || scope[n + 1] !== "continued");
    case "MD047":
      return n === lines.length;
    default:
      return false;
  }
}

function formatDocument(
  source: string,
  lines: string[],
  errors: LintError[],
  scope: FormatLine[],
  config?: Configuration,
) {
  const candidates = errors.filter((error) => error.fixInfo);
  const accepted = candidates.filter((error) => permitted(error, lines, scope));
  const skipped = candidates.length - accepted.length;
  // Fixing "#Title" exposes MD022. Re-lint only for newly recognized
  // headings; adding a space leaves all original line numbers unchanged.
  const headings = accepted.filter((error) => error.ruleNames[0] === "MD018");
  if (headings.length) {
    const added = new Set(headings.map((error) => error.lineNumber));
    for (const n of added) if (scope[n + 1] === "continued") scope[n + 1] = "text";
    for (const error of lint(applyFixes(source, headings), config)) {
      if (
        error.ruleNames[0] === "MD022" &&
        added.has(error.lineNumber) &&
        error.fixInfo &&
        permitted(error, lines, scope)
      )
        accepted.push(error);
    }
  }

  const starts = [0];
  for (const line of lines) starts.push(starts.at(-1)! + line.length + 1);
  const edits: FormatEdit[] = [];
  const unique: LintError[] = [];
  const separators = new Set<number>();
  for (const error of accepted) {
    const info = error.fixInfo!;
    const line = info.lineNumber ?? error.lineNumber;
    const start = starts[line - 1]!;
    const removeLine = info.deleteCount === -1;
    const from = removeLine ? start - 1 : start + (info.editColumn ?? 1) - 1;
    const to = removeLine ? start + lines[line - 1]!.length : from + (info.deleteCount ?? 0);
    const insert = info.insertText ?? "";
    // A heading and the following list may request the same blank line.
    if (from === start && insert.startsWith("\n")) {
      if (separators.has(line)) continue;
      separators.add(line);
    }
    unique.push(error);
    edits.push({ rule: error.ruleNames[0]!, line, from, to, insert });
  }
  edits.sort((a, b) => a.from - b.from || a.to - b.to);
  // Keep small edits for selection mapping, but only if they reproduce the
  // official batch result exactly (including overlap and newline handling).
  let cursor = 0;
  const pieces: string[] = [];
  for (const edit of edits) {
    if (edit.from < cursor) return { edits: [], skipped: candidates.length };
    pieces.push(source.slice(cursor, edit.from), edit.insert);
    cursor = edit.to;
  }
  pieces.push(source.slice(cursor));
  if (pieces.join("") !== applyFixes(source, unique))
    return { edits: [], skipped: candidates.length };
  return { edits, skipped };
}

self.onmessage = ({ data: { id, source, config, format } }: MessageEvent<LintRequest>) => {
  try {
    const lines = source.split("\n");
    const errors = lint(source, config);
    const issues = errors.map((error): LintIssue => {
      const line = error.lineNumber;
      const [column = 1, length] = error.errorRange ?? [];
      const bom = line === 1 && source.startsWith("\uFEFF");
      return {
        rule: error.ruleNames[0]!,
        line,
        column: bom && error.errorRange ? column + 1 : column,
        length,
        // markdownlint strips an initial BOM before computing edit offsets.
        fix: bom ? undefined : lineFix(error, lines[line - 1]!),
      };
    });
    issues.sort((a, b) => a.line - b.line || a.column - b.column);
    const preview = format && formatDocument(source, lines, errors, format, config);
    self.postMessage({ id, issues, preview } satisfies LintResponse);
  } catch {
    self.postMessage({ id, issues: null } satisfies LintResponse);
  }
};
