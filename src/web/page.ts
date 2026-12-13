import { faviconLink } from "./favicon.js";
import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import { escapeHtml, scriptJson } from "../core/html-escape.js";
import { logger } from "../core/logger.js";
import { DIAGRAM_FRAME_PATH, diagramFrameHeaders, pageHeaders } from "./security.js";
import { STATIC_PREFIX, type AssetManifest } from "./static.js";
import { THEME_BOOT } from "./theme-boot.js";
import { errorPageHtml, type ErrorPageInput } from "./error-page.js";

/** Who the page is for, as the browser app sees it. Names only: never an email. */
export interface PageViewer {
  kind: "member" | "guest" | "anonymous";
  name: string | null;
  access: string;
}

/** The bootstrap the page hands the browser app as `window.__WARDBY__`. */
export interface PageBootstrap {
  documentId: string;
  /** Which app the page runs: the Markdown editor or the design boards. */
  kind: "document" | "design";
  /** This session's CSRF value (or, on a share-link page without a session, the pre-session one). */
  csrf: string;
  viewer: PageViewer;
  /**
   * Present on /s/<token> pages. The app sends it as `x-wardby-share` on every API request from this
   * page: an anonymous visitor reads with it, and a signed-in member gets the link's permission with it
   * (their session never carries the link). It also addresses guest registration.
   */
  shareToken?: string;
  loginUrl: string;
  logoutUrl: string;
  /**
   * The document as GET /d/api/<id> answers it, so the first frame needs no request (and a view transition
   * from the previous page lands on the drawn page, not an empty one). Absent: the app fetches it.
   */
  initial?: unknown;
}

export { escapeHtml, scriptJson };

const pageLog = logger.child({ module: "web" });

/** Bundles already warned about: the missing-integrity warning is logged once per process per bundle. */
const warnedIntegrity = new Set<string>();

const newNonce = () => randomBytes(18).toString("base64");

/** The `integrity` and `crossorigin` attributes for a bundle file, or nothing without a digest. */
const sri = (digest: string | undefined) =>
  digest ? ` integrity="${escapeHtml(digest)}" crossorigin="anonymous"` : "";

/**
 * The diagram frame (security.ts DIAGRAM_FRAME_PATH): one script, the mermaid bundle, and nothing else (its CSP
 * allows only this origin's scripts). The tag has no integrity attribute on purpose: in the frame's opaque origin
 * that would make it a CORS load with "Origin: null", which the server refuses for every path (streamable-http.ts).
 * 404 when the build has no mermaid bundle (the document page then offers no frame, sendAppPage).
 */
export function sendDiagramFrame(res: ServerResponse, input: { manifest: AssetManifest }): void {
  const js = input.manifest["mermaid.js"];
  if (!js) {
    res.writeHead(404, { "cache-control": "no-store", "x-content-type-options": "nosniff" }).end();
    return;
  }
  res
    .writeHead(200, { ...diagramFrameHeaders(), "content-type": "text/html; charset=utf-8" })
    .end(
      '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"></head><body>' +
        `<script src="${STATIC_PREFIX}${escapeHtml(js)}"></script></body></html>`,
    );
}

/** The bootstrap of the work index page (`/d/`) as `window.__WARDBY__`. */
export interface WorkBootstrap {
  /** This session's CSRF value. */
  csrf: string;
  viewer: PageViewer;
  loginUrl: string;
  logoutUrl: string;
  /** The view's first data, as the work API answers it, so the first frame needs no request. Absent: the app fetches. */
  initial?: unknown;
  /** The index, or one project's view (`/d/?issue=jira:PROJ-1`, `/d/?work=<setId>`, `/d/?project=<id>`). */
  view: { kind: "index" } | { kind: "project"; issue?: string; work?: string; project?: string };
}

export { THEME_BOOT } from "./theme-boot.js";

/** The browser bundles a page can run (scripts/build-web.mjs ENTRIES). */
export type PageBundle = "documents" | "designs" | "work";

/**
 * The document or design page: an empty #app, the nonce'd bootstrap and the hashed bundle from the
 * manifest, with Subresource Integrity from integrity.json. A missing or malformed digest serves the
 * page without integrity (one warning, naming the bundle only); the CSP still limits scripts to 'self'.
 */
export function sendDocumentPage(
  res: ServerResponse,
  input: {
    title: string;
    bootstrap: PageBootstrap;
    manifest: AssetManifest;
    bundle: "documents" | "designs";
    integrity: Record<string, string> | null;
  },
): void {
  sendAppPage(res, input);
}

/** The work index page (`/d/`): the same shell, headers and integrity rules as a document page, running the work bundle. */
export function sendWorkPage(
  res: ServerResponse,
  input: { bootstrap: WorkBootstrap; manifest: AssetManifest; integrity: Record<string, string> | null },
): void {
  sendAppPage(res, { ...input, title: "Work", bundle: "work" });
}

function sendAppPage(
  res: ServerResponse,
  input: {
    title: string;
    bootstrap: PageBootstrap | WorkBootstrap;
    manifest: AssetManifest;
    bundle: PageBundle;
    integrity: Record<string, string> | null;
  },
): void {
  const nonce = newNonce();
  const { bundle } = input;
  const js = input.manifest[`${bundle}.js`];
  const css = input.manifest[`${bundle}.css`];
  // A document page may frame the diagram renderer, when this build has one (sendDiagramFrame).
  const diagramFrame = bundle === "documents" && Boolean(input.manifest["mermaid.js"]);
  const jsDigest = input.integrity?.[`${bundle}.js`];
  const cssDigest = input.integrity?.[`${bundle}.css`];
  if ((js && !jsDigest) || (css && !cssDigest)) {
    if (!warnedIntegrity.has(bundle)) {
      warnedIntegrity.add(bundle);
      pageLog.warn({ bundle }, "web asset integrity missing; serving the page without integrity attributes");
    }
  }
  const html =
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${escapeHtml(input.title)} · Wardby</title>` +
    faviconLink(bundle === "designs" ? "design" : bundle === "work" ? "work" : "document") +
    (css ? `<link rel="stylesheet" href="${STATIC_PREFIX}${escapeHtml(css)}"${sri(cssDigest)}>` : "") +
    `<script nonce="${nonce}">${THEME_BOOT}</script>` +
    `<script nonce="${nonce}">window.__WARDBY__ = ${scriptJson(input.bootstrap)};</script>` +
    // In the head, deferred and render-blocking: the first paint waits until the app has drawn #app (from the
    // bootstrap's document), so moving between documents crossfades page to page, never through a blank one.
    (js ? `<script src="${STATIC_PREFIX}${escapeHtml(js)}"${sri(jsDigest)} defer blocking="render"></script>` : "") +
    // Where diagrams are drawn (security.ts DIAGRAM_FRAME_PATH): framed only when a document has one (diagrams.ts).
    (diagramFrame ? `<meta name="wardby-diagram-frame" content="${DIAGRAM_FRAME_PATH}">` : "") +
    '</head><body><div id="app"></div>' +
    "</body></html>";
  res
    .writeHead(200, {
      // Document and design pages frame their own origin: the diagram renderer and an options stage's board previews.
      ...pageHeaders(nonce, {
        boardStyles: bundle === "designs",
        frames: bundle === "documents" || bundle === "designs",
      }),
      "content-type": "text/html; charset=utf-8",
    })
    .end(html);
}

/**
 * The error page (error-page.ts): fixed wording for a fixed error code (never a message), Go to Work, and, when the
 * caller knows them, the app's stylesheet and who is signed in.
 */
export function sendErrorPage(
  res: ServerResponse,
  status: number,
  code: string,
  extraHeaders = {},
  page: Pick<ErrorPageInput, "css" | "signedIn"> = { css: null },
): void {
  const nonce = newNonce();
  const html = errorPageHtml({ code, status, nonce, ...page });
  res
    .writeHead(status, { ...pageHeaders(nonce), "content-type": "text/html; charset=utf-8", ...extraHeaders })
    .end(html);
}

/** The work bundle's stylesheet for an error page, from a manifest already read; null without one. */
export function errorPageCss(manifest: AssetManifest, integrity: Record<string, string> | null): ErrorPageInput["css"] {
  const css = manifest["work.css"];
  return css ? { href: `${STATIC_PREFIX}${css}`, integrity: integrity?.["work.css"] ?? null } : null;
}
