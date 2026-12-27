import { render } from "mermaid";

// The worker has no access to the editor DOM. Mermaid's core SVG labels
// support line breaks without enabling HTML, images or interaction plugins.
self.onmessage = async ({ data }: MessageEvent<{ source: string; dark: boolean }>) => {
  try {
    const { svg, width, height } = await render("diagram", data.source, {
      config: {
        theme: data.dark ? "dark" : "default",
        securityLevel: "stricter",
        imageLabels: false,
        linkSchemes: [],
        fontFamily: 'Arial, "PingFang SC", "Microsoft YaHei", sans-serif',
        limits: {
          maxSourceLength: 16_384,
          maxEdges: 500,
          maxNodes: 300,
          maxDepth: 24,
          maxOutputLength: 1_000_000,
        },
      },
    });
    if (!(
      width > 0 &&
      height > 0 &&
      width <= 16_384 &&
      height <= 16_384 &&
      width * height <= 32_000_000
    )) {
      throw new Error("Diagram too large");
    }
    // Mermaid normally emits width="100%". An isolated <img> needs intrinsic
    // dimensions for readable text and horizontal scrolling on narrow screens.
    const sized = svg.replace(/^<svg\b[^>]*>/, (root) =>
      root
        .replace(/\s(?:width|height)="[^"]*"/g, "")
        .replace("<svg", `<svg width="${width}" height="${height}"`),
    );
    self.postMessage("data:image/svg+xml;charset=utf-8," + encodeURIComponent(sized));
  } catch {
    // Do not send parser diagnostics containing a local document to the console.
    self.postMessage(null);
  }
};
