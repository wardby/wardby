/**
 * What a router's earlier runs on one piece of work already started (#721): read when a router run starts
 * (start.ts startRouterRun), not when its action was queued, so a run queued behind another sees what that one
 * started meanwhile. The piece of work is the queue key: review jobs of the same router on the same set, or the same
 * document when there is no set. Listed are the runs those router runs started (their children), newest first.
 *
 * Secrets: only the child's agent name, start time and status, and the job's document title and version number are
 * read. A run's task, final text, error and steps are never read. A plan document's title is redacted against the
 * document agent's and the planner's secret values (as the router hook redacts plan labels); without a cipher it is
 * left out.
 */
import type { PrismaClient } from "#prisma";
import { documentSecretValues } from "../documents/redact.js";
import { redactExactSecretValues } from "../secret-spans.js";
import { earlierStartsLine, MAX_EARLIER_STARTS, type EarlierStart } from "./task.js";

type Cipher = Parameters<typeof documentSecretValues>[1];

export async function earlierStartsFor(
  db: PrismaClient,
  input: { jobId: string; routerAgentId: string; cipher?: Cipher; now?: Date },
): Promise<string | null> {
  const job = await db.reviewJob.findUnique({
    where: { id: input.jobId },
    select: { setId: true, documentId: true },
  });
  // request_work and a job gone: no piece of work to look back on.
  if (!job || (job.setId === null && job.documentId === null)) return null;
  const jobs = await db.reviewJob.findMany({
    where: {
      routerAgentId: input.routerAgentId,
      ...(job.setId !== null ? { setId: job.setId } : { documentId: job.documentId }),
      routerRunId: { not: null },
    },
    select: { id: true, routerRunId: true, reviewEventId: true, createdAt: true },
  });
  const routerRunIds = [...new Set(jobs.map((j) => j.routerRunId as string))];
  if (routerRunIds.length === 0) return null;
  const where = { parentRunId: { in: routerRunIds } };
  const [children, total] = await Promise.all([
    db.run.findMany({
      where,
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      take: MAX_EARLIER_STARTS,
      select: { parentRunId: true, startedAt: true, status: true, agent: { select: { name: true } } },
    }),
    db.run.count({ where }),
  ]);
  if (children.length === 0) return null;

  // Each router run's newest job (a combined run took several), and that job's event's document and version.
  const combined = await db.reviewJob.findMany({
    where: { combinedIntoId: { in: jobs.map((j) => j.id) } },
    select: { combinedIntoId: true, reviewEventId: true, createdAt: true },
  });
  const leadRun = new Map(jobs.map((j) => [j.id, j.routerRunId as string]));
  const newest = new Map<string, { reviewEventId: string; createdAt: Date }>();
  for (const j of [
    ...jobs.map((x) => ({ run: x.routerRunId as string, reviewEventId: x.reviewEventId, createdAt: x.createdAt })),
    ...combined.map((x) => ({
      run: leadRun.get(x.combinedIntoId as string) as string,
      reviewEventId: x.reviewEventId,
      createdAt: x.createdAt,
    })),
  ]) {
    const held = newest.get(j.run);
    if (!held || j.createdAt > held.createdAt) newest.set(j.run, j);
  }
  const eventIds = [...new Set(children.map((c) => newest.get(c.parentRunId as string)?.reviewEventId))].filter(
    (x): x is string => !!x,
  );
  const events = await db.documentReviewEvent.findMany({
    where: { id: { in: eventIds } },
    select: {
      id: true,
      versionNumber: true,
      document: { select: { title: true, agentId: true, planSet: { select: { agentId: true } } } },
    },
  });
  const titles = new Map<string, string | null>();
  for (const e of events) {
    const plan = e.document.planSet;
    if (!plan) titles.set(e.id, e.document.title);
    else if (!input.cipher) titles.set(e.id, null);
    else {
      const values = [
        ...(await documentSecretValues(db, input.cipher, e.document.agentId)),
        ...(await documentSecretValues(db, input.cipher, plan.agentId)),
      ];
      titles.set(e.id, redactExactSecretValues(e.document.title, values));
    }
  }
  const eventById = new Map(events.map((e) => [e.id, e]));
  const now = input.now ?? new Date();
  const starts: EarlierStart[] = children.map((c) => {
    const eventId = newest.get(c.parentRunId as string)?.reviewEventId;
    const event = eventId ? eventById.get(eventId) : undefined;
    return {
      agentName: c.agent.name,
      minutesAgo: Math.max(0, Math.floor((now.getTime() - c.startedAt.getTime()) / 60_000)),
      status: c.status,
      from: event ? { title: titles.get(event.id) ?? null, versionNumber: event.versionNumber } : null,
    };
  });
  return earlierStartsLine(starts, total);
}
