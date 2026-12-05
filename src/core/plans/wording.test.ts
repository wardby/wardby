import { describe, expect, it } from "vitest";
import { composeCodingTask, MAX_CODING_TASK_BYTES, PLAN_FOLDER_PATH } from "../../coding/protocol.js";
import {
  buildPlanHeader,
  PLAN_LAYOUT_RULES,
  planReplyLines,
  planRevisionNote,
  plannerTaskNote,
  planSummaryLines,
  withPlanSections,
  withoutPlanSections,
} from "./wording.js";

describe("plannerTaskNote", () => {
  it("store wardby: writes under the plan folder, never the repository", () => {
    const note = plannerTaskNote({ store: "wardby", folder: PLAN_FOLDER_PATH, number: 12 });
    expect(note).toContain(`${PLAN_FOLDER_PATH}/`);
    expect(note).toContain("plan.md");
    expect(note).toContain("manifest.json");
    expect(note).toContain("## Tickets");
    expect(note).toMatch(/Change nothing in the repository/);
  });
  it("store repository: writes the folder and changes nothing else", () => {
    const note = plannerTaskNote({ store: "repository", folder: "docs/plans/issue-12/", number: 12 });
    expect(note).toContain("docs/plans/issue-12/");
    expect(note).toMatch(/Change nothing else/);
  });
  it("a revision edits the placed files, with the same layout rules", () => {
    const note = planRevisionNote();
    expect(note).toContain(`${PLAN_FOLDER_PATH}/`);
    expect(note).toMatch(/answer the threads/);
    expect(note).toContain(PLAN_LAYOUT_RULES);
  });
  it("withPlanSections appends after the request", () => {
    expect(withPlanSections("Do it.", ["A", "B"])).toBe("Do it.\n\nA\n\nB");
    expect(withPlanSections("Do it.", [])).toBe("Do it.");
  });

  it("a large knowledge index never costs the planner note: the note stays whole, the index is fitted or dropped", () => {
    const note = plannerTaskNote({ store: "wardby", folder: PLAN_FOLDER_PATH, number: 4 });
    const request = withPlanSections("Plan the feature.", [note]);
    const big = "k".repeat(MAX_CODING_TASK_BYTES);
    const composed = composeCodingTask("Be careful.", request, undefined, {
      render: (max) => big.slice(0, max),
    });
    expect(composed).toContain(note);
    expect(Buffer.byteLength(composed)).toBeLessThanOrEqual(MAX_CODING_TASK_BYTES);
    const dropped = composeCodingTask("Be careful.", request, undefined, { render: () => undefined });
    expect(dropped).toContain(note);
  });
});

describe("plan reply lines", () => {
  it("carry names, states and links, never text", () => {
    const lines = planReplyLines({
      number: 12,
      planSetId: "ps1",
      documents: [
        {
          id: "d1",
          pagePath: "/d/d1",
          url: "https://x/d/d1",
          kind: "document",
          path: "plan.md",
          reviewState: "in_review",
          versionNumber: 1,
          change: "created",
        },
        {
          id: "d2",
          pagePath: "/d/d2",
          url: "https://x/d/d2",
          kind: "design",
          path: "screens/",
          reviewState: "approved",
          versionNumber: 2,
          change: "approved_unchanged",
        },
      ],
      ignored: ["notes.txt"],
      withheld: ["leak.md"],
      skippedReviewers: ["p9", "p10"],
    });
    expect(lines).toEqual([
      "Plan 12:",
      "- plan.md (in review): https://x/d/d1",
      "- screens/ (approved; not changed, reopen it first): https://x/d/d2",
      "Not published, because it held a token-shaped value: leak.md",
      "Ignored: notes.txt",
      "Not asked to review (no longer has access to the agent): 2 people",
    ]);
    expect(lines.join("\n")).not.toContain("p9");
  });

  it("says a rejected document is out of the plan and how to bring it back", () => {
    const lines = planReplyLines({
      number: 7,
      planSetId: "ps1",
      documents: [
        {
          id: "d3",
          pagePath: "/d/d3",
          url: "https://x/d/d3",
          kind: "design",
          path: "option-a/",
          reviewState: "rejected",
          versionNumber: 1,
          change: "rejected_unchanged",
        },
      ],
      ignored: [],
      withheld: [],
      skippedReviewers: [],
    });
    expect(lines).toEqual([
      "Plan 7:",
      "- option-a/ (rejected; not in the plan, reopen it to bring it back): https://x/d/d3",
    ]);
  });

  it("the skipped-reviewers line is singular for one person", () => {
    const base = { number: 12, planSetId: "ps1", documents: [], ignored: [], withheld: [] };
    expect(planReplyLines({ ...base, skippedReviewers: ["p9"] }).at(-1)).toBe(
      "Not asked to review (no longer has access to the agent): 1 person",
    );
    expect(planReplyLines({ ...base, skippedReviewers: ["p9", "p10"] }).at(-1)).toBe(
      "Not asked to review (no longer has access to the agent): 2 people",
    );
  });

  it("a document without a url shows its page path; failures and pending have one line", () => {
    const base = { number: 12, planSetId: "ps1", ignored: [], withheld: [], skippedReviewers: [] };
    const doc = {
      id: "d1",
      pagePath: "/d/d1",
      kind: "document" as const,
      path: "plan.md",
      reviewState: "in_review",
      versionNumber: 1,
      change: "created" as const,
    };
    expect(planReplyLines({ ...base, documents: [doc] })).toEqual(["Plan 12:", "- plan.md (in review): /d/d1"]);
    expect(planSummaryLines({ number: 12, error: "plan_too_large" })).toEqual([
      "Plan 12: not published (plan_too_large).",
    ]);
    expect(planSummaryLines({ number: 12, documents: [], pending: true })).toEqual(["Plan 12: being published."]);
    expect(planSummaryLines({ ...base, documents: [doc] })).toEqual(planReplyLines({ ...base, documents: [doc] }));
  });
});

describe("withoutPlanSections", () => {
  const build = (number: number, ticket?: number) =>
    `${buildPlanHeader(number, ticket)}\nEvery approved document is also a file.\n<plan>\n# Plan\n</plan>`;

  it("gives back the request a planner's stored request was built from", () => {
    const wardby = plannerTaskNote({ store: "wardby", folder: PLAN_FOLDER_PATH, number: 7 });
    expect(
      withoutPlanSections(withPlanSections("Plan it.\n\nWith care.", [wardby]), {
        number: 7,
        ticket: null,
        repositoryPath: null,
      }),
    ).toBe("Plan it.\n\nWith care.");
    const repo = plannerTaskNote({ store: "repository", folder: "docs/plans/7/", number: 7 });
    expect(
      withoutPlanSections(withPlanSections("Plan it.", [repo]), {
        number: 7,
        ticket: 2,
        repositoryPath: "docs/plans/7/",
      }),
    ).toBe("Plan it.");
  });

  it("cuts a builder's section, with or without a ticket, and a planner note before it", () => {
    expect(
      withoutPlanSections(withPlanSections("Build.", [build(12, 2)]), { number: 12, ticket: 2, repositoryPath: null }),
    ).toBe("Build.");
    expect(
      withoutPlanSections(withPlanSections("Build.", [build(12)]), { number: 12, ticket: null, repositoryPath: null }),
    ).toBe("Build.");
    const note = plannerTaskNote({ store: "wardby", folder: PLAN_FOLDER_PATH, number: 12 });
    expect(
      withoutPlanSections(withPlanSections("Both.", [note, build(12)]), {
        number: 12,
        ticket: null,
        repositoryPath: null,
      }),
    ).toBe("Both.");
  });

  it("cuts at the first section, so a section quoting another section's line is never kept", () => {
    const quoting = `${buildPlanHeader(12, undefined)}\n<plan>\n\n${buildPlanHeader(12, undefined)}\nagain\n</plan>`;
    expect(
      withoutPlanSections(withPlanSections("Build.", [quoting]), { number: 12, ticket: null, repositoryPath: null }),
    ).toBe("Build.");
  });

  it("leaves a request with no section, another number's section, or no plan number as it is", () => {
    expect(withoutPlanSections("Just do it.", { number: 7, ticket: null, repositoryPath: null })).toBe("Just do it.");
    const other = withPlanSections("Build.", [build(13)]);
    expect(withoutPlanSections(other, { number: 12, ticket: null, repositoryPath: null })).toBe(other);
    expect(withoutPlanSections(other, { number: null, ticket: null, repositoryPath: null })).toBe(other);
    // A first line inside the request's own text, not at a section boundary, is not a section.
    const inline = `Mention ${buildPlanHeader(12, undefined)} inline.`;
    expect(withoutPlanSections(inline, { number: 12, ticket: null, repositoryPath: null })).toBe(inline);
  });
});

describe("report mode wording (review none)", () => {
  const doc = (path: string, change: "created" | "updated" | "removed", reviewState = "finished") => ({
    id: `id-${path}`,
    pagePath: `/d/id-${path}`,
    kind: "document" as const,
    path,
    reviewState,
    versionNumber: 1,
    change,
  });
  const base = { number: 9, planSetId: "s", ignored: [], withheld: [], skippedReviewers: [] };

  it("says Report, finished and removed from the report; a plan still says Plan", () => {
    const lines = planReplyLines({
      ...base,
      report: true,
      documents: [doc("plan.md", "created"), doc("old.md", "removed")],
    });
    expect(lines).toEqual([
      "Report 9:",
      "- plan.md (finished): /d/id-plan.md",
      "- old.md (removed from the report): /d/id-old.md",
    ]);
    expect(planReplyLines({ ...base, documents: [doc("plan.md", "created", "in_review")] })[0]).toBe("Plan 9:");
  });

  it("names the pin: pinned, or the code it was not pinned for", () => {
    expect(planReplyLines({ ...base, report: true, documents: [], pin: { pinned: true } })).toContain(
      "Pinned to the issue's project page.",
    );
    expect(
      planReplyLines({ ...base, report: true, documents: [], pin: { pinned: false, error: "pin_limit" } }).at(-1),
    ).toBe("Not pinned to the issue's project page (pin_limit); the report is published.");
  });

  it("a pending or failed report says Report too", () => {
    expect(planSummaryLines({ number: 9, documents: [], pending: true, report: true })).toEqual([
      "Report 9: being published.",
    ]);
    expect(planSummaryLines({ number: 9, error: "plan_too_large", report: true })).toEqual([
      "Report 9: not published (plan_too_large).",
    ]);
  });
});
