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

describe("org secrets help article", () => {
  it.each(["org secret", "set_secret_org_wide", "shared secret"])("finds it for %s", (query) => {
    expect(top3(query)).toContain("org-secrets");
  });
});

describe("teams help article", () => {
  it.each(["transfer_resource secret", "move secret to team", "move mcp server to team"])(
    "finds it for %s",
    (query) => {
      expect(top3(query)).toContain("teams");
    },
  );
});
