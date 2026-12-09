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

describe("code highlighting in the documents help article", () => {
  it.each([
    "syntax highlighting",
    "code highlighting",
    "code block colours",
    "code blocks",
    "visual diff",
    "diff block",
  ])("finds it for %s", (query) => {
    expect(top3(query)).toContain("documents");
  });
});
