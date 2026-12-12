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

describe("archive help", () => {
  it.each(["archive_document", "unarchive", "archive a document"])("finds the review article for %s", (query) => {
    expect(top3(query)).toContain("document-review");
  });

  it.each(["document_archive_blocked", "archive blocked", "archiveBlocked", "archive project stage"])(
    "finds the error article for %s",
    (query) => {
      expect(top3(query)).toContain("errors/document-archive-blocked");
    },
  );

  it("finds the error article first for its code", () => {
    expect(top3("document_archive_blocked")[0]).toBe("errors/document-archive-blocked");
  });
});
