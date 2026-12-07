/**
 * A set's inputs: the Wardby documents its documents link to by page path (/d/<id>, LINK_NOTE), worked out from
 * their current versions each time they are asked for, so they are never a stored relationship and never stale.
 * Markdown links outside code, and a design's board hrefs, both count; a full address of a Wardby page counts by its
 * path. Inputs are never documents of the set, open or out of it (rejected): they count toward no approval. Who may see one is the caller's check
 * (documentAccess for a viewer, the set owner's reach for the router), never this file's.
 */
import type { PrismaClient } from "#prisma";
import { loadContent } from "./files.js";
import { startedFromOfSets } from "./started-from.js";
import { outsideCode } from "./link-check.js";
import type { VersionContent } from "./content.js";

/** At most this many inputs per set, in first-linked order. */
export const SET_INPUTS_MAX = 20;

/** A /d/<cuid> page path at a link boundary: after `(`, a quote, `=`, white space, or a full address's host. */
const PAGE_LINK = /(?:^|[("'=\s]|https?:\/\/[^\s/"'()<>]+)\/d\/(c[a-z0-9]{20,30})(?=[/)"'\s?#>]|$)/g;

/** The document ids a version links to, in first-linked order, without repeats. */
export function linkedDocumentIds(content: VersionContent): string[] {
  const texts =
    content.format === "markdown"
      ? [outsideCode(content.markdown)]
      : Object.entries(content.files)
          .filter(([path]) => path.endsWith(".html"))
          .map(([, html]) => html);
  const ids: string[] = [];
  for (const text of texts) {
    for (const m of text.matchAll(PAGE_LINK)) if (!ids.includes(m[1])) ids.push(m[1]);
  }
  return ids;
}

/**
 * The documents `memberIds` link to from their current versions: existing documents that are not members, in
 * first-linked order (members in the order given), at most SET_INPUTS_MAX.
 */
export async function setInputIds(
  db: Pick<PrismaClient, "document" | "documentFile" | "documentSet" | "reviewJob" | "run">,
  memberIds: readonly string[],
): Promise<string[]> {
  const members = await db.document.findMany({
    where: { id: { in: [...memberIds] } },
    select: {
      id: true,
      setId: true,
      planSetId: true,
      currentVersion: { select: { id: true, format: true, markdown: true } },
    },
  });
  const byId = new Map(members.map((m) => [m.id, m]));
  // What the set was started from comes first (started-from.ts): an input whether or not the text links it.
  const linked: string[] = [];
  const started = await startedFromOfSets(
    db,
    members.flatMap((m) => (m.setId ? [m.setId] : [])),
  );
  for (const m of members)
    for (const id of (m.setId ? started.get(m.setId) : undefined) ?? [])
      if (!memberIds.includes(id) && !linked.includes(id)) linked.push(id);
  for (const id of memberIds) {
    const version = byId.get(id)?.currentVersion;
    if (!version) continue;
    const content = await loadContent(db, version).catch(() => null);
    if (!content) continue;
    for (const target of linkedDocumentIds(content)) {
      if (!memberIds.includes(target) && !linked.includes(target)) linked.push(target);
    }
  }
  if (linked.length === 0) return [];
  // A document of the same set is never its input, even one out of it now (a rejected alternative): the rail lists
  // it under Out of the set.
  const setIds = new Set(members.flatMap((m) => [m.setId, m.planSetId]).filter((s): s is string => s !== null));
  const existing = new Set(
    (
      await db.document.findMany({
        where: { id: { in: linked } },
        select: { id: true, setId: true, planSetId: true },
      })
    )
      .filter((d) => !(d.setId && setIds.has(d.setId)) && !(d.planSetId && setIds.has(d.planSetId)))
      .map((d) => d.id),
  );
  return linked.filter((id) => existing.has(id)).slice(0, SET_INPUTS_MAX);
}
