import { faviconLink } from "./favicon.js";
import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import { escapeHtml, scriptJson } from "../core/html-escape.js";
import { logger } from "../core/logger.js";
import { loadBundledHelpCatalog } from "../help/runtime.js";
import { findHelpPage } from "../help/search.js";
import { DIAGRAM_FRAME_PATH, diagramFrameHeaders, pageHeaders } from "./security.js";
import {
  DOCUMENT_UNAVAILABLE_NEXT,
  DOCUMENT_UNAVAILABLE_TEXT,
  DOCUMENT_UNAVAILABLE_TITLE,
  signedInAsText,
} from "../core/documents/not-found-words.js";
import { readPageAssets, STATIC_PREFIX, type AssetManifest } from "./static.js";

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
  /**
   * The newest version that existed when the member last opened this page, when a newer one is current now (#721 D4):
   * the page offers "v<n> is new: show what changed". Absent otherwise.
   */
  seenVersion?: number;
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
  /** The index, or one project's view (`/d/?issue=jira:PROJ-1`, `/d/?work=<setId>`). */
  view: { kind: "index" } | { kind: "project"; issue?: string; work?: string };
}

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
      ...pageHeaders(nonce, { boardStyles: bundle === "designs", diagramFrame }),
      "content-type": "text/html; charset=utf-8",
    })
    .end(html);
}

/** What a document page says when it can't be opened: the same for a missing document and one you can't read. */
export { DOCUMENT_UNAVAILABLE_TITLE, DOCUMENT_UNAVAILABLE_TEXT } from "../core/documents/not-found-words.js";

/**
 * The document page's stylesheet as a `<link>` (with its integrity digest), for the plain pages: help and error pages
 * (#721 4g). Empty without web assets (a bare API server): the page is shown unstyled.
 */
export async function pageStylesheet(assetsRoot?: string): Promise<string> {
  try {
    const { manifest, integrity } = await readPageAssets(assetsRoot);
    const file = manifest["documents.css"];
    const digest = integrity?.["documents.css"];
    return file
      ? `<link rel="stylesheet" href="${STATIC_PREFIX}${escapeHtml(file)}"${
          digest ? ` integrity="${escapeHtml(digest)}" crossorigin="anonymous"` : ""
        }>`
      : "";
  } catch {
    return "";
  }
}

/** The help article's page for an error code (`errors/<code>`), or null when this release has none. */
async function errorHelpHref(code: string): Promise<string | null> {
  try {
    const page = findHelpPage(await loadBundledHelpCatalog(), `errors/${code}`);
    return page ? `/web/help/${page.id}` : null;
  } catch {
    return null;
  }
}

/**
 * A plain page that can't be shown (#721 4g): the app's stylesheet, what happened, the way back to Work, the code's
 * help article when there is one, and the code small at the bottom. Fixed text only: never a message from an error.
 */
export function errorPageHtml(opts: {
  title: string;
  text: string;
  code: string;
  css: string;
  helpHref: string | null;
  /** Further sentences, each its own paragraph after the reason (#721 R16 4.8: the way forward). Fixed text. */
  more?: readonly string[];
}): string {
  const links = [
    '<a href="/d/">Back to Work</a>',
    opts.helpHref ? `<a href="${escapeHtml(opts.helpHref)}">What this means</a>` : null,
  ].filter(Boolean);
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>Wardby</title>${opts.css}</head><body class="help-body"><main class="help-page error-page">` +
    `<h1>${escapeHtml(opts.title)}</h1><p>${escapeHtml(opts.text)}</p>` +
    (opts.more ?? []).map((p) => `<p>${escapeHtml(p)}</p>`).join("") +
    `<p class="error-links">${links.join(" · ")}</p>` +
    `<footer><p><small>Error code: <code>${escapeHtml(opts.code)}</code></small></p></footer></main></body></html>`
  );
}

/**
 * A document page that can't be opened (document_not_found): a plain page with a way back to Work and the code small
 * at the bottom. It never says which of "missing" or "no access" it is, so it never confirms a document exists.
 */
export async function sendDocumentUnavailablePage(
  res: ServerResponse,
  status: number,
  code: string,
  assetsRoot?: string,
  /** The signed-in member's own name (#721 R16 4.8): shared with another of their accounts is a reason too. */
  signedInAs?: string | null,
): Promise<void> {
  const nonce = newNonce();
  const html = errorPageHtml({
    title: DOCUMENT_UNAVAILABLE_TITLE,
    text: DOCUMENT_UNAVAILABLE_TEXT,
    more: [DOCUMENT_UNAVAILABLE_NEXT, ...(signedInAs ? [signedInAsText(signedInAs)] : [])],
    code,
    css: await pageStylesheet(assetsRoot),
    helpHref: await errorHelpHref(code),
  });
  res.writeHead(status, { ...pageHeaders(nonce), "content-type": "text/html; charset=utf-8" }).end(html);
}

/** What a page that can't be shown says, whatever went wrong: what to do, never the error's own message. */
export const PAGE_UNAVAILABLE_TITLE = "This page can't be shown";
export const PAGE_UNAVAILABLE_TEXT =
  "Something went wrong opening this page. Try again, or go back to Work. The code below says what happened.";

/** An address that is no page (#721 D-R16-9, spec 4.8): the reason and the way forward, never "Try again". */
export const PAGE_NOT_FOUND_TITLE = "Page not found";
export const PAGE_NOT_FOUND_TEXT = "There is no page at this address. Check the link, or go back to Work.";

/** The page for an address that is no page: 404, code not_found, with its help article. */
export async function sendPageNotFound(res: ServerResponse, assetsRoot?: string): Promise<void> {
  const nonce = newNonce();
  const html = errorPageHtml({
    title: PAGE_NOT_FOUND_TITLE,
    text: PAGE_NOT_FOUND_TEXT,
    code: "not_found",
    css: await pageStylesheet(assetsRoot),
    helpHref: await errorHelpHref("not_found"),
  });
  res.writeHead(404, { ...pageHeaders(nonce), "content-type": "text/html; charset=utf-8" }).end(html);
}

/** A plain error page carrying only a fixed error code (never a message). */
export async function sendErrorPage(
  res: ServerResponse,
  status: number,
  code: string,
  extraHeaders = {},
  assetsRoot?: string,
): Promise<void> {
  const nonce = newNonce();
  const html = errorPageHtml({
    title: PAGE_UNAVAILABLE_TITLE,
    text: PAGE_UNAVAILABLE_TEXT,
    code,
    css: await pageStylesheet(assetsRoot),
    helpHref: await errorHelpHref(code),
  });
  res
    .writeHead(status, { ...pageHeaders(nonce), "content-type": "text/html; charset=utf-8", ...extraHeaders })
    .end(html);
}
