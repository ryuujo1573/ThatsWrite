import { copyCodeText, parseCodeInfo } from "@thatswrite/core";
import { Fragment, useEffect, useState } from "react";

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
          {status === "copied" ? "已复制" : status === "failed" ? "复制失败" : "复制代码"}
        </button>
  );
}

export function CodeBlock({ code, info }: { code: string; info: string }) {
  const lines = code.split("\n");
  const { language, highlighted } = parseCodeInfo(info, lines.length);
  return (
    <div className="tw-code-block">
      <div className="tw-code-header">
        <span>{language || "纯文本"}</span>
        <CopyCodeButton key={code} code={code} />
      </div>
      <pre data-lang={language}>
        <code>
          {highlighted.size === 0
            ? code
            : lines.map((line, i) => (
                <Fragment key={i}>
                  {i > 0 ? "\n" : null}
                  {highlighted.has(i + 1) ? <span className="tw-code-emphasis">{line}</span> : line}
                </Fragment>
              ))}
        </code>
      </pre>
    </div>
  );
}
