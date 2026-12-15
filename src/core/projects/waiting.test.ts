/**
 * Who a stage waits on and what each is told (docs/states.md "Telling who has it"), from plain stage facts. The
 * message rows are read from docs/states.md's "What the message shows, by state" table.
 */
import { describe, expect, it } from "vitest";
import type { DocumentFacts, StageFacts } from "../states/model.js";
import type { LoadedStage } from "../states/load.js";
import { readStates } from "../states/doc-tables.test-support.js";
import { renderEvent } from "../notification-templates.js";
import { waitingNotices, type WaitingNotice } from "./waiting.js";

const NOW = new Date("2026-12-15T12:00:00Z");

const doc = (over: Partial<DocumentFacts> = {}): DocumentFacts => ({
  id: "brief",
  reviewState: "draft",
  version: 1,
  run: null,
  reviewers: [],
  ...over,
});

const facts = (over: Partial<StageFacts> = {}): StageFacts => ({
  shape: "single",
  started: true,
  outcome: null,
  nextStageLabel: "Critique",
  chosenDocumentId: null,
  counted: [doc()],
  options: [],
  children: [],
  owner: { id: "dana", name: "Dana" },
  router: "feature-router",
  markers: { update: null, parked: null, issueToConfirm: null },
  ...over,
});

const stage = (over: Partial<StageFacts> = {}): LoadedStage => ({
  setId: "set",
  stageId: "stage",
  projectId: "project",
  label: "Directions",
  facts: facts(over),
});

const inReview = doc({
  reviewState: "in_review",
  reviewers: [
    { id: "ann", name: "Ann", verdict: "approved" },
    { id: "lee", name: "Lee", verdict: null },
    { id: "priya", name: "Priya", verdict: null },
  ],
});

const options = ["a", "b", "c"].map((id) => doc({ id, option: true, reviewState: "draft" }));

/** The message line for a notice, as a direct message words it (docs/states.md "Notification" surface). */
function message(n: WaitingNotice): string {
  const text = renderEvent(
    {
      kind: "waiting_for_me",
      principalId: n.principalId,
      documentId: n.documentId,
      projectId: "project",
      projectName: "Lead to cash",
      routerAgentId: null,
      stageLabel: n.stageLabel,
      documentTitle: "Feature brief",
      label: n.label,
      action: n.action,
      path: n.path,
    },
    null,
    "https://wardby.example",
  ).text;
  return text;
}

const MONDAY = new Date("2026-12-14T09:00:00Z");

/** Facts that put a stage in each row's state, for the owner (or the reviewers, in review). */
const BY_ROW: Record<string, () => LoadedStage> = {
  "In review": () => stage({ counted: [inReview] }),
  Choosing: () =>
    stage({
      shape: "options",
      counted: [doc({ reviewState: "approved" })],
      options,
    }),
  "Being written, no live run": () => stage({ counted: [doc({ run: null })] }),
  "+ Run failed": () => stage({ counted: [doc({ run: { agent: "feature-writer", status: "failed" } })] }),
  "Being revised, no live run": () => stage({ counted: [doc({ version: 2, run: null })] }),
  "Approved, waiting on a reason": () =>
    stage({ counted: [doc({ reviewState: "approved" })], waiting: { reason: "target user is empty" } }),
  "Approved, waiting on no reason": () =>
    stage({ counted: [doc({ reviewState: "approved" })], waiting: { reason: null } }),
  "+ Parked, date passed": () =>
    stage({
      counted: [inReview],
      markers: { update: null, parked: { until: MONDAY, by: "Dana" }, issueToConfirm: null },
    }),
  "+ Issue to confirm": () =>
    stage({
      counted: [inReview],
      markers: { update: null, parked: null, issueToConfirm: { set: "JIRA-9", project: "JIRA-123" } },
    }),
};

describe("waitingNotices: what the message shows, by state (docs/states.md)", () => {
  const table = readStates().tables.find((t) => t.name === "What the message shows, by state");

  it("has a row for each state the table names", () => {
    expect(table?.rows.map((r) => r.name).sort()).toEqual(Object.keys(BY_ROW).sort());
  });

  for (const row of table?.rows ?? []) {
    it(row.name, () => {
      const notices = waitingNotices(BY_ROW[row.name](), NOW);
      expect(notices.length).toBeGreaterThan(0);
      const n = notices[0];
      expect(n.action).toBe(row.cells.Link);
      const words = message(n)
        .replace(/^👋 /, "")
        .replace(/ — .*$/, "");
      expect(words).toBe(row.cells.Message);
      expect(message(n)).toContain(
        `<https://wardby.example${n.path}|${n.action === "Choose…" ? "Choose…" : n.action}>`,
      );
    });
  }
});

describe("waitingNotices: who is told", () => {
  it("in review: each reviewer who owes a verdict, on the document's review tab; not one who gave theirs", () => {
    const notices = waitingNotices(stage({ counted: [inReview] }), NOW);
    expect(notices.map((n) => n.principalId)).toEqual(["lee", "priya"]);
    expect(notices[0]).toMatchObject({
      documentId: "brief",
      version: 1,
      stateKey: "in_review",
      action: "Open to review",
      path: "/d/brief?tab=review",
    });
  });

  it("a new version is a new message: the dedupe key's version moves", () => {
    const v2 = waitingNotices(stage({ counted: [{ ...inReview, version: 2 }] }), NOW);
    expect(v2.map((n) => n.version)).toEqual([2, 2]);
  });

  it("an agent writing has it: no person is named (an agent's name is not a principal id)", () => {
    const notices = waitingNotices(
      stage({ counted: [doc({ run: { agent: "feature-writer", status: "running" } })] }),
      NOW,
    );
    expect(notices.map((n) => n.principalId)).toEqual(["feature-writer"]);
  });

  it("done or nobody: nothing", () => {
    expect(waitingNotices(stage({ outcome: "moved_on", counted: [doc({ reviewState: "approved" })] }), NOW)).toEqual(
      [],
    );
  });

  it("parked: nobody until the date, then the owner, once per date", () => {
    const parked = (until: Date) =>
      stage({ counted: [inReview], markers: { update: null, parked: { until, by: "Dana" }, issueToConfirm: null } });
    expect(waitingNotices(parked(new Date("2026-12-20T00:00:00Z")), NOW)).toEqual([]);
    const due = waitingNotices(parked(MONDAY), NOW);
    expect(due.map((n) => n.principalId)).toEqual(["dana"]);
    expect(due[0].stateKey).toContain(`until-${MONDAY.toISOString()}`);
    expect(due[0].action).toBe("Open");
  });

  it("a failed run puts its marker in the key: the owner is told once it fails, not again for each failed retry", () => {
    const failed = waitingNotices(
      stage({ counted: [doc({ run: { agent: "feature-writer", status: "failed" } })] }),
      NOW,
    );
    expect(failed[0].stateKey).toBe("being_written+run_failed");
  });

  it("an owner who also reviews and owes a verdict is asked to review, unless they hold it for a marker", () => {
    const withOwner = doc({
      reviewState: "in_review",
      reviewers: [
        { id: "dana", name: "Dana", verdict: null },
        { id: "lee", name: "Lee", verdict: null },
      ],
    });
    const plain = waitingNotices(stage({ counted: [withOwner] }), NOW).find((n) => n.principalId === "dana");
    expect(plain).toMatchObject({ action: "Open to review", path: "/d/brief?tab=review" });
    const conflict = waitingNotices(
      stage({
        counted: [withOwner],
        markers: { update: null, parked: null, issueToConfirm: { set: "JIRA-9", project: "JIRA-123" } },
      }),
      NOW,
    ).find((n) => n.principalId === "dana");
    expect(conflict).toMatchObject({ action: "Open", path: "/d/brief" });
  });
});
