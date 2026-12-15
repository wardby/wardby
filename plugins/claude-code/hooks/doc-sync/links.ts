// Pure: plain values in and out. No "claude-code" import, no I/O, and no runtime import of another file
// (src/claude-plugin/doc-sync.test.ts imports this under the repository's own tsconfig).
//
// Links between synced files (TDD D14): Wardby opens a document by its page path, /d/<id>, and resolves no
// relative link outside plan sets. So the text the sync publishes has each link to a synced file as /d/<id>,
// and the text it pulls has each /d/<id> of a followed document as the relative path again. The file on disk
// keeps its relative links. Code is text: fenced blocks and code spans (the rule of outsideCode in
// src/core/documents/link-check.ts), HTML comments and indented code blocks are skipped.

/** One link destination outside code: its 1-based line, where it sits in the text, and the text there. */
export type FoundLink = {
  line: number;
  /** Offsets of the destination in the whole text, `<…>` included when written so. */
  start: number;
  end: number;
  /** The destination as written, `<…>` included. */
  dest: string;
};

/** Why a link opens nothing in Wardby. */
export type DeadReason = "not markdown" | "not synced" | "missing";

/** What a link to a `.md` file in the workspace names, as the engine found it. */
export type LinkTarget =
  | { kind: "document"; documentId: string }
  /** A `.md` file under a sync root that exists and has no document yet: the link waits for one. */
  | { kind: "pending" }
  | { kind: "dead"; reason: DeadReason };

/** `[text](dest "title")`, `![alt](<dest>)`: the part before the destination, then the destination. */
const INLINE = /(!?\[[^\]\n]*\]\(\s*)(<[^<>\n]*>|[^\s()<>]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?\s*\)/g;
/** `[label]: dest "title"` alone on its line; a footnote (`[^1]: …`) is not one. */
const DEFINITION =
  /^( {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*)(<[^<>\n]*>|\S+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?\s*$/;
/** The fence rule of outsideCode: a line opening or closing a fenced block. */
const FENCE = /^\s*(`{3,}|~{3,})/;
/** The code-span rule of outsideCode. */
const CODE_SPAN = /(`+)[\s\S]*?\1/g;
/** A list item's marker: an indented line after a blank line inside a list continues the item, not code. */
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;

const blank = (text: string) => " ".repeat(text.length);

/** A line's indent, a tab counting as 4 spaces. */
function indentOf(line: string): number {
  let n = 0;
  for (const ch of line) {
    if (ch === " ") n += 1;
    else if (ch === "\t") n += 4 - (n % 4);
    else break;
  }
  return n;
}

/**
 * Every link destination of `markdown` outside code (TDD "Links"): inline links and images, and reference
 * definitions. Fenced blocks and code spans are skipped by outsideCode's rules, and HTML comments and indented
 * code blocks (4 spaces after a blank line, outside a list item) too. Autolinks and raw HTML are never links.
 */
export function linksOutsideCode(markdown: string): FoundLink[] {
  const found: FoundLink[] = [];
  let offset = 0;
  let fence: { ch: string; len: number } | null = null;
  let isComment = false;
  let isIndentedCode = false;
  let isList = false;
  let wasBlank = true;
  const lines = markdown.split("\n");
  lines.forEach((line, i) => {
    const at = offset;
    offset += line.length + 1;
    const isBlank = line.trim() === "";
    if (fence) {
      const m = FENCE.exec(line);
      if (m && (m[1] as string)[0] === fence.ch && (m[1] as string).length >= fence.len) fence = null;
      wasBlank = false;
      return;
    }
    if (!isComment) {
      const m = FENCE.exec(line);
      if (m) {
        fence = { ch: (m[1] as string)[0] as string, len: (m[1] as string).length };
        isIndentedCode = false;
        wasBlank = false;
        return;
      }
    }
    if (isBlank) {
      wasBlank = true;
      return;
    }
    const indent = indentOf(line);
    if (!isComment && indent >= 4 && !isList && (wasBlank || isIndentedCode)) {
      isIndentedCode = true;
      wasBlank = false;
      return;
    }
    isIndentedCode = false;
    if (LIST_ITEM.test(line)) isList = true;
    else if (indent < 4 && wasBlank) isList = false;
    wasBlank = false;

    // Code spans by outsideCode's rule, then HTML comments, which may run across lines.
    const spans = line.replace(CODE_SPAN, blank);
    let masked = "";
    for (let pos = 0; pos < spans.length;) {
      if (isComment) {
        const end = spans.indexOf("-->", pos);
        const stop = end < 0 ? spans.length : end + 3;
        masked += blank(spans.slice(pos, stop));
        pos = stop;
        if (end >= 0) isComment = false;
      } else {
        const open = spans.indexOf("<!--", pos);
        const stop = open < 0 ? spans.length : open;
        masked += spans.slice(pos, stop);
        pos = stop;
        if (open >= 0) isComment = true;
      }
    }

    const definition = DEFINITION.exec(masked);
    if (definition) {
      const start = at + (definition[1] as string).length;
      const dest = definition[2] as string;
      found.push({ line: i + 1, start, end: start + dest.length, dest });
      return;
    }
    for (const m of masked.matchAll(INLINE)) {
      const start = at + (m.index ?? 0) + (m[1] as string).length;
      const dest = m[2] as string;
      found.push({ line: i + 1, start, end: start + dest.length, dest });
    }
  });
  return found;
}

/** `path` with "." and ".." folded, "/" as the separator; null when ".." climbs above the top. */
function normalize(path: string): string | null {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(part);
  }
  return `/${out.join("/")}`;
}

const dirOf = (file: string): string => file.slice(0, Math.max(file.lastIndexOf("/"), 0)) || "/";

/** `path` below `dir`, or null when it is not strictly inside it. */
function below(dir: string, path: string): string | null {
  const base = dir.replace(/\/+$/, "");
  return path.startsWith(`${base}/`) && path.length > base.length + 1 ? path.slice(base.length + 1) : null;
}

/** What one destination is, before any lookup: not a relative link, a dead one, or a `.md` file in the workspace. */
type Classified = { kind: "keep" } | { kind: "dead"; reason: DeadReason } | { kind: "md"; abs: string; anchor: string };

function classify(dest: string, file: string, workspace: string): Classified {
  const raw = dest.startsWith("<") ? dest.slice(1, -1) : dest;
  const hash = raw.indexOf("#");
  const path = hash < 0 ? raw : raw.slice(0, hash);
  const anchor = hash < 0 ? "" : raw.slice(hash);
  // A scheme (https:, mailto:), a page path, an anchor alone, nothing, or a query: Wardby's own, or as written.
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("/") || path === "" || path.includes("?")) {
    return { kind: "keep" };
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return { kind: "dead", reason: "missing" };
  }
  if (!decoded.endsWith(".md")) return { kind: "dead", reason: "not markdown" };
  const abs = normalize(`${dirOf(file)}/${decoded}`);
  if (abs === null || below(workspace, abs) === null) return { kind: "dead", reason: "not synced" };
  return { kind: "md", abs, anchor };
}

/**
 * The absolute paths of the `.md` files in the workspace that the links of `markdown` (the file at `file`, both
 * absolute) name: what the engine looks up before publishForm. Each once, in the order first linked.
 */
export function linkedPaths(markdown: string, file: string, workspace: string): string[] {
  const paths = new Set<string>();
  for (const link of linksOutsideCode(markdown)) {
    const c = classify(link.dest, file, workspace);
    if (c.kind === "md") paths.add(c.abs);
  }
  return [...paths];
}

/** The text the sync publishes for a file, and what its links name. */
export type PublishForm = {
  text: string;
  /** Workspace-relative paths of linked `.md` files under a root that have no document yet. */
  pending: string[];
  /** The links that open nothing in Wardby: by line and reason, never by their text. */
  dead: { line: number; reason: DeadReason }[];
};

/**
 * `markdown` (the file at `file`) as the sync publishes it (TDD D14): each link to a synced file, in any set,
 * as `/d/<id>` with its `#anchor` kept; every other link as written. `targetOf` answers for each path
 * linkedPaths gave. A relative link that opens nothing in Wardby (another type of file, outside the sync roots,
 * missing) is dead; one to a `.md` file still waiting for its document is pending.
 */
export function publishForm(
  markdown: string,
  file: string,
  workspace: string,
  targetOf: (abs: string) => LinkTarget,
): PublishForm {
  let text = "";
  let at = 0;
  const pending = new Set<string>();
  const dead: PublishForm["dead"] = [];
  for (const link of linksOutsideCode(markdown)) {
    const c = classify(link.dest, file, workspace);
    if (c.kind === "keep") continue;
    if (c.kind === "dead") {
      dead.push({ line: link.line, reason: c.reason });
      continue;
    }
    const target = targetOf(c.abs);
    if (target.kind === "dead") dead.push({ line: link.line, reason: target.reason });
    else if (target.kind === "pending") pending.add(below(workspace, c.abs) as string);
    else {
      text += `${markdown.slice(at, link.start)}/d/${target.documentId}${c.anchor}`;
      at = link.end;
    }
  }
  return { text: text + markdown.slice(at), pending: [...pending], dead };
}

/** A Wardby page path, alone or as a full address: /d/<id>, a trailing "/" and an #anchor allowed. */
const PAGE_LINK = /^(?:https?:\/\/[^/\s]+)?\/d\/([A-Za-z0-9_-]+)\/?(#.*)?$/;

/** A path segment as a Markdown link destination: what would break the link is percent-encoded. */
function encodeSegment(segment: string): string {
  return segment.replace(/[\s%#?()<>[\]\\]/gu, (ch) => {
    const encoded = encodeURIComponent(ch);
    return encoded !== ch ? encoded : `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;
  });
}

/** The relative link from the file at `file` to the file at `target` (both absolute), each segment encoded. */
export function relativeLink(file: string, target: string): string {
  const from = dirOf(file).split("/").filter(Boolean);
  const to = target.split("/").filter(Boolean);
  let same = 0;
  while (same < from.length && same < to.length - 1 && from[same] === to[same]) same += 1;
  const up = from.slice(same).map(() => "..");
  return [...up, ...to.slice(same).map(encodeSegment)].join("/");
}

/**
 * Wardby's `markdown`, pulled into the file at `file`, as the file keeps it (TDD D14): each link to the page of a
 * document `pathOf` knows (archived ones included), as `/d/<id>` or a full address ending in it, becomes the
 * relative path to its file, keeping any #anchor. Every other link stays as written.
 */
export function localForm(markdown: string, file: string, pathOf: (documentId: string) => string | undefined): string {
  let text = "";
  let at = 0;
  for (const link of linksOutsideCode(markdown)) {
    const raw = link.dest.startsWith("<") ? link.dest.slice(1, -1) : link.dest;
    const m = PAGE_LINK.exec(raw);
    const target = m ? pathOf(m[1] as string) : undefined;
    if (!m || target === undefined) continue;
    text += `${markdown.slice(at, link.start)}${relativeLink(file, target)}${m[2] ?? ""}`;
    at = link.end;
  }
  return text + markdown.slice(at);
}
