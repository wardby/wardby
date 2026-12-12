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

describe("document sets help", () => {
  it.each(["add_to_set", "remove_from_set", "document set", "create_document set", "group documents into a set"])(
    "finds the article for %s",
    (query) => {
      expect(top3(query)).toContain("document-sets");
    },
  );

  it.each([
    ["document_set_owner_mismatch", "errors/document-set-owner-mismatch"],
    ["document_set_router_conflict", "errors/document-set-router-conflict"],
    ["document_set_plan", "errors/document-set-plan"],
    ["document_set_approved", "errors/document-set-approved"],
    ["document_in_other_set", "errors/document-in-other-set"],
    ["document_not_in_set", "errors/document-not-in-set"],
    ["document_set_not_found", "errors/document-set-not-found"],
    ["document_set_invalid", "errors/document-set-invalid"],
  ])("finds the error article for %s", (code, id) => {
    expect(top3(code)[0]).toBe(id);
  });
});
