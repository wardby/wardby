/**
 * Issue references as callers write them (`jira:PROJ-1`, `github:owner/repo#1`): the one parser the web API and the
 * MCP tools share, and the refs a document's issues are listed as. Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { COUNTED_LINK, projectIssuesOf } from "./project-issue.js";

const JIRA_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const GITHUB_KEY = /^[\w.-]+\/[\w.-]+#\d+$/;

/** `jira:PROJ-1` or `github:owner/repo#1`, normalized as keys are stored; `invalid_request` otherwise. */
export function parseIssueRef(value: string): { provider: "jira" | "github"; key: string } {
  const at = value.indexOf(":");
  const provider = value.slice(0, at);
  const raw = value.slice(at + 1).trim();
  if (provider === "jira" && JIRA_KEY.test(raw.toUpperCase())) return { provider, key: raw.toUpperCase() };
  if (provider === "github" && GITHUB_KEY.test(raw.toLowerCase())) return { provider, key: raw.toLowerCase() };
  throw new Error("invalid_request");
}

/** The ref of a stored issue. */
export const issueRef = (i: { provider: string; key: string }): string => `${i.provider}:${i.key}`;

/**
 * Each document's live issues as refs: its set's first, then its own, without repeats. A document with none is
 * absent from the map. Two queries however many documents. Reads links only: the caller has already decided the
 * documents are readable.
 */
export async function issueRefsOfDocuments(
  db: Pick<PrismaClient, "document" | "workIssueLink" | "stage" | "workItem">,
  documentIds: string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (documentIds.length === 0) return out;
  const docs = await db.document.findMany({ where: { id: { in: documentIds } }, select: { id: true, setId: true } });
  const setIds = [...new Set(docs.flatMap((d) => (d.setId ? [d.setId] : [])))];
  const links = await db.workIssueLink.findMany({
    where: {
      ...COUNTED_LINK,
      OR: [{ documentId: { in: documentIds } }, ...(setIds.length ? [{ setId: { in: setIds } }] : [])],
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { documentId: true, setId: true, workItem: { select: { provider: true, key: true } } },
  });
  // A project's stage is on the project's issue first (spec section 9).
  const lone = docs.filter((d) => d.setId === null).map((d) => d.id);
  const fromProject = await projectIssuesOf(db, { setIds, documentIds: lone });
  const projectItemIds = [...new Set([...fromProject.bySet.values(), ...fromProject.byDocument.values()])];
  const projectItems = projectItemIds.length
    ? await db.workItem.findMany({
        where: { id: { in: projectItemIds } },
        select: { id: true, provider: true, key: true },
      })
    : [];
  const itemById = new Map(projectItems.map((w) => [w.id, w]));
  for (const d of docs) {
    const refs: string[] = [];
    const add = (ref: string) => {
      if (!refs.includes(ref)) refs.push(ref);
    };
    const projectItem = itemById.get(
      (d.setId ? fromProject.bySet.get(d.setId) : fromProject.byDocument.get(d.id)) ?? "",
    );
    if (projectItem) add(issueRef(projectItem));
    for (const l of links) if (l.setId && l.setId === d.setId) add(issueRef(l.workItem));
    for (const l of links) if (l.documentId === d.id) add(issueRef(l.workItem));
    if (refs.length) out.set(d.id, refs);
  }
  return out;
}
