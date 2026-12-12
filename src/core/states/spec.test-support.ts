/**
 * The agreed states as data, for the scenario test: the words every surface shows and the three facts every surface
 * must agree on (done, who has it, is someone working). This is the target the clean state model is built to; on
 * `main` most rows fail, and the scenario test lists those as known gaps (known-gaps.test-support.ts).
 *
 * The words are templates: names come from the scenario world, so a row reads "feature-writer-ab12 is writing v1".
 */

export type StateCode =
  | "not_run"
  | "being_written"
  | "in_review"
  | "changes_asked"
  | "being_revised"
  | "choosing"
  | "approved"
  | "moved_on"
  | "last_stage_done"
  | "ended"
  | "not_chosen"
  | "archived";

/** The three facts. `holder` is the name (or names, joined) of whoever has the work; null for nobody. */
export interface Facts {
  done: boolean;
  holder: string | null;
  working: boolean;
}

/** What a step knows about the stage it describes. */
export interface StageContext {
  stage: string;
  writer: string;
  router: string;
  version: number;
  /** Reviewers who still owe a verdict, in the order they were asked. */
  waitingFor: string[];
  approved: number;
  total: number;
  /** The next stage's label, once the router has started it. */
  next?: string;
  /** Who asked for changes. */
  askedBy?: string;
}

export interface Expected {
  code: StateCode;
  facts: Facts;
  page: { headline: string; line: string | null };
  work: string;
  projects: string;
}

/** "Lee", "Lee and Priya", "Dana, Lee and Priya". */
export function namesList(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The expected words and facts for a stage in this state. */
export function expected(code: StateCode, c: StageContext): Expected {
  switch (code) {
    case "being_written":
      return {
        code,
        facts: { done: false, holder: c.writer, working: true },
        page: { headline: "Being written", line: `${c.writer} is writing v${c.version}` },
        work: `${c.stage} · being written · ${c.writer}`,
        projects: `${c.stage} · writing`,
      };
    case "in_review":
      return {
        code,
        facts: { done: false, holder: namesList(c.waitingFor), working: false },
        page: {
          headline: `In review · ${c.approved} of ${c.total} approved`,
          line: `Waiting for ${namesList(c.waitingFor)}`,
        },
        work: `${c.stage} · in review · waiting for ${c.waitingFor.join(", ")}`,
        projects: `${c.stage} · in review`,
      };
    case "changes_asked": {
      if (!c.askedBy) throw new Error("changes_asked needs who asked");
      const waiting = c.waitingFor.length > 0;
      const once = waiting ? ` once ${namesList(c.waitingFor)} ${c.waitingFor.length > 1 ? "answer" : "answers"}` : "";
      return {
        code,
        facts: { done: false, holder: waiting ? namesList(c.waitingFor) : c.router, working: false },
        page: {
          headline: "Changes asked",
          line: `${c.askedBy} asked for changes. Goes back for v${c.version + 1}${once}.`,
        },
        work: waiting
          ? `${c.stage} · changes asked · waiting for ${c.waitingFor.join(", ")}`
          : `${c.stage} · changes asked · going back for v${c.version + 1}`,
        projects: `${c.stage} · changes`,
      };
    }
    case "approved":
      return {
        code,
        facts: { done: false, holder: c.router, working: true },
        page: { headline: "Approved · picking next step", line: `${c.router} is choosing what comes next` },
        work: `${c.stage} · approved · ${c.router} choosing`,
        projects: `${c.stage} ✓ · next…`,
      };
    case "moved_on":
      if (!c.next) throw new Error("moved_on needs the next stage");
      return {
        code,
        facts: { done: true, holder: null, working: false },
        page: { headline: `Approved · moved on to ${c.next} →`, line: null },
        work: `Done: ${c.stage} · moved on to ${c.next}`,
        projects: `${c.stage} ✓ → ${c.next}`,
      };
    default:
      throw new Error(`state ${code} is not in the scenario test yet`);
  }
}
