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

// #721 R15 3.1/3.6 (D8): the words name the work, not the agents. Searches for the new words, and for the
// earlier ones people still type, find where "the team" is defined.
describe("the team's wording", () => {
  it.each([
    "the team",
    "sent on",
    "send on again",
    "hand to router",
    "handed to",
    "started no agent",
    "router decided",
    // A routing outcome by its code (#721 R16 review-2 M6/M10).
    "router_gone",
    "superseded",
    "took its place",
  ])("finds route-work-from-reviews for %s", (query) => {
    expect(top3(query)).toContain("route-work-from-reviews");
  });
});
