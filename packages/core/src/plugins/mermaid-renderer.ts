// One lazy worker per document. Keep the expensive diagram modules warm for
// edits and the split view. Serialize renders so a timeout only kills one job.
class MermaidRenderer {
  private worker?: Worker;
  private idle?: ReturnType<typeof setTimeout>;
  private queue = Promise.resolve();

  render(source: string, dark: boolean, signal?: AbortSignal): Promise<string> {
    const result = this.queue.then(async () => {
      signal?.throwIfAborted();
      // Moving a block offscreen should not interrupt imports other diagrams
      // are about to use. Drop obsolete jobs before and after rendering.
      const url = await this.run(source, dark);
      signal?.throwIfAborted();
      return url;
    });
    this.queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  private stop() {
    this.worker?.terminate();
    this.worker = undefined;
  }

  private run(source: string, dark: boolean) {
    clearTimeout(this.idle);
    const worker = (this.worker ??= new Worker(new URL("./mermaid-worker.js", import.meta.url), {
      type: "module",
    }));
    return new Promise<string>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
      };
      const cancel = () => {
        cleanup();
        this.stop();
        reject(new Error("Mermaid rendering interrupted"));
      };
      const timeout = setTimeout(cancel, 8_000);
      worker.onerror = worker.onmessageerror = cancel;
      worker.onmessage = ({ data }: MessageEvent<unknown>) => {
        cleanup();
        this.idle = setTimeout(() => this.stop(), 30_000);
        if (typeof data === "string" && data.startsWith("data:image/svg+xml;charset=utf-8,")) {
          resolve(data);
        } else {
          reject(new Error("Invalid Mermaid diagram"));
        }
      };
      try {
        worker.postMessage({ source, dark });
      } catch {
        cancel();
      }
    });
  }
}

const renderers = new WeakMap<Document, MermaidRenderer>();

export function renderMermaid(
  source: string,
  doc: Document,
  dark: boolean,
  signal?: AbortSignal,
): Promise<string> {
  let renderer = renderers.get(doc);
  if (!renderer) renderers.set(doc, (renderer = new MermaidRenderer()));
  return renderer.render(source, dark, signal);
}
