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

describe("Parts of this feature help", () => {
  it.each(["Parts of this feature", "documents in this set", "plan bar", "plan rail", "parts list phone sheet"])(
    "finds the article for %s",
    (query) => {
      expect(top3(query)).toContain("parts-of-this-feature");
    },
  );
});

describe("Parts of this feature help: the side bar's pins, card, inputs and filter", () => {
  it.each(["filter by name", "side bar filter", "hover card document details", "fold inputs", "inputs not counted"])(
    "finds the article for %s",
    (query) => {
      expect(top3(query)).toContain("parts-of-this-feature");
    },
  );

  it("pinning finds the pinned documents article", () => {
    expect(top3("pin a document")).toContain("pinned-documents");
  });
});
