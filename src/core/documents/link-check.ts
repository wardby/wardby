/**
 * Links between Wardby documents. LINK_NOTE is the one instruction every writer's tools give (the native
 * doc_* tools and the MCP tools): link another document by its page path, never a full or invented address,
 * so a link works on whatever host serves Wardby. linkWarnings backs it up when Markdown is saved: links to
 * a placeholder host (example.com, .org, .net, or the .example domain, which are reserved for examples and
 * never real pages) and full addresses of a Wardby page are reported as warnings (our own text, no URLs),
 * never refused.
 */
import type { VersionWarning } from "./warnings.js";

export const LINK_NOTE =
  "To link to another Wardby document or design, use its page path as a Markdown link, such as [Wireframes](/d/<id>) (the path of its url or pagePath); never a full or invented web address.";

/** Markdown with fenced code blocks and code spans removed: a URL inside code is text, not a link. */
export function outsideCode(markdown: string): string {
  const kept: string[] = [];
  let fence: { ch: string; len: number } | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const m = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (m && m[1][0] === fence.ch && m[1].length >= fence.len) fence = null;
      continue;
    }
    if (m) {
      fence = { ch: m[1][0], len: m[1].length };
      continue;
    }
    kept.push(line.replace(/(`+)[\s\S]*?\1/g, ""));
  }
  return kept.join("\n");
}

const URL_IN_TEXT = /https?:\/\/[^\s<>()"'`\]]+/gi;
const PLACEHOLDER_HOST = /(?:^|\.)(?:example\.(?:com|org|net)|example)$/i;
/** A document page: /d/ and a cuid (what Document ids are). */
const PAGE_PATH = /^\/d\/c[a-z0-9]{20,30}\/?$/;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function linkWarnings(markdown: string): VersionWarning[] {
  let placeholder = 0;
  let fullPage = 0;
  for (const raw of outsideCode(markdown).match(URL_IN_TEXT) ?? []) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (PLACEHOLDER_HOST.test(url.hostname)) placeholder++;
    else if (PAGE_PATH.test(url.pathname)) fullPage++;
  }
  const out: VersionWarning[] = [];
  if (placeholder > 0)
    out.push({
      kind: "link",
      message: `${plural(placeholder, "link points", "links point")} to a placeholder address (example.com, .org, .net or .example), which is never a real page. Link a Wardby document by its path, such as /d/<id>.`,
    });
  if (fullPage > 0)
    out.push({
      kind: "link",
      message: `${plural(fullPage, "link uses", "links use")} a full address for a Wardby page; use the path alone, such as /d/<id>, so the link works on any host.`,
    });
  return out;
}
