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

describe("read-only documents help", () => {
  it.each(["read only", "set_document_read_only", "accidental edits", "readOnly create_document", "lock editing"])(
    "finds the article for %s",
    (query) => {
      expect(top3(query)).toContain("read-only-documents");
    },
  );

  it("finds the error article for its code", () => {
    expect(top3("document_read_only")[0]).toBe("errors/document-read-only");
  });
});
