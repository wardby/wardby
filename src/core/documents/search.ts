/**
 * Search inside one version of a document or design, shared by the MCP search_document tool and native agents'
 * doc_search (one behaviour, one result shape). The query is plain text, never a pattern. It reads only what is
 * already stored for the version, which was redacted of secret values when it was written: no new source of text.
 */
import { z } from "zod";
import type { VersionContent } from "./content.js";
import { MAX_FILE_PATH_CHARS, MAX_READ_PATHS } from "./limits.js";

/** Matches one search returns by default, and at most. */
export const DEFAULT_SEARCH_LIMIT = 50;
export const MAX_SEARCH_LIMIT = 200;
/** A query's length in characters. */
export const MAX_SEARCH_QUERY_CHARS = 200;
/** Characters of context kept on each side of a match, within its line. */
const CONTEXT_CHARS = 80;

/** The arguments both search tools validate (MCP search_document; native doc_search adds .strict()). */
export const SearchArgsSchema = z.object({
  documentId: z.string().min(1).max(128),
  query: z.string().min(1).max(MAX_SEARCH_QUERY_CHARS),
  matchCase: z.boolean().optional(),
  paths: z.array(z.string().min(1).max(MAX_FILE_PATH_CHARS)).min(1).max(MAX_READ_PATHS).optional(),
  versionNumber: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(MAX_SEARCH_LIMIT).optional(),
});

/** The search arguments' JSON schema properties, shared by both tools. */
export const searchArgsJsonProperties = {
  query: {
    type: "string",
    minLength: 1,
    maxLength: MAX_SEARCH_QUERY_CHARS,
    description: "Plain text to find (not a pattern): a colour such as #4A1A7A, a word, a heading, a CSS rule.",
  },
  matchCase: { type: "boolean", description: "Match upper and lower case exactly. Default false." },
  paths: {
    type: "array",
    items: { type: "string", minLength: 1, maxLength: MAX_FILE_PATH_CHARS },
    minItems: 1,
    maxItems: MAX_READ_PATHS,
    description:
      'A design only: search just these files ("manifest.json", "brand.md", "boards/<id>.html"). An unknown path is refused with document_file_not_found; paths on a document with invalid_arguments.',
  },
  versionNumber: { type: "integer", minimum: 1, description: "A version number; default the current version." },
  limit: {
    type: "integer",
    minimum: 1,
    maximum: MAX_SEARCH_LIMIT,
    description: `Matches returned at most (default ${DEFAULT_SEARCH_LIMIT}); counts and total still count every match.`,
  },
} as const;

/** One match: its file (none for a Markdown document), 1-based line, the exact text matched and its line around it. */
export type SearchMatch = { path?: string; line: number; text: string; context: string };
export type SearchResult = {
  matches: SearchMatch[];
  /** A design's files with at least one match, in path order (none for a Markdown document). */
  counts?: { path: string; matches: number }[];
  total: number;
  truncated: boolean;
};

/**
 * paths that do not fit: invalid_arguments (paths on a Markdown document) or document_file_not_found (a path the
 * design does not have). Carries no path or content.
 */
export class SearchPathsError extends Error {
  constructor(code: "invalid_arguments" | "document_file_not_found") {
    super(code);
    this.name = "SearchPathsError";
  }
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every match of query in one text, not overlapping, from the start; at most `keep` of them in full. */
function searchText(
  text: string,
  query: string,
  matchCase: boolean,
  keep: number,
): { count: number; found: Omit<SearchMatch, "path">[] } {
  // A literal pattern: the i flag keeps each match's index and length in the original text, which lowercasing
  // the text would not for every character.
  const re = new RegExp(escape(query), matchCase ? "gu" : "giu");
  const found: Omit<SearchMatch, "path">[] = [];
  let count = 0;
  let line = 1;
  let scanned = 0;
  for (const m of text.matchAll(re)) {
    count++;
    if (found.length >= keep) continue;
    const at = m.index;
    for (let i = text.indexOf("\n", scanned); i !== -1 && i < at; i = text.indexOf("\n", i + 1)) line++;
    scanned = at;
    const end = at + m[0].length;
    const lineStart = text.lastIndexOf("\n", at - 1) + 1;
    let lineEnd = text.indexOf("\n", end);
    if (lineEnd === -1) lineEnd = text.length;
    if (lineEnd > lineStart && text[lineEnd - 1] === "\r") lineEnd--;
    const from = Math.max(lineStart, at - CONTEXT_CHARS);
    const to = Math.max(end, Math.min(lineEnd, end + CONTEXT_CHARS));
    found.push({ line, text: m[0], context: text.slice(from, to) });
  }
  return { count, found };
}

/**
 * Searches a version's content: every text file of a design (boards, manifest.json, brand.md) in path order, or
 * only `paths`; or a Markdown document. Throws SearchPathsError for paths on a Markdown document or a path the
 * design does not have.
 */
export function searchContent(
  content: VersionContent,
  input: { query: string; matchCase?: boolean; paths?: string[]; limit?: number },
): SearchResult {
  const limit = Math.min(input.limit ?? DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT);
  const matchCase = input.matchCase ?? false;
  if (content.format === "markdown") {
    if (input.paths) throw new SearchPathsError("invalid_arguments");
    const { count, found } = searchText(content.markdown, input.query, matchCase, limit);
    return { matches: found, total: count, truncated: count > found.length };
  }
  const files = content.files;
  if (input.paths?.some((p) => !Object.hasOwn(files, p))) throw new SearchPathsError("document_file_not_found");
  const paths = [...new Set(input.paths ?? Object.keys(files))].sort();
  const matches: SearchMatch[] = [];
  const counts: { path: string; matches: number }[] = [];
  let total = 0;
  for (const path of paths) {
    const { count, found } = searchText(files[path], input.query, matchCase, limit - matches.length);
    if (count === 0) continue;
    counts.push({ path, matches: count });
    total += count;
    for (const f of found) matches.push({ path, ...f });
  }
  return { matches, counts, total, truncated: total > matches.length };
}
