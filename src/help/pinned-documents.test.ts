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

describe("pinned documents help", () => {
  it.each(["pin_document", "unpin_document", "doc_pin", "pinned documents", "status page"])(
    "finds the article for %s",
    (query) => {
      expect(top3(query)).toContain("pinned-documents");
    },
  );

  it.each(["pin_limit", "pin_not_linked"])("finds the error article for %s", (code) => {
    expect(top3(code)).toContain(`errors/${code.replace(/_/g, "-")}`);
  });
});
