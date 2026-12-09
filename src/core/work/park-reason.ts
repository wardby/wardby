/**
 * Park and stop reasons on read (#721). A reason is text a person wrote, stored redacted against the agents the work
 * had when it was written; work can gain agents later (a document from another agent joins a set, a set or document
 * links to the issue), so every read redacts it again against the agents the work has now. One path for the set rows
 * (loader.ts) and the issue header (projects.ts). No cipher, no reason.
 */
import type { PrismaClient } from "#prisma";
import { documentSecretValues } from "../documents/redact.js";
import type { Cipher } from "../documents/review.js";
import { redactExactSecretValues } from "../secret-spans.js";

type AgentsDb = Pick<PrismaClient, "documentSet" | "document">;

/** Each set's current agents: the set's own, its documents' and its plan documents'. Two queries for any number. */
export async function agentsOfSets(db: AgentsDb, setIds: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, Set<string>>();
  if (setIds.length === 0) return new Map();
  const ids = [...new Set(setIds)];
  const [sets, docs] = await Promise.all([
    db.documentSet.findMany({ where: { id: { in: ids } }, select: { id: true, agentId: true } }),
    db.document.findMany({
      where: { OR: [{ setId: { in: ids } }, { planSet: { is: { setId: { in: ids } } } }], agentId: { not: null } },
      select: { agentId: true, setId: true, planSet: { select: { setId: true } } },
    }),
  ]);
  const add = (setId: string | null | undefined, agentId: string | null) => {
    if (!setId || !agentId) return;
    if (!out.has(setId)) out.set(setId, new Set());
    out.get(setId)!.add(agentId);
  };
  for (const s of sets) add(s.id, s.agentId);
  for (const d of docs) {
    add(d.setId, d.agentId);
    add(d.planSet?.setId, d.agentId);
  }
  return new Map([...out].map(([k, v]) => [k, [...v]]));
}

/**
 * Every agent an issue's park reason is redacted against: the agents of the sets live-linked to the issue (as
 * agentsOfSets) and of the documents linked to it on their own.
 */
export async function issueAgentIds(
  db: Pick<PrismaClient, "workIssueLink" | "documentSet" | "document">,
  issueId: string,
): Promise<string[]> {
  const links = await db.workIssueLink.findMany({
    where: { workItemId: issueId, detachedAt: null },
    select: { setId: true, documentId: true },
  });
  const setIds = links.flatMap((l) => (l.setId ? [l.setId] : []));
  const documentIds = links.flatMap((l) => (l.documentId ? [l.documentId] : []));
  const [bySet, lone] = await Promise.all([
    agentsOfSets(db, setIds),
    documentIds.length
      ? db.document.findMany({
          where: { id: { in: documentIds }, agentId: { not: null } },
          select: { agentId: true },
        })
      : [],
  ]);
  return [...new Set([...[...bySet.values()].flat(), ...lone.map((d) => d.agentId as string)])];
}

/**
 * Redacts each reason against its agents' secret values, each distinct agent's values loaded once for the whole
 * batch. Without a cipher every reason is null: a reason is never shown unredacted.
 */
export async function redactReasons(
  db: Parameters<typeof documentSecretValues>[0],
  cipher: Cipher | undefined,
  items: readonly { text: string | null; agentIds: readonly string[] }[],
): Promise<(string | null)[]> {
  if (!cipher) return items.map(() => null);
  const agents = [...new Set(items.filter((i) => i.text !== null).flatMap((i) => i.agentIds))];
  const values = new Map(
    await Promise.all(agents.map(async (a) => [a, await documentSecretValues(db, cipher, a)] as const)),
  );
  return items.map((i) =>
    i.text === null
      ? null
      : redactExactSecretValues(
          i.text,
          i.agentIds.flatMap((a) => values.get(a) ?? []),
        ),
  );
}
