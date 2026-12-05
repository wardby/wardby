/** The review-state fields on the MCP read surfaces (#721): enums and ids in the structure, text lifted out. */
import { describe, expect, it } from "vitest";
import type { ReviewView } from "../../core/documents/review.js";
import type { WorkList, WorkRow } from "../../core/work/rows.js";
import { workListCard } from "../apps/card-data.js";
import { reviewPayload } from "./documents.js";
import { liftText } from "./work.js";

const SECRET = "fake-secret-label-7c1e";

describe("liftText", () => {
  it("keeps the review enums and lifts label, reason and note", () => {
    const lines = new Map<string, string>();
    const out = liftText(
      {
        id: "row1",
        superState: "closed",
        outcome: "declined",
        workState: "parked",
        declinedBy: "choice",
        label: `QA ${SECRET}`,
        workStateReason: `why ${SECRET}`,
        note: `n ${SECRET}`,
      },
      lines,
      "row1",
    );
    expect(out).toEqual({
      id: "row1",
      superState: "closed",
      outcome: "declined",
      workState: "parked",
      declinedBy: "choice",
    });
    expect(lines.get("row1.label")).toBe(`QA ${SECRET}`);
    expect(lines.get("row1.workStateReason")).toContain(SECRET);
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });
});

const view = {
  documentId: "d1",
  state: "replaced",
  currentVersion: 2,
  progress: { approved: 0, total: 0 },
  reviewers: [],
  finalApprover: null,
  forced: null,
  events: [],
  routing: null,
  can: { submit: false, archive: false, unarchive: false },
  declinedBy: "choice",
  replacedBy: { id: "d2", title: `newer ${SECRET}` },
  label: `QA ${SECRET}`,
  labelOptions: [],
  superState: "closed",
  outcome: "replaced",
  flags: {
    inputChanged: [{ inputId: "i1", recorded: 1, current: 2 }],
    runFailed: { runId: "r1", agentId: "a1", status: "failed" },
  },
  acceptedByAgent: { agentName: `Bot ${SECRET}`, level: 3, tier: 2 },
  set: null,
} as unknown as ReviewView;

describe("reviewPayload", () => {
  it("carries the enums, ids, flags and numbers; the text stays in reviewText", () => {
    const { reviewText, ...structure } = reviewPayload(view);
    expect(structure).toMatchObject({
      superState: "closed",
      outcome: "replaced",
      declinedBy: "choice",
      replacedBy: "d2",
      inputChanged: [{ inputId: "i1", recorded: 1, current: 2 }],
      runFailed: { runId: "r1", agentId: "a1", status: "failed" },
      acceptedByAgent: { level: 3, tier: 2 },
    });
    expect(JSON.stringify(structure)).not.toContain(SECRET);
    expect(reviewText).toContain("QA");
  });
});

describe("workListCard", () => {
  it("names superState, outcome and workState, never a label or reason", () => {
    const row = {
      title: "T",
      state: { summary: "s", tone: "t" },
      waitingOn: null,
      issue: null,
      agentName: null,
      workState: "parked",
      workStateReason: `why ${SECRET}`,
      documents: [
        {
          id: "d1",
          title: "D",
          kind: "document",
          state: "rejected",
          option: null,
          label: `QA ${SECRET}`,
          superState: "closed",
          outcome: "declined",
          canApprove: false,
          canChoose: false,
        },
      ],
    } as unknown as WorkRow;
    const card = workListCard({
      tab: "all",
      q: "",
      result: { counts: {}, rows: [row], quiet: [] } as unknown as WorkList,
    });
    expect(card.rows[0]).toMatchObject({
      workState: "parked",
      documents: [{ superState: "closed", outcome: "declined" }],
    });
    expect(JSON.stringify(card)).not.toContain(SECRET);
  });
});
