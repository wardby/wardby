/**
 * The reader of docs/states.md that the state scenario test takes its expectations from (CLAUDE.md "State model").
 */
import { describe, expect, it } from "vitest";
import { readStates } from "./doc-tables.test-support.js";

describe("readStates", () => {
  const doc = readStates();

  it("reads every row of the words, markers, project and actions tables", () => {
    expect(doc.stateRows).toHaveLength(22);
    expect(doc.markerRows).toHaveLength(6);
    expect(doc.projectRows).toHaveLength(4);
    expect(doc.actionRows).toHaveLength(25);
    expect(doc.revisedRows).toHaveLength(4);
  });

  it("reads both diagrams' arrows", () => {
    expect(doc.arrows.filter((a) => a.diagram === "document")).toHaveLength(15);
    expect(doc.arrows.filter((a) => a.diagram === "stage")).toHaveLength(14);
    expect(doc.arrows).toContainEqual({ diagram: "stage", from: "approved", to: "changes_asked" });
    expect(doc.arrows).toContainEqual({ diagram: "stage", from: "start", to: "waiting_on_children" });
  });

  it("reads a row's cells by column", () => {
    const changes = doc.stateRows.find((r) => r.name === "Changes asked");
    expect(changes?.cells["Label (document page and Work card)"]).toBe("Changes asked · going back for v2");
    const approved = doc.actionRows.find((r) => r.name === "Approved");
    expect(approved?.cells["Owner is offered"]).toBe("Stop (the router is choosing)");
  });

  it("reads every rule table, each row named by its first cell", () => {
    const rules = doc.ruleTables.map((t) => t.name);
    expect(rules).toContain("Document rules");
    expect(rules).toContain("Parked work");
    expect(doc.ruleTables.find((t) => t.name === "Project rules")?.rows).toHaveLength(4);
  });
});
