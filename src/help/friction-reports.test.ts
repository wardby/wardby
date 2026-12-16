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

describe("friction reports help article", () => {
  it.each(["friction", "report_friction", "list_friction_reports", "update_friction_report", "friction report"])(
    "finds the guide for %s",
    (query) => {
      expect(top3(query)).toContain("friction-reports");
    },
  );
});
