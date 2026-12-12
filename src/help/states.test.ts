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

describe("states help", () => {
  it.each([
    "states",
    "what does being written mean",
    "being revised",
    "changes asked",
    "not chosen",
    "waiting on children",
    "nobody is writing",
    "being updated",
    "run failed",
  ])("finds the states article for %s", (query) => {
    expect(top3(query)).toContain("states");
  });
});
