/**
 * The viewer's own briefs on Waiting for me (#721 proposal 1): a brief is a document outside any set and plan with a
 * router to hand to (documents/brief-handoff.ts). Shared by the web page and list_work (rows.ts waitingSummary).
 *
 * - An unfinished brief the viewer owns asks them to finish it: "Your brief: <name> · Finish it to start the loop
 *   (next: <stage>)". Never someone else's draft, never a set's draft.
 * - A finished brief whose router's run started no agent asks them too: "<router> ran and started no agent", with
 *   "See what <router> did" and "Hand to <router> again".
 * - A finished brief still with its router (deciding, or an agent it started has not written a stage yet) is one of
 *   the viewer's features already: a feature keyed on the brief, with the brief as its first stage. Once the first
 *   stage's set exists, the project the Projects tab builds takes over (projects.ts names it after the brief).
 *
 * Names, ids, stage labels and times only. The next stage is the router's declared text, redacted by exact value
 * against the router's secret values (none without a cipher). No run or document text is read.
 */
import type { PrismaClient } from "#prisma";
import { briefHandoffs, isBriefShape } from "../documents/brief-handoff.js";
import { documentSecretValues } from "../documents/redact.js";
import type { Cipher } from "../documents/review.js";
import { handoffFacts } from "../documents/state-facts.js";
import { liveAgentWhere } from "../live-agent.js";
import { parseLoopStages } from "../review-routing/loop-rules.js";
import { redactExactSecretValues } from "../secret-spans.js";
import type { LoadedRow } from "./loader.js";
import { BRIEF_STAGE_LABEL, briefFeatureName, documentStateLine } from "./state.js";
import type { StripStage } from "./strip.js";
import type { MovingFeature, OwnBrief } from "./waiting-summary-text.js";

export type { OwnBrief } from "./waiting-summary-text.js";

function lenient(raw: unknown): string[] {
  try {
    return parseLoopStages(raw);
  } catch {
    return [];
  }
}

/** The stage after the brief in a router's loop: the one after "Brief" when it declares it, else its first. */
export function stageAfterBrief(stages: readonly string[]): string | null {
  const at = stages.findIndex((s) => s.toLowerCase() === BRIEF_STAGE_LABEL.toLowerCase());
  return at >= 0 ? (stages[at + 1] ?? null) : (stages[0] ?? null);
}

/** The brief's stage on a feature's strip: done, linking to the brief. */
export function briefStage(pagePath: string | null, sub: string): StripStage {
  return { label: BRIEF_STAGE_LABEL, mark: "done", sub, here: false, href: pagePath, setId: null, working: null };
}

/**
 * The viewer's briefs among the loaded rows: those that ask them something, and the finished ones still with their
 * router (as features). Newest first.
 */
export async function ownBriefs(
  db: PrismaClient,
  shown: readonly LoadedRow[],
  principalId: string,
  cipher: Cipher | undefined,
  now: Date = new Date(),
): Promise<{ asks: OwnBrief[]; moving: MovingFeature[] }> {
  const lone = shown.filter(
    (l) =>
      l.setId === null &&
      l.row.kind === "document" &&
      l.docs.length === 1 &&
      l.docs[0].ownerId === principalId &&
      !l.row.state.archived &&
      l.row.workState === null &&
      (l.docs[0].state === "draft" || l.docs[0].state === "finished"),
  );
  if (lone.length === 0) return { asks: [], moving: [] };
  const rows = await db.document.findMany({
    where: { id: { in: lone.map((l) => l.docs[0].id) } },
    select: { id: true, setId: true, planSetId: true, routerAgentId: true, statusPage: true, reviewState: true },
  });
  const briefs = rows.filter(isBriefShape);
  if (briefs.length === 0) return { asks: [], moving: [] };
  const routerIds = [...new Set(briefs.map((b) => b.routerAgentId as string))];
  const routers = new Map(
    (
      await db.agent.findMany({
        where: liveAgentWhere({ id: { in: routerIds } }),
        select: { id: true, name: true, loopStages: true },
      })
    ).map((a) => [a.id, a]),
  );
  const handoffs = await briefHandoffs(
    db,
    briefs.map((b) => ({ id: b.id, reviewState: b.reviewState, setId: b.setId, planSetId: b.planSetId })),
    now,
  );
  const secrets = new Map<string, readonly string[] | null>();
  const nextOf = async (routerId: string): Promise<string | null> => {
    const stage = stageAfterBrief(lenient(routers.get(routerId)?.loopStages));
    if (!stage || !cipher) return null;
    if (!secrets.has(routerId))
      secrets.set(routerId, await documentSecretValues(db, cipher, routerId).catch(() => null));
    const values = secrets.get(routerId);
    return values ? redactExactSecretValues(stage, [...values]) : null;
  };

  const asks: OwnBrief[] = [];
  const moving: MovingFeature[] = [];
  for (const b of briefs) {
    const l = lone.find((x) => x.docs[0].id === b.id)!;
    const router = routers.get(b.routerAgentId as string);
    if (!router) continue;
    const d = l.row.documents[0];
    const name = briefFeatureName(l.docs[0].title);
    if (b.reviewState === "draft") {
      asks.push({
        documentId: b.id,
        name,
        pagePath: d.pagePath,
        router: router.name,
        briefAsk: "finish",
        nextStageLabel: await nextOf(router.id),
        routerRunId: null,
        updatedAt: l.row.updatedAt,
      });
      continue;
    }
    const h = handoffs.get(b.id);
    if (!h) continue;
    if (h.nothing) {
      asks.push({
        documentId: b.id,
        name,
        pagePath: d.pagePath,
        router: h.router,
        briefAsk: "nothing",
        ...(h.nothingReason ? { nothingReason: h.nothingReason } : {}),
        nextStageLabel: null,
        routerRunId: h.routerRunId,
        updatedAt: l.row.updatedAt,
      });
      continue;
    }
    // A stage was started: its project carries the feature from here (projects.ts).
    if (h.started) continue;
    const line = documentStateLine({ state: "finished", handoff: handoffFacts(h), now });
    moving.push({
      id: b.id,
      name,
      setName: null,
      href: d.pagePath,
      stages: [briefStage(d.pagePath, line.label)],
      // What the hand-off did, as the brief's page and Work row say it (#721 E-3, K1: handoffDetailText).
      waitingOn: line.sentence ?? line.label,
      open: { stage: BRIEF_STAGE_LABEL, pagePath: d.pagePath },
      nextStage: null,
      // Take it back (finish.ts takeBackFinish): the owner's, until the router starts an agent.
      ...(h.agent ? {} : { canTakeBack: true }),
      updatedAt: l.row.updatedAt,
    });
  }
  const newest = <T extends { updatedAt: Date }>(a: T, b: T) => b.updatedAt.getTime() - a.updatedAt.getTime();
  return { asks: asks.sort(newest), moving: moving.sort(newest) };
}
