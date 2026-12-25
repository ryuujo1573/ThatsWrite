// Exercise public package exports directly, without the playground's Vite aliases.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { collectHeadings, parseMarkdown } from "@thatswrite/core";
import { SuspendEditorPopovers, ThatsWriteView, calloutPlugin } from "@thatswrite/react";

const value = "# 标题\n\n> [!NOTE]\n> 正文";
assert.equal(collectHeadings(value, parseMarkdown(value))[0].slug, "标题");
const markup = renderToStaticMarkup(
  createElement(
    SuspendEditorPopovers,
    { value: false },
    createElement(ThatsWriteView, { value, plugins: [calloutPlugin()] }),
  ),
);
assert.match(markup, /data-callout="NOTE"/);
assert.match(markup, /正文/);

const styles = new URL(import.meta.resolve("@thatswrite/react/styles.css"));
const css = readFileSync(styles, "utf8");
for (const [, file] of css.matchAll(/@import\s+"([^"]+)"/g)) {
  assert.ok(readFileSync(new URL(file, styles)).length, file);
}

const dist = new URL("../dist/", import.meta.url);
const html = readFileSync(new URL("index.html", dist), "utf8");
const files = Array.from(html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g), (match) => match[1]);
assert.ok(files.some((name) => name.endsWith(".js")));
assert.ok(files.some((name) => name.endsWith(".css")));
for (const file of [...files, "_headers", "favicon.svg", "LICENSE.txt", "THIRD-PARTY-NOTICES.md"]) {
  assert.ok(readFileSync(new URL(file, dist)).length, file);
}
console.log("Verified published ESM, SSR, styles, and playground entry points.");
