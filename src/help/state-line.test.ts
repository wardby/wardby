import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { buildHelpCatalog, type HelpCatalog } from "./catalog.js";
import { searchHelp } from "./search.js";

let catalog: HelpCatalog;
beforeAll(async () => {
  catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
});

const top3 = (query: string) =>
  searchHelp(catalog, query)
    .slice(0, 3)
    .map((r) => r.page.id);

describe("one state line and the MCP state block help (#721 proposal 2, change 7)", () => {
  it.each(["state line", "verdicts in", "Carried into", "naming table", "Usually next in this loop", "Moved on"])(
    "finds document-states for %s",
    (query) => {
      expect(top3(query)).toContain("document-states");
    },
  );

  it.each(["state.label", "documentId alias", "list_work detail"])("finds the MCP article for %s", (query) => {
    expect(top3(query)).toContain("mcp-access");
  });

  it("finds the error article for document_id_argument_invalid", () => {
    expect(top3("document_id_argument_invalid")).toContain("errors/document-id-argument-invalid");
  });
});
