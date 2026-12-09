/**
 * The issue documents block (work index spec §3), pure: what Wardby writes into an issue's description, and how it
 * finds and replaces its own part. GitHub: Markdown between hidden markers, everything outside them kept byte for
 * byte. Jira: an ADF tail (the last rule, the heading, the index link) replaced from that rule to the end.
 *
 * No document content: only titles, states and links (a status page is a title, a link and its update time; its
 * text never reaches the tracker). A pin's note is the one text people wrote about a document, written like a title.
 * Titles are people's and agents' text, so they are written as text (escaped, never as links or block syntax).
 * Redaction must see the raw text, before escaping changes its bytes: pass `redact` (the shared exact-value redactor
 * over the writer's secret values).
 */
import { createHash } from "node:crypto";
import type { AdfNode } from "../../providers/issue-tracker/adf.js";
import { coarseLabel, type CoarseChild } from "./state.js";
import type { StageMark } from "./strip.js";

export const GITHUB_START = "<!-- wardby:documents -->";
export const GITHUB_END = "<!-- /wardby:documents -->";
export const BLOCK_HEADING = "Wardby documents";
const FOOTER = {
  github: "Kept up to date by Wardby. Delete this block to stop it.",
  jira: "Kept up to date by Wardby. Delete this section to stop it.",
} as const;
const INDEX_LINK_TEXT = "Open in Wardby";
const CHILDREN_LABEL = "Child tickets";
const STATUS_LABEL = "Status";
const PINNED_LABEL = "Pinned";
const EMPTY_LINE = "No documents yet.";
const ZWSP = "\u200B";

export interface BlockModel {
  /** The project strip as one plain line (stripLine); empty for none. */
  strip: string;
  /** Status pages (#721 §4), first: title, link and update time (ISO) only, never their text. */
  status?: { title: string; url: string; updatedAt: string }[];
  /** Pinned documents (#721 §12) after them, in pin order; `state` is the word for the state (stateText). */
  pinned?: { title: string; url: string; state: string; label: string | null; note: string | null }[];
  sets: { title: string; summary: string; url: string }[];
  children: { key: string; title: string; coarse: CoarseChild; url: string }[];
  indexUrl: string;
  parent?: { key: string; title: string };
}

export interface RenderOptions {
  /** Applied to every piece of free text before escaping (the writer's exact-value redactor). */
  redact?: (text: string) => string;
}

/** "2026-12-04 10:30 UTC" from an ISO time; empty when it is not one. */
function updatedText(iso: string): string {
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? "" : `updated ${t.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const MARK_SYMBOL: Record<StageMark, string> = {
  done: "✓",
  progress: "●",
  partial: "◐",
  todo: "○",
  parked: "‖",
  stopped: "■",
};

/** The strip as one line: "✓ Concepts · ● Plan · ○ Build"; a stage the writer cannot name keeps only its mark. */
export function stripLine(stages: ReadonlyArray<{ label: string | null; mark: StageMark }>): string {
  return stages.map((s) => (s.label ? `${MARK_SYMBOL[s.mark]} ${s.label}` : MARK_SYMBOL[s.mark])).join(" · ");
}

/** A url Wardby links: http(s) and nothing that could end a Markdown link or open HTML. */
function linkable(url: string): boolean {
  return /^https?:\/\/[^\s()<>[\]`"'\\]+$/.test(url);
}

/** One line of plain text: control characters and line breaks become spaces. */
function oneLine(text: string, opts: RenderOptions): string {
  const raw = opts.redact ? opts.redact(text) : text;
  return (
    raw
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/**
 * GitHub Markdown text: inline syntax backslash-escaped, `<`, `>` and `&` as entities (so no `<!--`, `-->` or
 * marker text can appear), and `@` followed by a zero-width space so no mention notifies anyone or starts a run.
 */
function githubText(text: string): string {
  return text
    .replace(/[\\`*_[\]()|~!]/g, "\\$&")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/@/g, `@${ZWSP}`);
}

/** Jira Markdown text (markdownToAdf has no escapes): link and bold openers broken with a zero-width space. */
function jiraText(text: string): string {
  return text.replace(/\]\(/g, `]${ZWSP}(`).replace(/\*\*/g, `*${ZWSP}*`);
}

/**
 * Text that starts a line or a list item's content and begins with block syntax (heading, quote, list, rule, fence,
 * table) is kept from opening it: GitHub backslash-escapes the marker, Jira's Markdown gets a zero-width space first.
 */
function guardLineStart(line: string, provider: "github" | "jira"): string {
  if (!/^(?:[#>+\-=*|]|\d+[.)]|```|~~~|\\)/.test(line)) return line;
  if (provider === "jira") return `${ZWSP}${line}`;
  if (/^[#>+\-=*|]/.test(line)) return `\\${line}`;
  const ordered = /^(\d+)([.)])/.exec(line);
  return ordered ? `${ordered[1]}\\${line.slice(ordered[1].length)}` : line;
}

const isEmpty = (m: BlockModel): boolean =>
  m.sets.length === 0 && m.children.length === 0 && !m.status?.length && !m.pinned?.length;

export function blockMarkdown(m: BlockModel, provider: "github" | "jira", opts: RenderOptions = {}): string {
  const text = (s: string) => {
    const one = oneLine(s, opts);
    return provider === "github" ? githubText(one) : jiraText(one);
  };
  const link = (label: string, url: string) => (linkable(url) ? `[${label}](${url})` : label);
  const out: string[] = [`### ${BLOCK_HEADING}`];
  const item = (content: string) => out.push(`- ${guardLineStart(content, provider)}`);
  const strip = text(m.strip);
  if (strip) out.push("", guardLineStart(strip, provider));
  if (m.parent) out.push("", `Part of ${text(`${m.parent.key} ${m.parent.title}`)}`);
  if (m.status?.length) {
    out.push("", `**${STATUS_LABEL}**`, "");
    for (const d of m.status) {
      const when = updatedText(d.updatedAt);
      item(`${link(text(d.title) || "Untitled", d.url)}${when ? ` — ${when}` : ""}`);
    }
  }
  if (m.pinned?.length) {
    out.push("", `**${PINNED_LABEL}**`, "");
    for (const d of m.pinned) {
      const note = d.note ? text(d.note) : "";
      const state = [text(d.state), d.label ? text(d.label) : ""].filter(Boolean).join(" · ");
      item(`${link(text(d.title) || "Untitled", d.url)} — ${state}${note ? `: ${note}` : ""}`);
    }
  }
  if (m.sets.length > 0) {
    out.push("");
    for (const s of m.sets) item(`${link(text(s.title) || "Untitled", s.url)} — ${text(s.summary)}`);
  }
  if (m.children.length > 0) {
    out.push("", `**${CHILDREN_LABEL}**`, "");
    for (const c of m.children) item(`${link(text(`${c.key} ${c.title}`), c.url)} — ${coarseLabel(c.coarse)}`);
  }
  if (isEmpty(m)) out.push("", EMPTY_LINE);
  out.push("", link(INDEX_LINK_TEXT, m.indexUrl), "", `_${FOOTER[provider]}_`);
  return out.join("\n");
}

/** sha256 hex of what is written: the rendered (GitHub) Markdown, redacted when `redact` is given. */
export function blockHash(m: BlockModel, opts: RenderOptions = {}): string {
  const md = blockMarkdown(m, "github", opts);
  return createHash("sha256")
    .update(opts.redact ? opts.redact(md) : md)
    .digest("hex");
}

/** Whitespace that is not a line break (what `[^\S\r\n]` matches). */
const isInlineSpace = (c: string): boolean => c !== "\r" && c !== "\n" && /\s/.test(c);

/**
 * Where the trailing blank lines start: the shortest prefix that drops every trailing `\r?\n` followed only by
 * inline whitespace. One scan from the end (linear; a regex here backtracks quadratically on long newline runs).
 */
function trailingBlankLinesStart(body: string): number {
  let cut = body.length;
  for (;;) {
    let p = cut;
    while (p > 0 && isInlineSpace(body[p - 1])) p--;
    if (p === 0 || body[p - 1] !== "\n") return cut;
    p--;
    if (p > 0 && body[p - 1] === "\r") p--;
    cut = p;
  }
}

function occurrences(body: string, marker: string): number[] {
  const at: number[] = [];
  for (let i = body.indexOf(marker); i !== -1; i = body.indexOf(marker, i + 1)) at.push(i);
  return at;
}

/**
 * The body with `block` between the documents markers. No markers: appended after the last non-blank line as
 * `---`, the start marker, the block, the end marker (or `removed` when Wardby wrote it before: a person deleted
 * it). Markers malformed (one missing, repeated, reversed) or a block carrying a marker: `refused`.
 */
export function replaceGithubSection(
  body: string,
  block: string,
  wroteBefore: boolean,
): { body: string } | { removed: true } | { unchanged: true } | { refused: true } {
  if (block.includes(GITHUB_START) || block.includes(GITHUB_END)) return { refused: true };
  const starts = occurrences(body, GITHUB_START);
  const ends = occurrences(body, GITHUB_END);
  if (starts.length === 0 && ends.length === 0) {
    if (wroteBefore) return { removed: true };
    // Only trailing blank lines go: the last line with text keeps every byte (trailing spaces, NBSP) as written.
    const trimmed = body.slice(0, trailingBlankLinesStart(body));
    const kept = trimmed.trim() === "" ? "" : trimmed;
    const section = `---\n${GITHUB_START}\n${block}\n${GITHUB_END}`;
    return { body: kept ? `${kept}\n\n${section}` : section };
  }
  if (starts.length !== 1 || ends.length !== 1 || ends[0] < starts[0]) return { refused: true };
  const next = `${body.slice(0, starts[0] + GITHUB_START.length)}\n${block}\n${body.slice(ends[0])}`;
  return next === body ? { unchanged: true } : { body: next };
}

const textNode = (text: string, href?: string): AdfNode =>
  href ? { type: "text", text, marks: [{ type: "link", attrs: { href } }] } : { type: "text", text };
const paragraph = (...content: AdfNode[]): AdfNode => ({ type: "paragraph", content: content.filter((n) => n.text) });

/** The Jira tail: a rule, the level 3 heading, a paragraph per line, link marks for http(s) urls, the footer. */
export function blockAdf(m: BlockModel, opts: RenderOptions = {}): AdfNode[] {
  const text = (s: string) => oneLine(s, opts);
  const href = (url: string) => (linkable(url) ? url : undefined);
  const out: AdfNode[] = [
    { type: "rule" },
    { type: "heading", attrs: { level: 3 }, content: [textNode(BLOCK_HEADING)] },
  ];
  const strip = text(m.strip);
  if (strip) out.push(paragraph(textNode(strip)));
  if (m.parent) out.push(paragraph(textNode(`Part of ${text(`${m.parent.key} ${m.parent.title}`)}`)));
  if (m.status?.length) out.push(paragraph({ ...textNode(STATUS_LABEL), marks: [{ type: "strong" }] }));
  for (const d of m.status ?? []) {
    const when = updatedText(d.updatedAt);
    out.push(paragraph(textNode(text(d.title) || "Untitled", href(d.url)), textNode(when ? ` — ${when}` : "")));
  }
  if (m.pinned?.length) out.push(paragraph({ ...textNode(PINNED_LABEL), marks: [{ type: "strong" }] }));
  for (const d of m.pinned ?? []) {
    const note = d.note ? text(d.note) : "";
    const state = [text(d.state), d.label ? text(d.label) : ""].filter(Boolean).join(" · ");
    out.push(
      paragraph(textNode(text(d.title) || "Untitled", href(d.url)), textNode(` — ${state}${note ? `: ${note}` : ""}`)),
    );
  }
  for (const s of m.sets) {
    out.push(paragraph(textNode(text(s.title) || "Untitled", href(s.url)), textNode(` — ${text(s.summary)}`)));
  }
  if (m.children.length > 0) out.push(paragraph({ ...textNode(CHILDREN_LABEL), marks: [{ type: "strong" }] }));
  for (const c of m.children) {
    out.push(paragraph(textNode(text(`${c.key} ${c.title}`), href(c.url)), textNode(` — ${coarseLabel(c.coarse)}`)));
  }
  if (isEmpty(m)) out.push(paragraph(textNode(EMPTY_LINE)));
  out.push(paragraph(textNode(INDEX_LINK_TEXT, href(m.indexUrl))));
  out.push(paragraph({ ...textNode(FOOTER.jira), marks: [{ type: "em" }] }));
  return out;
}

const headingText = (n: AdfNode | undefined): string =>
  n?.type === "heading" ? (n.content ?? []).map((c) => c.text ?? "").join("") : "";

function linksTo(nodes: AdfNode[], url: string): boolean {
  return nodes.some(
    (n) =>
      (n.marks ?? []).some((mark) => mark.type === "link" && mark.attrs?.href === url) || linksTo(n.content ?? [], url),
  );
}

/** Canonical JSON for comparing ADF: keys sorted, Jira's own `localId` attributes left out. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([k, v]) => k !== "localId" && v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * The description with `block` (blockAdf's nodes) as its tail. Wardby's tail is the last `rule` followed by a
 * heading reading BLOCK_HEADING, with a link to `indexUrl` from there to the end; it is replaced from that rule on.
 * No tail: appended (or `removed` when Wardby wrote it before: a person deleted it).
 */
export function replaceAdfTail(
  doc: AdfNode | null,
  block: AdfNode[],
  indexUrl: string,
  wroteBefore: boolean,
): { doc: AdfNode } | { removed: true } | { unchanged: true } {
  const content = doc?.content ?? [];
  let at = -1;
  for (let i = content.length - 2; i >= 0; i--) {
    if (
      content[i].type === "rule" &&
      headingText(content[i + 1]) === BLOCK_HEADING &&
      linksTo(content.slice(i), indexUrl)
    ) {
      at = i;
      break;
    }
  }
  if (at === -1) {
    if (wroteBefore) return { removed: true };
    return { doc: { ...(doc ?? { type: "doc", version: 1 }), content: [...content, ...block] } };
  }
  if (canonical(content.slice(at)) === canonical(block)) return { unchanged: true };
  return { doc: { ...(doc as AdfNode), content: [...content.slice(0, at), ...block] } };
}
