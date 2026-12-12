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

describe("upgrade to stored projects help", () => {
  it.each(["upgrade projects", "upgrading", "projects tab empty after upgrade", "existing data", "inputs_chain"])(
    "finds the upgrade article for %s",
    (query) => {
      expect(top3(query)).toContain("upgrade-projects");
    },
  );
});
