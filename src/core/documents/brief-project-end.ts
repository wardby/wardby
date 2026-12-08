/**
 * A finished brief's project end (#721 R15 1.3, 1.8, 2.3): once the project it started has ended, its hand-off says
 * so in the project page's own words, on the brief's page and on the Inputs chip of every stage alike. For a member
 * only: a share-link visitor reads no project.
 */
import type { PrismaClient } from "#prisma";
import { stripEndText } from "../work/strip.js";
import { stoppedByText } from "../work/state.js";
import type { Viewer } from "./access.js";
import { REDO_REASON } from "./brief-addition-words.js";
import type { BriefHandoff } from "./brief-handoff.js";
import type { Cipher } from "./review.js";

/** Marks `handoff` done, with the project's end and its newest stop, when the project it started has ended. */
export async function withProjectEnd(
  db: PrismaClient,
  handoff: BriefHandoff,
  viewer: Viewer,
  cipher?: Cipher,
): Promise<BriefHandoff> {
  if (!handoff.started || viewer.kind !== "principal" || viewer.shareLinkId !== undefined) return handoff;
  // Loaded here, not at the top: projects.ts reaches this module's readers through the work loader.
  const { getProject, projectOpen } = await import("../work/projects.js");
  const project = await getProject(db, viewer.principalId, { work: handoff.started.setId }, cipher);
  if (!project || projectOpen(project)) return handoff;
  handoff.projectDone = true;
  // The project page's own end words, so the brief says the same end (#721 R15 1.3).
  const end = stripEndText(project.strip.stages);
  handoff.projectEnd = end.text;
  handoff.projectEndKind = end.kind;
  // Who stopped it and why, as under the project page's strip (#721 R15 1.8): its newest stop. The reason was
  // redacted on read (park-reason.ts); without a cipher it is left out.
  const stop = project.sets
    .filter((r) => r.kind === "set" && r.workState === "stopped" && r.workStateReason !== REDO_REASON)
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
  const said = stop ? stoppedByText(stop.workStateBy, stop.workStateReason) : null;
  if (said) handoff.projectStop = said;
  return handoff;
}
