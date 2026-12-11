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

describe("team-owned documents help", () => {
  it.each(["transfer_resource", "team-owned documents", "move a document to a team", "change document owner"])(
    "finds the article for %s",
    (query) => {
      expect(top3(query)).toContain("team-owned-documents");
    },
  );

  it.each([
    ["document_owner_invalid", "errors/document-owner-invalid"],
    ["document_transfer_plan", "errors/document-transfer-plan"],
    ["document_transfer_agent_unavailable", "errors/document-transfer-agent-unavailable"],
    ["document_transfer_set_name_taken", "errors/document-transfer-set-name-taken"],
  ])("finds the error article for %s", (code, id) => {
    expect(top3(code)[0]).toBe(id);
  });
});
