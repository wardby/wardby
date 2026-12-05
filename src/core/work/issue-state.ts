/**
 * The one check every run source tied to an issue makes (#721): a new run attributed to a parked or stopped issue is
 * refused with `work_parked`. dispatch.ts runs it in the run's own transaction for every new attribution (a tracker
 * issue event, trigger_agent or a webhook naming an issue, a host event or review-fix round through a linked pull
 * request), so a park that commits first wins. A routed start is left to review-routing (the router is told about the
 * park itself). Kept free of heavier imports so dispatch.ts can load it. Errors are codes; nothing here logs.
 */
import type { Prisma } from "#prisma";

type IssueDb = Pick<Prisma.TransactionClient, "workItem">;

/** The refusal's code. */
export const WORK_PARKED = "work_parked";

/** Whether `err` is a work_parked refusal. */
export const isWorkParked = (err: unknown): boolean => err instanceof Error && err.message === WORK_PARKED;

/**
 * What a person reads when a run on their issue or pull request is not started because a person parked or stopped
 * the issue's work in wardby: one wording for every surface (a check summary, a mention reply).
 */
export const ISSUE_PARKED_TEXT =
  "The work on this issue is parked or stopped in wardby, so no new run starts until a person unparks or reopens it.";

/** Refuses with work_parked (cause: the state) when the issue is parked or stopped; an unknown issue never was. */
export async function assertIssueActive(db: IssueDb, issue: { provider: string; key: string }): Promise<void> {
  const item = await db.workItem.findUnique({
    where: { provider_key: { provider: issue.provider, key: issue.key } },
    select: { workState: true },
  });
  const state = item?.workState;
  if (state === "parked" || state === "stopped") throw new Error(WORK_PARKED, { cause: state });
}
