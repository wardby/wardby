/**
 * The mermaid renderer bundle (scripts/build-web.mjs entry "mermaid", JS only). It runs only in the diagram
 * frame (security.ts DIAGRAM_FRAME_PATH): a hidden, sandboxed frame the documents page adds the first time a
 * document holds a ```mermaid block (diagrams.ts). Mermaid lays diagrams out with inline styles, which the
 * document page's CSP forbids and the frame's CSP allows; the frame runs no other code and has an opaque
 * origin. It answers each { id, source } message from its parent with { id, svg } or { id, error }; the page
 * shows the SVG only as a data: image.
 */
import mermaid from "mermaid";
import { naturalSize, parseDetail, sanitizeSvg, themeConfig } from "./mermaid-svg.js";

let seq = 0;
/** One render at a time: mermaid keeps global state while it lays a diagram out. */
let queue: Promise<unknown> = Promise.resolve();

function render(source: string, theme: unknown): Promise<string> {
  const job = queue.then(async () => {
    mermaid.initialize(themeConfig(theme));
    const { svg } = await mermaid.render(`wardby-mermaid-${++seq}`, source);
    return naturalSize(sanitizeSvg(svg));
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
    (svg) => reply({ svg }),
    (e: unknown) => reply({ error: e instanceof Error ? e.message : String(e), detail: parseDetail(e) }),
  );
});

window.parent.postMessage({ ready: true }, "*");
