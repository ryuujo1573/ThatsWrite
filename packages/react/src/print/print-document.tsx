import { t, type ThatsWritePlugin } from "@thatswrite/core";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ThatsWriteView } from "../readonly/ThatsWriteView.js";

// Millimetres. Keep CSS input independent of document text and user-supplied titles.
export const papers = {
  A4: [210, 297],
  A3: [297, 420],
  A5: [148, 210],
  B5: [176, 250],
  Letter: [215.9, 279.4],
  Legal: [215.9, 355.6],
} as const;

export interface PageSettings {
  paper: keyof typeof papers;
  landscape: boolean;
  margin: number;
}

export function sheet({ paper, landscape, margin }: PageSettings) {
  const [short, long] = papers[paper];
  const width = landscape ? long : short;
  const height = landscape ? short : long;
  return { width, height, innerWidth: width - 2 * margin, innerHeight: height - 2 * margin };
}

export interface PrintSource {
  markdown: string;
  title: string;
  plugins: readonly ThatsWritePlugin[];
}

// All asynchronous waits are bounded and cancellable, including browsers that never
// dispatch afterprint. Use one abort listener per batch rather than one per image.
function waitFor(work: Promise<unknown>, signal: AbortSignal, timeout: number) {
  signal.throwIfAborted();
  return new Promise<boolean>((resolve, reject) => {
    const timer = setTimeout(() => finish(false), timeout);
    const abort = () => finish(false, signal.reason);
    function finish(ready: boolean, error?: unknown) {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(ready);
    }
    signal.addEventListener("abort", abort);
    work.then(
      () => finish(true),
      (error) => finish(false, error),
    );
  });
}

async function awaitFences(
  article: HTMLElement,
  selector: string,
  readySelector: string,
  timeout: number,
  signal: AbortSignal,
) {
  const pending = new Set(article.querySelectorAll(selector));
  if (!pending.size) return;
  let observer: MutationObserver | undefined;
  const ready = new Promise<void>((resolve) => {
    function inspect() {
      for (const block of pending) {
        if (block.querySelector(readySelector)) pending.delete(block);
      }
      if (!pending.size) resolve();
    }
    observer = new MutationObserver(inspect);
    for (const block of pending) observer.observe(block, { childList: true, subtree: true });
    inspect();
  });
  try {
    // Invalid math and unsupported languages intentionally stay plain text.
    await waitFor(ready, signal, timeout);
  } finally {
    observer?.disconnect();
  }
}

async function snapshot(doc: Document, source: PrintSource, signal: AbortSignal) {
  const host = document.createElement("div");
  host.inert = true;
  host.dataset.theme = "light";
  host.style.cssText =
    "position:fixed;inset:0;overflow:hidden;visibility:hidden;pointer-events:none";
  document.body.append(host);
  const root = createRoot(host);
  try {
    // Never read a virtualized editor viewport. Keep every plugin's image veto.
    flushSync(() =>
      root.render(<ThatsWriteView value={source.markdown} plugins={source.plugins} />),
    );
    const article = host.querySelector("article");
    if (!article) throw new Error(t("无法生成打印内容。"));
    // Mermaid pauses offscreen. Keep all diagrams in the viewport only
    // while preparing this inert snapshot, including the last page.
    const diagrams = article.querySelectorAll<HTMLElement>(".tw-mermaid-content");
    for (const block of diagrams) {
      block.style.position = "fixed";
      block.style.inset = "0";
    }
    await Promise.all([
      awaitFences(article, ".tw-math-content", "math", 4_000, signal),
      awaitFences(article, ".tw-mermaid-content", 'img, [role="status"]', 20_000, signal),
      !source.plugins.some((plugin) => plugin.allowCodeHighlight === false) &&
        awaitFences(
          article,
          '.tw-code-block pre[data-lang]:not([data-lang=""])',
          "code span[class]:not(.tw-code-emphasis)",
          800,
          signal,
        ),
    ]);
    signal.throwIfAborted();
    for (const block of diagrams) {
      block.style.removeProperty("position");
      block.style.removeProperty("inset");
    }
    return doc.importNode(article, true);
  } finally {
    root.unmount();
    host.remove();
  }
}

function stripControls(article: HTMLElement) {
  for (const node of article.querySelectorAll(
    'button, .tw-writing-stats, .tw-mermaid-content [role="status"]',
  )) {
    node.remove();
  }
  for (const input of article.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
    input.replaceWith(input.checked ? "☑" : "☐");
  }
  for (const img of article.querySelectorAll("img")) img.loading = "eager";
}

// Keep a legible minimum column width. Repeat the row key when a wide GFM
// table needs multiple groups. Each group retains its own repeating thead.
function divideTables(article: HTMLElement, width: number) {
  const capacity = Math.max(3, Math.floor(width / 22));
  for (const table of article.querySelectorAll("table")) {
    const columns = table.tHead?.rows[0]?.cells.length ?? 0;
    if (columns <= capacity) continue;
    const rows = Array.from(table.rows);
    for (let from = 1; from < columns; from += capacity - 1) {
      const part = table.cloneNode(false) as HTMLTableElement;
      const header = part.createTHead();
      const body = part.createTBody();
      for (const row of rows) {
        const next = (row.parentNode === table.tHead ? header : body).insertRow();
        next.append(row.cells[0]!.cloneNode(true));
        for (let i = from; i < Math.min(from + capacity - 1, columns); i++) {
          next.append(row.cells[i]!.cloneNode(true));
        }
      }
      table.before(part);
    }
    table.remove();
  }
}

async function loadStyles(doc: Document, signal: AbortSignal) {
  const links: Promise<void>[] = [];
  for (const element of document.querySelectorAll<HTMLLinkElement | HTMLStyleElement>(
    'style, link[rel="stylesheet"]',
  )) {
    if (element.disabled) continue;
    const copy = doc.importNode(element, true);
    if (element.tagName === "LINK") {
      links.push(
        new Promise<void>((resolve, reject) => {
          copy.onload = () => resolve();
          copy.onerror = () => reject(new Error(t("打印样式加载失败。")));
        }),
      );
    }
    doc.head.append(copy);
  }
  if (!(await waitFor(Promise.all(links), signal, 10_000)))
    throw new Error(t("打印样式加载超时。"));
}

async function loadImages(article: HTMLElement, signal: AbortSignal) {
  const pending = new Set(article.querySelectorAll("img"));
  const images = Array.from(pending, async (img) => {
    try {
      if (img.decode) await img.decode();
      else if (!img.complete) {
        await new Promise<void>((resolve) => {
          img.onload = img.onerror = () => resolve();
        });
      }
      if (img.naturalWidth) pending.delete(img);
    } catch {
      // Decode errors and timeouts get the same accessible text fallback.
    }
  });
  await waitFor(Promise.all(images), signal, 12_000);
  for (const image of pending) {
    image.removeAttribute("src");
    const caption = image.nextElementSibling;
    if (caption?.matches("figcaption, .tw-image-caption") && caption.textContent === image.alt) {
      image.remove();
    } else {
      image.replaceWith(image.alt || t("图片无法加载"));
    }
  }
}

export async function printDocument(
  source: PrintSource,
  settings: PageSettings,
  direction: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const { width, height, innerWidth, innerHeight } = sheet(settings);
  const frame = document.createElement("iframe");
  frame.title = t("打印文稿");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = `position:fixed;inset:0;opacity:0;pointer-events:none;border:0;width:${innerWidth}mm;height:${innerHeight}mm`;
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win?.print) throw new Error(t("此浏览器不支持打印。"));
    const referrer = doc.createElement("meta");
    referrer.name = "referrer";
    referrer.content = "no-referrer";
    doc.head.append(referrer);
    doc.title = source.title;
    doc.documentElement.lang = document.documentElement.lang;
    doc.documentElement.dir = direction;
    doc.documentElement.dataset.theme = "light";
    doc.documentElement.className = "tw-print-page";
    doc.documentElement.style.setProperty("--tw-print-height", `${innerHeight}mm`);
    const article = await snapshot(doc, source, signal);
    await loadStyles(doc, signal);
    const page = doc.createElement("style");
    page.textContent = `@page { size: ${width}mm ${height}mm; margin: ${settings.margin}mm; }`;
    doc.head.append(page);
    stripControls(article);
    divideTables(article, innerWidth);
    doc.body.append(article);
    await loadImages(article, signal);
    // Trigger layout before asking for the fonts used by this specific article.
    article.getBoundingClientRect();
    if (doc.fonts && !(await waitFor(doc.fonts.ready, signal, 10_000)))
      throw new Error(t("打印字体加载超时。"));
    for (const block of article.querySelectorAll<HTMLElement>(".tw-math-content")) {
      const math = block.querySelector("math");
      if (math && block.clientWidth && block.scrollWidth > block.clientWidth) {
        math.style.fontSize = `${(block.clientWidth / block.scrollWidth) * 100}%`;
      }
    }
    signal.throwIfAborted();
    const closed = new Promise<void>((resolve) => {
      win.addEventListener("afterprint", () => resolve(), { once: true });
    });
    win.print();
    await waitFor(closed, signal, 120_000);
  } finally {
    frame.remove();
  }
}
