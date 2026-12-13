import { optionFamily, optionGroup } from "./option-family.js";

/**
 * The kind of set the page's bar shows (PlanSetPayload.kind): a plan, or a native writer's option set, where
 * every open member is an alternative and nothing is built.
 */
export type SetKind = "plan" | "options";

/** What chooseCandidates reads of a document. */
export interface ChooseInput {
  id: string;
  title: string;
  path: string;
  reviewState: string;
  /** Its state words from the server (states/words.ts), when the caller has them. */
  stateWords?: string;
  removed: boolean;
  current: boolean;
  option?: string;
}

/** One document the "Choose this option" checklist offers. */
export interface ChooseCandidate {
  id: string;
  title: string;
  path: string;
  reviewState: string;
  /** Its state words from the server (states/words.ts), when the caller has them. */
  stateWords?: string;
  /** Ticked at first: named like the chosen one (option-b/ beside option-a/); every other option of an option set. */
  ticked: boolean;
}

export const OPEN_FOR_CHOICE: ReadonlySet<string> = new Set(["in_review", "changes_requested", "approved"]);

/**
 * The other documents of the plan a choice can reject: still in the plan, not plan.md, not the chosen one,
 * and in a state Reject takes. Those in the chosen one's option family (optionFamily: option-b-cards/ beside
 * option-a-tree/) start ticked; the rest (shared screens, other parts) start unticked. In an option set every
 * other open member is an alternative, so all start ticked (and no member is a plan.md).
 */
export function chooseCandidates(documents: ChooseInput[], kind: SetKind = "plan"): ChooseCandidate[] {
  const chosen = documents.find((d) => d.current);
  if (!chosen) return [];
  if (kind === "options") {
    // A native set: only the chosen document's own group of alternatives, every one ticked; nothing else in the set
    // (an epic beside the options) can be rejected by a choice.
    if (chosen.option === undefined) return [];
    const group = optionGroup(chosen.option);
    return documents
      .filter(
        (d) =>
          !d.current &&
          !d.removed &&
          d.option !== undefined &&
          optionGroup(d.option) === group &&
          OPEN_FOR_CHOICE.has(d.reviewState),
      )
      .map((d) => ({
        id: d.id,
        title: d.title,
        path: d.path,
        reviewState: d.reviewState,
        stateWords: d.stateWords,
        ticked: true,
      }));
  }
  const family = optionFamily(chosen.path);
  return documents
    .filter((d) => !d.current && !d.removed && d.path !== "plan.md" && OPEN_FOR_CHOICE.has(d.reviewState))
    .map((d) => ({
      id: d.id,
      title: d.title,
      path: d.path,
      reviewState: d.reviewState,
      stateWords: d.stateWords,
      ticked: family !== null && optionFamily(d.path) === family,
    }));
}
