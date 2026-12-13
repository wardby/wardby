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

describe("the work index's Archived view", () => {
  it.each(["archived tab", "find archived documents", "archived"])(
    "the work index article is found for %s",
    (query) => {
      expect(top3(query)).toContain("work-index");
    },
  );

  it("unarchive finds the review article, which points to the Archived view", () => {
    expect(top3("unarchive a document")).toContain("document-review");
  });
});
