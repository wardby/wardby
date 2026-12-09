/**
 * The bundled help as web pages (#721 D1): `/web/help/<id>` shows one article of this release's help (the same
 * catalog search_help and get_help_article read), so the document page's and the review panel's "Help" links open
 * the matching article in the browser. Help is part of the release, not instance data: no sign-in, nothing about the
 * instance or the viewer on the page. The Markdown is the release's own; raw HTML in it is shown as text, images are
 * left out, and a link to another article becomes that article's page (any other relative link is plain text).
 */
import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import { Marked, Renderer } from "marked";
import { escapeHtml } from "../core/html-escape.js";
import { HELP_GROUPS, slugify, type HelpCatalog, type HelpPage } from "../help/catalog.js";
import { loadBundledHelpCatalog } from "../help/runtime.js";
import { findHelpPage, searchHelp } from "../help/search.js";
import { pageHeaders } from "./security.js";
import { pageStylesheet } from "./page.js";

/** An article's page: `/web/help/<id>`, the id as get_help_article takes it (`errors/<code>` for an error code). */
export const HELP_PAGE = /^\/web\/help\/((?:errors\/)?[a-z0-9][a-z0-9_-]{0,80})$/;

/** The help index (#721 e4): every article in groups, and a search box (`?q=`). */
export const HELP_INDEX = /^\/web\/help\/?$/;

/** The error codes' list (#721 D-R16-9): the address people try after seeing "Error codes". */
export const HELP_ERRORS = /^\/web\/help\/errors\/?$/;

/** Any other address under the help: the help 404 page, never the raw JSON 404 (#721 D-R16-9). */
export const HELP_ANY = /^\/web\/help\/(.*)$/;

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
      // A wide table scrolls in its own box: the page never scrolls sideways (#721 e6).
      table(token) {
        return `<div class="help-table">${Renderer.prototype.table.call(this, token)}</div>\n`;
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

/** Sections an article needs before it gets an "On this page" list (#721 e2). */
const TOC_MIN_SECTIONS = 4;

/** The browser tab's title: the article's H1 (the task in the reader's words), else its title (#721 e3). */
export const helpTabTitle = (page: HelpPage): string => page.headings.find((h) => h.level === 1)?.text ?? page.title;

/**
 * An article's page body (#721 e1, e2): the article, its summary as the lead under the H1, and an "On this page" list
 * of its sections when it has four or more.
 */
export function helpArticleBody(page: HelpPage): string {
  const html = helpArticleHtml(page.markdown, page.id);
  const sections = page.headings.filter((h) => h.level === 2);
  const toc =
    sections.length >= TOC_MIN_SECTIONS
      ? `<nav class="help-toc" aria-label="On this page"><p class="help-toc-head">On this page</p><ul>${sections
          .map((h) => `<li><a href="#${escapeHtml(h.slug)}">${escapeHtml(h.text.replace(/[`*_]/g, ""))}</a></li>`)
          .join("")}</ul></nav>`
      : "";
  const lead = `<p class="help-lead">${escapeHtml(page.summary)}</p>`;
  const h1End = html.indexOf("</h1>");
  const body = h1End >= 0 ? `${html.slice(0, h1End + 5)}\n${lead}${toc}${html.slice(h1End + 5)}` : lead + toc + html;
  return `<article class="help-article">${body}</article>`;
}

const searchBox = (query: string): string =>
  '<form class="help-search" method="get" action="/web/help/" role="search">' +
  '<label for="help-q">Search help</label>' +
  `<input id="help-q" type="search" name="q" value="${escapeHtml(query)}" autocomplete="off">` +
  '<button type="submit">Search</button></form>';

const ERROR_GROUP = "Error codes";
const OTHER_GROUP = "Other";
const pageLink = (p: HelpPage): string =>
  `<li><a href="${escapeHtml(helpPageHref(p.id))}">${escapeHtml(p.title)}</a><span class="help-sum muted">${escapeHtml(
    p.summary,
  )}</span></li>`;
const byTitle = (a: HelpPage, b: HelpPage): number => a.title.localeCompare(b.title, "en", { sensitivity: "base" });

/**
 * The help index's body (#721 e4): with a query, what search_help finds, in its order; otherwise every article under
 * its group (HELP_GROUPS, in that order, then Other), and the error codes last, folded with their count.
 */
export function helpIndexBody(catalog: HelpCatalog, query: string): string {
  const q = query.trim();
  if (q) {
    const found = searchHelp(catalog, q);
    const list = found.length
      ? `<ul class="help-list">${found.map((r) => pageLink(r.page)).join("")}</ul>`
      : `<p>No help article matches “${escapeHtml(q)}”. <a href="/web/help/">All help</a></p>`;
    return `<h1>Search help</h1>${searchBox(q)}${list}`;
  }
  const groups = new Map<string, HelpPage[]>();
  for (const p of catalog.pages) {
    const g = p.id.startsWith("errors/")
      ? ERROR_GROUP
      : p.group && (HELP_GROUPS as readonly string[]).includes(p.group)
        ? p.group
        : OTHER_GROUP;
    groups.set(g, [...(groups.get(g) ?? []), p]);
  }
  const list = (g: string) => `<ul class="help-list">${[...groups.get(g)!].sort(byTitle).map(pageLink).join("")}</ul>`;
  const sections = [...HELP_GROUPS, OTHER_GROUP]
    .filter((g) => groups.has(g))
    .map((g) => `<section class="help-group"><h2>${escapeHtml(g)}</h2>${list(g)}</section>`)
    .join("");
  const errors = groups.has(ERROR_GROUP)
    ? `<details class="help-group help-errors"><summary><h2 class="help-fold">${ERROR_GROUP}</h2> <span class="count">${
        groups.get(ERROR_GROUP)!.length
      }</span></summary>${list(ERROR_GROUP)}</details>`
    : "";
  return `<h1>Help</h1>${searchBox("")}${sections}${errors}`;
}

/** The error codes' page (#721 D-R16-9): every error article, open, with the search box. */
export function helpErrorsBody(catalog: HelpCatalog): string {
  const pages = catalog.pages.filter((p) => p.id.startsWith("errors/")).sort(byTitle);
  return `<h1>${ERROR_GROUP}</h1>${searchBox("")}<ul class="help-list">${pages.map(pageLink).join("")}</ul>`;
}

/** A missing article's body (#721 e5): says so, with the search box and a link to all help. */
export const helpNotFoundBody = (id: string): string =>
  `<h1>Help article not found</h1><p>No help article called “${escapeHtml(id)}”.</p>${searchBox(
    "",
  )}<p><a href="/web/help/">All help</a></p>`;

/** The help pages' shared frame: the document page's stylesheet when the web assets are there, and the top line. */
async function sendHelpFrame(
  res: ServerResponse,
  status: number,
  tabTitle: string,
  body: string,
  assetsRoot?: string,
): Promise<void> {
  const css = await pageStylesheet(assetsRoot);
  const nonce = randomBytes(18).toString("base64");
  const html =
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${escapeHtml(tabTitle)} · Wardby help</title>${css}</head>` +
    `<body class="help-body"><main class="help-page"><p class="help-nav"><a href="/d/">Work</a> · ` +
    `<a href="/web/help/">Help</a></p>${body}</main></body></html>`;
  res
    .writeHead(status, {
      ...pageHeaders(nonce),
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    })
    .end(html);
}

/** Sends article `id`'s page; a missing one gets the help 404 page (#721 e5). */
export async function sendHelpPage(res: ServerResponse, id: string, assetsRoot?: string): Promise<void> {
  const page = findHelpPage(await loadBundledHelpCatalog(), id);
  if (!page) return sendHelpFrame(res, 404, "Not found", helpNotFoundBody(id), assetsRoot);
  return sendHelpFrame(res, 200, helpTabTitle(page), helpArticleBody(page), assetsRoot);
}

/** Sends the error codes' list (#721 D-R16-9). */
export async function sendHelpErrors(res: ServerResponse, assetsRoot?: string): Promise<void> {
  return sendHelpFrame(res, 200, ERROR_GROUP, helpErrorsBody(await loadBundledHelpCatalog()), assetsRoot);
}

/** Sends the help 404 page for an address that is no article (#721 D-R16-9). */
export async function sendHelpNotFound(res: ServerResponse, rest: string, assetsRoot?: string): Promise<void> {
  return sendHelpFrame(res, 404, "Not found", helpNotFoundBody(rest), assetsRoot);
}

/** Sends the help index, or search results for `query` (#721 e4). */
export async function sendHelpIndex(res: ServerResponse, query: string, assetsRoot?: string): Promise<void> {
  return sendHelpFrame(
    res,
    200,
    query.trim() ? "Search" : "All articles",
    helpIndexBody(await loadBundledHelpCatalog(), query),
    assetsRoot,
  );
}
