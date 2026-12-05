import { describe, expect, it } from "vitest";
import { boardFormatRulesText, STYLE_BLOCKS_NOTE } from "./documents/boards/rules.js";
import { DOCUMENT_READ_TOOL_DEFS, DOCUMENT_WRITE_TOOL_DEFS } from "./document-tools.js";
import { LINK_NOTE } from "./documents/link-check.js";
import { STAGE_CLOSE_DESCRIPTION, STAGE_CLOSE_REFUSALS } from "./documents/close-stage.js";

describe("document write tools", () => {
  it("give a native agent the same board rules a coding agent gets", () => {
    for (const name of ["doc_create", "doc_publish_version"]) {
      const def = DOCUMENT_WRITE_TOOL_DEFS.find((d) => d.name === name);
      expect(def?.description).toContain(boardFormatRulesText());
    }
  });
});

describe("links between documents", () => {
  it("tell an agent to link by pagePath, never an invented address", () => {
    for (const name of ["doc_create", "doc_publish_version"]) {
      expect(DOCUMENT_WRITE_TOOL_DEFS.find((d) => d.name === name)?.description).toContain(LINK_NOTE);
    }
  });
});

describe("style blocks", () => {
  it("are explained where a native agent reads or publishes a design", () => {
    for (const name of ["doc_get", "doc_publish_version"]) {
      const def = [...DOCUMENT_READ_TOOL_DEFS, ...DOCUMENT_WRITE_TOOL_DEFS].find((d) => d.name === name);
      expect(def?.description).toContain(STYLE_BLOCKS_NOTE);
    }
  });
});

describe("doc_close_stage", () => {
  it("is a write tool that names every refusal reason, in the words close_stage uses", () => {
    const def = DOCUMENT_WRITE_TOOL_DEFS.find((d) => d.name === "doc_close_stage");
    expect(def?.description).toContain(STAGE_CLOSE_DESCRIPTION);
    for (const cause of STAGE_CLOSE_REFUSALS) expect(def?.description).toContain(cause);
    expect(DOCUMENT_READ_TOOL_DEFS.some((d) => d.name === "doc_close_stage")).toBe(false);
  });
});
