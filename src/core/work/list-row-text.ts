/**
 * One sentence per list_work row (#721 R16 3.4): the row's title, the feature it is part of, and why it is on the
 * caller's list, so an assistant can say it to a person without a second call. Names and titles only (the caller lifts
 * the sentence into titlesText as text). No database access, nothing logged.
 */
import { docLinkText } from "./stage-title.js";

/** Why a row that asks the viewer is theirs, in the words the Waiting for me tab uses (YOUR_TASK_LABELS). */
export const WHY_YOURS_TEXT: Record<"review" | "choose" | "spot_check", string> = {
  review: "your review is asked",
  choose: "your choice between its options is asked",
  spot_check: "your spot check is asked",
};

/**
 * "gift cards · Directions overview: your review is asked." A row that asks nothing says where it is instead: its
 * "waiting on" line ("With Dana Owner"), else its state words.
 */
export function listRowText(r: {
  title: string;
  feature: string | null;
  ask: "review" | "choose" | "spot_check" | null;
  waitingOn: string;
  summary: string;
}): string {
  const name = docLinkText(r.feature, r.title);
  const why = r.ask ? WHY_YOURS_TEXT[r.ask] : r.waitingOn.trim() || r.summary.trim();
  if (!why) return `${name}.`;
  const tail = /[.!?]$/u.test(why) ? why : `${why}.`;
  return `${name}: ${r.ask ? tail : tail.charAt(0).toLowerCase() + tail.slice(1)}`;
}

/**
 * When a search lists nothing on the tab asked for but matches rows on others (#721 R16 3.4: a feature's rows were on
 * Active while the call listed Waiting for me): where they are. Null when nothing matches elsewhere.
 */
export function matchesElsewhereText(
  q: string,
  tab: "waiting" | "active" | "approved",
  counts: { waiting: number; active: number; approved: number },
): string | null {
  const names = { waiting: "waiting", active: "active", approved: "approved" } as const;
  const other = (["waiting", "active", "approved"] as const).filter((t) => t !== tab && counts[t] > 0);
  if (other.length === 0) return null;
  const where = other.map((t) => `${counts[t]} on tab: ${names[t]}`).join(", ");
  return `Nothing on this tab matches "${q}"; ${where}. Call again with that tab.`;
}
