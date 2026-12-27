type CodeInfo = { language: string; highlighted: ReadonlySet<number> };
const specialFence = /^(?:tree|math|mermaid)(?=$|\s|\{)/i;
export const languageToken = /^\w[\w.+#-]*$/;
export const maxInfoLength = 4096;

export function isCodeBlockSupported(info: string): boolean {
  return !specialFence.test(info.trimStart());
}

// Bound work independently of caller-supplied lineCount and repeated overlapping ranges.
const maxExpandedLines = 100_000;

export function parseRanges(info: string, lineCount: number) {
  if (
    !Number.isSafeInteger(lineCount) ||
    lineCount < 1 ||
    info.length > maxInfoLength ||
    !isCodeBlockSupported(info)
  ) {
    return;
  }
  const match = /^(\w[\w.+#-]*)[ \t]*\{([\d,-]+)\}$/.exec(info);
  if (!match) return;

  const ranges: [number, number][] = [];
  let budget = maxExpandedLines;
  for (const part of match[2]!.split(",")) {
    const pair = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(part);
    if (!pair) return;
    const from = Number(pair[1]);
    const to = Number(pair[2] ?? pair[1]);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to < from || to > lineCount) {
      return;
    }
    budget -= to - from + 1;
    if (budget < 0) return;
    ranges.push([from, to]);
  }
  return { language: match[1]!, ranges };
}

export function codeInfoInRange(
  info: string,
  lineCount: number,
  low: number,
  high: number,
): CodeInfo {
  const parsed = parseRanges(info, lineCount);
  const highlighted = new Set<number>();
  if (parsed) {
    for (const [from, to] of parsed.ranges) {
      for (let i = Math.max(from, low); i <= Math.min(to, high); i++) highlighted.add(i);
    }
  }
  return { language: parsed?.language ?? info, highlighted };
}

/** Invalid metadata is literal code info. Never apply a partially valid annotation. */
export function parseCodeInfo(info: string, lineCount: number): CodeInfo {
  return codeInfoInRange(info, lineCount, 1, lineCount);
}

// CodeMirror passes the first token of CodeInfo to this hook. Strip only
// syntactically valid annotations, leaving actual line bounds to the renderer.
export function resolveCodeLanguage(info: string) {
  return parseRanges(info, Number.MAX_SAFE_INTEGER)?.language;
}
