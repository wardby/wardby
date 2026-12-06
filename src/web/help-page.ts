/**
 * The bundled help as web pages (#721 D1): `/web/help/<id>` shows one article of this release's help (the same
 * catalog search_help and get_help_article read), so the document page's and the review panel's "Help" links open
 * the matching article in the browser. Help is part of the release, not instance data: no sign-in, nothing about the
 * instance or the viewer on the page. The Markdown is the release's own; raw HTML in it is shown as text, images are
 * left out, and a link to another article becomes that article's page (any other relative link is plain text).
 */
import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import { Marked } from "marked";
import { escapeHtml } from "../core/html-escape.js";
import { slugify } from "../help/catalog.js";
import { loadBundledHelpCatalog } from "../help/runtime.js";
import { findHelpPage } from "../help/search.js";
import { pageHeaders } from "./security.js";
import { readPageAssets, STATIC_PREFIX } from "./static.js";

/** An article's page: `/web/help/<id>`, the id as get_help_article takes it (`errors/<code>` for an error code). */
export const HELP_PAGE = /^\/web\/help\/((?:errors\/)?[a-z0-9][a-z0-9_-]{0,80})$/;

/** The page address of an article. */
export const helpPageHref = (id: string): string => `/web/help/${id}`;

/**
 * Where a link in article `from` goes on the web: another article (`foo.md`, `errors/x.md`, `../foo.md`, with any
 * #fragment) is its page; an http(s) or mailto address or a #fragment stays as it is; anything else is null (shown
 * as plain text: a path into the repository means nothing in the browser).
 */
export function helpLinkHref(href: string, from: string): string | null {
  if (/^(?:https?:|mailto:)/i.test(href) || href.startsWith("#")) return href;
  const m = /^([^#?]+)\.md(#[A-Za-z0-9_-]*)?$/.exec(href);
  if (!m) return null;
  const parts = from.split("/").slice(0, -1);
  for (const seg of m[1].split("/")) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(seg);
  }
  const id = parts.join("/");
  return HELP_PAGE.test(helpPageHref(id)) ? `${helpPageHref(id)}${m[2] ?? ""}` : null;
}

/** An article's Markdown as the page's HTML (see the module comment). */
export function helpArticleHtml(markdown: string, from: string): string {
  const md = new Marked({
    gfm: true,
    async: false,
    renderer: {
      html({ text }) {
        return escapeHtml(text);
      },
      image() {
        return "";
      },
      // Each heading's id is the slug article links use (#fragment), so a link to a section lands on it.
      heading({ tokens, depth, text }) {
        return `<h${depth} id="${escapeHtml(slugify(text))}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        const to = helpLinkHref(href, from);
        if (to === null) return inner;
        const external = /^(?:https?:)/i.test(to);
        return `<a href="${escapeHtml(to)}"${title ? ` title="${escapeHtml(title)}"` : ""}${
          external ? ' rel="noopener noreferrer" target="_blank"' : ""
        }>${inner}</a>`;
      },
    },
  });
  return md.parse(markdown, { async: false });
}

/**
 * Sends article `id`'s page; false (nothing sent) when this release has no such article. The page uses the document
 * page's stylesheet when the web assets are there (styles.css .help-page), and works without it.
 */
export async function sendHelpPage(res: ServerResponse, id: string, assetsRoot?: string): Promise<boolean> {
  const page = findHelpPage(await loadBundledHelpCatalog(), id);
  if (!page) return false;
  let css = "";
  try {
    const { manifest, integrity } = await readPageAssets(assetsRoot);
    const file = manifest["documents.css"];
    const digest = integrity?.["documents.css"];
    if (file)
      css = `<link rel="stylesheet" href="${STATIC_PREFIX}${escapeHtml(file)}"${
        digest ? ` integrity="${escapeHtml(digest)}" crossorigin="anonymous"` : ""
      }>`;
  } catch {
    // No web assets (a bare API server): the page is shown unstyled.
  }
  const nonce = randomBytes(18).toString("base64");
  const html =
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${escapeHtml(page.title)} · Wardby help</title>${css}</head>` +
    `<body class="help-body"><main class="help-page"><p class="help-nav"><a href="/d/">Work</a> · Help</p>` +
    `${helpArticleHtml(page.markdown, page.id)}</main></body></html>`;
  res
    .writeHead(200, { ...pageHeaders(nonce), "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
    .end(html);
  return true;
}
