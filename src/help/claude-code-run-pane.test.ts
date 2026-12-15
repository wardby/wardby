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

describe("run pane help article", () => {
  // A bare "stage" now finds the projects and router stage list articles (a stage of a project) first.
  it.each(["switch server", "wardby-stage", "stage server", "wardby-runs", "/wardby-runs", "wardby plugin"])(
    "finds it for %s",
    (query) => {
      expect(top3(query)).toContain("claude-code-run-pane");
    },
  );
});
