/**
 * The mermaid renderer bundle (scripts/build-web.mjs entry "mermaid", JS only). It runs only in the diagram
 * frame (security.ts DIAGRAM_FRAME_PATH): a hidden, sandboxed frame the documents page adds the first time a
 * document holds a ```mermaid block (diagrams.ts). Mermaid lays diagrams out with inline styles, which the
 * document page's CSP forbids and the frame's CSP allows; the frame runs no other code and has an opaque
 * origin. It answers each { id, source } message from its parent with { id, svg, shapes } or { id, error }; the
 * page shows the SVG only as a data: image, and checks the shapes (ids, labels, boxes) before using them.
 */
import mermaid from "mermaid";
import { measureShapes, type DiagramShape } from "./diagram-shapes.js";
import { naturalSize, parseDetail, sanitizeSvg, themeConfig } from "./mermaid-svg.js";

let seq = 0;
/** One render at a time: mermaid keeps global state while it lays a diagram out. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * The shapes of a finished drawing (diagram-shapes.ts), measured here where it can be laid out: the sanitised SVG is
 * put in this frame's own page for a moment. Only ids, label text and box fractions go back to the page.
 */
function shapesOf(svgText: string, renderId: string): DiagramShape[] {
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const svg = doc.documentElement;
  if (!(svg instanceof SVGSVGElement)) return [];
  const host = document.createElement("div");
  host.append(document.importNode(svg, true));
  document.body.append(host);
  try {
    return measureShapes(host.firstElementChild as SVGSVGElement, renderId);
  } catch {
    return [];
  } finally {
    host.remove();
  }
}

function render(source: string, theme: unknown): Promise<{ svg: string; shapes: DiagramShape[] }> {
  const job = queue.then(async () => {
    mermaid.initialize(themeConfig(theme));
    const renderId = `wardby-mermaid-${++seq}`;
    const { svg } = await mermaid.render(renderId, source);
    const drawn = naturalSize(sanitizeSvg(svg));
    return { svg: drawn, shapes: shapesOf(drawn, renderId) };
  });
  queue = job.catch(() => undefined);
  return job;
}

window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window.parent) return;
  const data = event.data as { id?: unknown; source?: unknown; theme?: unknown } | null;
  if (typeof data?.id !== "number" || typeof data.source !== "string") return;
  const id = data.id;
  const reply = (msg: object) => window.parent.postMessage({ id, ...msg }, event.origin);
  render(data.source, data.theme).then(
    ({ svg, shapes }) => reply({ svg, shapes }),
    (e: unknown) => reply({ error: e instanceof Error ? e.message : String(e), detail: parseDetail(e) }),
  );
});

window.parent.postMessage({ ready: true }, "*");
