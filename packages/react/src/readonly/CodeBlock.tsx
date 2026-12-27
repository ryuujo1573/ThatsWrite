import {
  copyCodeText,
  getLocale,
  highlightCodeBlock,
  parseCodeInfo,
  subscribeLocale,
  t,
} from "@thatswrite/core";
import { Fragment, useEffect, useMemo, useState, useSyncExternalStore } from "react";

function CopyCodeButton({ code }: { code: string }) {
  const [status, setStatus] = useState<"ready" | "copying" | "copied" | "failed">("ready");

  useEffect(() => {
    if (status !== "copied" && status !== "failed") return;
    const timer = window.setTimeout(() => setStatus("ready"), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copy() {
    if (status === "copying") return;
    setStatus("copying");
    setStatus((await copyCodeText(code)) ? "copied" : "failed");
  }

  return (
    <button
      type="button"
      className="tw-code-copy"
      aria-live="polite"
      aria-busy={status === "copying"}
      onClick={() => void copy()}
    >
      {status === "copied" ? t("已复制") : status === "failed" ? t("复制失败") : t("复制代码")}
    </button>
  );
}

interface CodeBlockProps {
  code: string;
  info: string;
  hasBodyLine?: boolean;
  syntaxHighlight?: boolean;
}

type Highlight = {
  code: string;
  info: string;
  lines: NonNullable<Awaited<ReturnType<typeof highlightCodeBlock>>>;
};

export function CodeBlock({
  code,
  info,
  hasBodyLine = true,
  syntaxHighlight = true,
}: CodeBlockProps) {
  useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  const lines = useMemo(() => code.split("\n"), [code]);
  const { language, highlighted } = useMemo(
    () => parseCodeInfo(info, hasBodyLine ? lines.length : 0),
    [info, hasBodyLine, lines.length],
  );
  const [result, setResult] = useState<Highlight | null>(null);

  useEffect(() => {
    if (!syntaxHighlight || !info || !code) return;
    const controller = new AbortController();
    const { signal } = controller;
    void highlightCodeBlock(code, info, signal).then((lines) => {
      if (!signal.aborted && lines) setResult({ code, info, lines });
    });
    return () => controller.abort();
  }, [syntaxHighlight, code, info]);

  // Never show stale text, even for the first frame before effect cleanup.
  const tokens =
    syntaxHighlight && result?.code === code && result.info === info ? result.lines : null;
  return (
    <div className="tw-code-block">
      <div className="tw-code-header">
        <span>{language || t("纯文本")}</span>
        <CopyCodeButton key={code} code={code} />
      </div>
      <pre data-lang={language} tabIndex={0} aria-label={t("代码块")}>
        <code>
          {!tokens && highlighted.size === 0
            ? code
            : lines.map((line, i) => {
                const content =
                  tokens?.[i]?.map(({ text, className }, j) =>
                    className ? (
                      <span key={j} className={className}>
                        {text}
                      </span>
                    ) : (
                      text
                    ),
                  ) ?? line;
                return (
                  <Fragment key={i}>
                    {i > 0 ? "\n" : null}
                    {highlighted.has(i + 1) ? (
                      <span className="tw-code-emphasis">{content}</span>
                    ) : (
                      content
                    )}
                  </Fragment>
                );
              })}
        </code>
      </pre>
    </div>
  );
}
