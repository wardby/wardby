import { describe, expect, it } from "vitest";
import { documentWords } from "../states/words.js";
import { leadOf, WORK_TAB_NAMES } from "./lanes.js";

type Row = Parameters<typeof leadOf>[0];
const doc = (id: string, over: Partial<Row["documents"][number]> = {}) => ({
  id,
  canApprove: false,
  canOpenReview: false,
  ...over,
});
const row = (over: Partial<Row> = {}, state: Partial<Row["state"]> = {}): Row => ({
  state: { done: false, tab: "active", ...state },
  documents: [],
  chooseDocumentId: null,
  ...over,
});

describe("leadOf (the board's main button)", () => {
  it("Open to review on the document the viewer may approve, before any other to review", () => {
    const r = row(
      { documents: [doc("a", { canOpenReview: true }), doc("b", { canApprove: true })] },
      { tab: "waiting" },
    );
    expect(leadOf(r)).toEqual({ kind: "review", documentId: "b" });
  });
  it("a document only open to review counts on Waiting for me rows only", () => {
    const docs = [doc("a", { canOpenReview: true })];
    expect(leadOf(row({ documents: docs }, { tab: "waiting" }))).toEqual({ kind: "review", documentId: "a" });
    expect(leadOf(row({ documents: docs }))).toBeNull();
  });
  it("Choose… where the server says the choice is made, over review work", () => {
    const r = row({ chooseDocumentId: "o", documents: [doc("b", { canApprove: true })] });
    expect(leadOf(r)).toEqual({ kind: "choose", documentId: "o" });
  });
  it("nothing on a done row", () => {
    expect(leadOf(row({ documents: [doc("b", { canApprove: true })] }, { done: true }))).toBeNull();
  });
});

describe("WORK_TAB_NAMES", () => {
  it("names the Archived tab with the archived state's own word", () => {
    expect(WORK_TAB_NAMES.archived).toBe(documentWords("archived", null).label);
  });
});
