/**
 * What a request to a router may carry besides its words (#796): the documents its run tree may read, and the
 * issue it is about. request_work and trigger_agent (on a router) share these checks, so both refuse the same way
 * before anything starts. Refusals carry fixed text and codes only: no document id, title or issue key is echoed.
 */
import { requireDocumentAccess } from "../../core/documents/access.js";
import { parseIssueRef } from "../../core/work/issue-refs.js";
import { trackedWorkItem } from "../../core/work/issue-links.js";
import { workViewerOf } from "../../core/work/loader.js";
import type { McpRequestContext } from "../context.js";
import { McpError } from "../errors.js";
import { viewerOf } from "./document-context.js";
import { mapped } from "./documents.js";

/** The most documents one request may carry. */
export const MAX_REQUEST_DOCUMENTS = 20;
const MAX_DOCUMENT_ID_CHARS = 128;
const MAX_ISSUE_REF_CHARS = 200;

export const REQUEST_DOCUMENTS_SCHEMA = {
  type: "array",
  items: { type: "string", minLength: 1, maxLength: MAX_DOCUMENT_ID_CHARS },
  maxItems: MAX_REQUEST_DOCUMENTS,
} as const;

export const REQUEST_ISSUE_SCHEMA = { type: "string", minLength: 1, maxLength: MAX_ISSUE_REF_CHARS } as const;

/** The `documents` argument, without repeats, or a 400 naming the tool and the field only. */
export function parseRequestDocuments(tool: string, value: unknown): string[] {
  const bad = () =>
    new McpError(
      400,
      `Invalid ${tool} arguments: documents: up to ${MAX_REQUEST_DOCUMENTS} document ids you can read.`,
    );
  if (!Array.isArray(value) || value.length > MAX_REQUEST_DOCUMENTS) throw bad();
  const ids: string[] = [];
  for (const v of value) {
    if (typeof v !== "string" || v.trim() === "" || v.length > MAX_DOCUMENT_ID_CHARS) throw bad();
    if (!ids.includes(v.trim())) ids.push(v.trim());
  }
  return ids;
}

/**
 * Each document, in the caller's order, when the caller can read all of them; document_not_found (404) for the
 * first one they cannot (missing and unreadable look the same, as everywhere else). Titles are stored, redacted
 * values the caller can already read.
 */
export async function readableRequestDocuments(
  ctx: McpRequestContext,
  ids: readonly string[],
): Promise<{ id: string; title: string }[]> {
  const viewer = viewerOf(ctx);
  const out: { id: string; title: string }[] = [];
  for (const id of ids) {
    const doc = await mapped(() => requireDocumentAccess(ctx.db, id, viewer, "read"));
    out.push({ id: doc.id, title: doc.title });
  }
  return out;
}

/**
 * The `issue` argument (jira:KEY or github:owner/repo#n) as a stored WorkItem id: invalid_request (400) when it is
 * not a ref, issue_not_tracked (400) unless an agent the caller can read links its project or repository (the
 * attach_issue rule).
 */
export async function trackedRequestIssue(ctx: McpRequestContext, tool: string, value: unknown): Promise<string> {
  let ref: { provider: string; key: string };
  try {
    if (typeof value !== "string" || value.length > MAX_ISSUE_REF_CHARS) throw new Error("invalid_request");
    ref = parseIssueRef(value);
  } catch {
    throw new McpError(400, `invalid_request: ${tool} issue must look like jira:PROJ-1 or github:owner/repo#1.`);
  }
  return mapped(() =>
    trackedWorkItem(ctx.db, ctx.providers.issueTrackers, {
      provider: ref.provider,
      key: ref.key,
      viewer: workViewerOf(ctx.principal.id, ctx.actsFor),
    }),
  );
}
