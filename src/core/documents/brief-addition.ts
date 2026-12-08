/**
 * Adding to a finished brief once Take it back is too late (#721 R6-8): the facts behind the words in
 * brief-addition-words.ts, read for the review view (review.ts getReviewView) and so for the page and MCP alike.
 *
 * - addToBrief: a finished brief whose newest hand-off started an agent, to the person who owns it.
 * - handAgainAfterEdit: a brief back in draft after such a hand-off (its owner's edit, "reworked"), to that person:
 *   finishing it hands it to the router again.
 *
 * Both name the router, the first agent its run started and the version that hand-off was for. Agent names and version
 * numbers only: no run or task text is read. Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { briefHandoffs, type BriefHandoff } from "./brief-handoff.js";
import {
  addToBriefText,
  briefEditHoldText,
  briefHeldDraftText,
  briefRebuildingText,
  handAgainAfterEditText,
} from "./brief-addition-words.js";
import { briefLiveProject, briefStages } from "./next-stage.js";

export interface BriefAddition {
  addToBrief: string | null;
  handAgainAfterEdit: string | null;
}

const NONE: BriefAddition = { addToBrief: null, handAgainAfterEdit: null };

export async function briefAdditionOf(
  db: PrismaClient,
  input: {
    documentId: string;
    state: string;
    /** The viewer is a person who owns the document. */
    owner: boolean;
    /** A brief's shape: outside any set and plan, with a router (brief-handoff.ts isBriefShape). */
    brief: boolean;
    /** The finished brief's hand-off, as the view already read it. */
    handoff: BriefHandoff | null;
  },
): Promise<BriefAddition> {
  if (!input.owner || !input.brief) return NONE;
  if (input.state === "finished") {
    const h = input.handoff;
    if (!h?.firstAgent) return NONE;
    const stage = await liveStage(db, input.documentId, h);
    if (stage) {
      // "An earlier version" only when one exists (#721 R15 2.4).
      const current =
        stage.from === null
          ? (
              await db.document.findUnique({
                where: { id: input.documentId },
                select: { currentVersion: { select: { number: true } } },
              })
            )?.currentVersion?.number
          : undefined;
      return {
        addToBrief: stage.rebuilding
          ? briefRebuildingText(stage.label)
          : briefEditHoldText(stage.label, stage.from, current),
        handAgainAfterEdit: null,
      };
    }
    const version = await finishVersion(db, h.finishedEventId);
    return version === null
      ? NONE
      : { addToBrief: addToBriefText({ router: h.router, agent: h.firstAgent, version }), handAgainAfterEdit: null };
  }
  if (input.state !== "draft") return NONE;
  // A draft brief: the hand-off of its newest finish, read as if it were still finished.
  const h = (
    await briefHandoffs(db, [{ id: input.documentId, reviewState: "finished", setId: null, planSetId: null }])
  ).get(input.documentId);
  if (!h?.firstAgent) return NONE;
  const stage = await liveStage(db, input.documentId, h);
  if (stage) {
    const current = await db.document.findUnique({
      where: { id: input.documentId },
      select: { currentVersion: { select: { number: true } } },
    });
    const n = current?.currentVersion?.number;
    if (n !== undefined)
      return { addToBrief: null, handAgainAfterEdit: briefHeldDraftText(stage.label, n, stage.from) };
  }
  const version = await finishVersion(db, h.finishedEventId);
  return version === null
    ? NONE
    : {
        addToBrief: null,
        handAgainAfterEdit: handAgainAfterEditText({ router: h.router, agent: h.firstAgent, version }),
      };
}

async function finishVersion(db: PrismaClient, eventId: string): Promise<number | null> {
  const e = await db.documentReviewEvent.findUnique({ where: { id: eventId }, select: { versionNumber: true } });
  return e?.versionNumber ?? null;
}

/**
 * The label of the project the brief started that still runs (#721 critic check G4, next-stage.ts briefLiveProject):
 * the stage running now. Finishing an edit asks its owner to start over or keep it. Null once that project ended: the
 * finish then routes as before, and the earlier words hold. The hand-off is unused (the rule reads the routing facts
 * itself); kept for the signature.
 */
async function liveStage(
  db: PrismaClient,
  briefId: string,
  _h: BriefHandoff,
): Promise<{ label: string; rebuilding: boolean; from: number | null } | null> {
  const live = await briefLiveProject(db, briefId);
  if (!live) return null;
  // The brief version the stage running now was written from, as the finish step says it (critic round 13).
  const stages = await briefStages(db, briefId);
  const from = stages[stages.length - 1]?.briefVersion ?? null;
  return { label: live.label, rebuilding: live.rebuilding, from };
}
