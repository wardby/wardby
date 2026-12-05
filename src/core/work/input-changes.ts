/**
 * The Input changed popover's data (#721): for a document, or for each flagged document of a set, the inputs changed
 * since it was last published, as one viewer may see them. Asked for lazily, when a person opens the popover, so no
 * list load pays for it.
 *
 * Built on visibleInputChanges: an input the viewer can read gives its title, `vN → vM`, who published vM (a person's
 * display name or the agent's name) and when; an input the viewer cannot read is only counted, with no id, title,
 * version, author or time. The document (or set) itself must be readable by the viewer, else work_not_found, as an
 * unknown id. Titles are the stored ones (redacted of secret values when written). Lookups are batched: one read for
 * the documents, one for the versions, one for the agents, one for people's names. Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess } from "../documents/access.js";
import { principalNames } from "../documents/comments.js";
import { inputChanged, visibleInputChanges } from "../documents/input-changed.js";
import type { InputChangeGroup, InputChangeLine, InputChangesView } from "./input-changes-view.js";
import { accessViewer, type WorkViewer } from "./loader.js";

export type { InputChangeGroup, InputChangeLine, InputChangesView } from "./input-changes-view.js";

export type InputChangesTarget = { documentId: string } | { setId: string };

const notFound = (): never => {
  throw new Error("work_not_found");
};

/** The inputs changed since each flagged document of `target` was last published, as `viewer` may see them. */
export async function inputChangesFor(
  db: PrismaClient,
  viewer: WorkViewer,
  target: InputChangesTarget,
): Promise<InputChangesView> {
  const access = accessViewer(viewer);
  let docIds: string[];
  if ("documentId" in target) {
    if ((await documentAccess(db, target.documentId, access)) === "none") return notFound();
    docIds = [target.documentId];
  } else {
    const members = await db.document.findMany({
      where: { setId: target.setId, reviewState: { not: "archived" } },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    docIds = [];
    for (const m of members) if ((await documentAccess(db, m.id, access)) !== "none") docIds.push(m.id);
    if (docIds.length === 0) return notFound();
  }

  const changed = await inputChanged(db, docIds);
  const flagged = docIds.filter((id) => changed.has(id));
  const visible = new Map<string, Awaited<ReturnType<typeof visibleInputChanges>>>();
  for (const id of flagged) visible.set(id, await visibleInputChanges(db, changed.get(id) ?? [], access));

  // Batched lookups: the flagged documents' and readable inputs' titles, then the readable inputs' current versions.
  const readable = [...visible.values()].flat().filter((c) => c.current !== null);
  const docs = await db.document.findMany({
    where: { id: { in: [...new Set([...flagged, ...readable.map((c) => c.inputId)])] } },
    select: { id: true, kind: true, title: true, agentId: true },
  });
  const docOf = new Map(docs.map((d) => [d.id, d]));
  const versions = readable.length
    ? await db.documentVersion.findMany({
        where: { OR: readable.map((c) => ({ documentId: c.inputId, number: c.current! })) },
        select: { documentId: true, number: true, createdAt: true, createdById: true, runId: true },
      })
    : [];
  const versionOf = new Map(versions.map((v) => [`${v.documentId}:${v.number}`, v]));
  const runIds = [...new Set(versions.flatMap((v) => (v.createdById || !v.runId ? [] : [v.runId])))];
  const runs = runIds.length
    ? await db.run.findMany({ where: { id: { in: runIds } }, select: { id: true, agentId: true } })
    : [];
  const agentOfRun = new Map(runs.map((r) => [r.id, r.agentId]));
  const agentIds = [
    ...new Set([
      ...runs.map((r) => r.agentId),
      ...versions.flatMap((v) => (v.createdById || v.runId ? [] : [docOf.get(v.documentId)?.agentId ?? null])),
    ]),
  ].filter((id): id is string => !!id);
  const agents = agentIds.length
    ? await db.agent.findMany({ where: { id: { in: agentIds } }, select: { id: true, name: true } })
    : [];
  const agentName = new Map(agents.map((a) => [a.id, a.name]));
  const people = await principalNames(
    db,
    versions.flatMap((v) => (v.createdById ? [v.createdById] : [])),
  );

  const byOf = (v: (typeof versions)[number]): string | null => {
    if (v.createdById) return people.get(v.createdById) ?? null;
    const agentId = v.runId ? agentOfRun.get(v.runId) : docOf.get(v.documentId)?.agentId;
    return agentId ? (agentName.get(agentId) ?? null) : null;
  };

  const groups: InputChangeGroup[] = [];
  for (const id of flagged) {
    const lines: InputChangeLine[] = [];
    let unreadable = 0;
    for (const c of visible.get(id) ?? []) {
      const input = docOf.get(c.inputId);
      const v = c.current !== null ? versionOf.get(`${c.inputId}:${c.current}`) : undefined;
      if (c.current === null || c.recorded === null || !input || !v) {
        unreadable++;
        continue;
      }
      lines.push({
        documentId: c.inputId,
        kind: input.kind,
        title: input.title,
        pagePath: `/d/${c.inputId}`,
        from: c.recorded,
        to: c.current,
        by: byOf(v),
        at: v.createdAt.toISOString(),
      });
    }
    const doc = docOf.get(id);
    groups.push({
      documentId: id,
      kind: doc?.kind ?? "document",
      title: doc?.title ?? "",
      pagePath: `/d/${id}`,
      lines,
      unreadable,
    });
  }
  return { groups };
}
