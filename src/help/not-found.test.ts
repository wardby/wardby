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

describe("page not found help (#721 D-R16-9)", () => {
  it.each(["not_found", "page not found", "Page not found 404", "unknown address"])("finds it for %s", (query) => {
    expect(top3(query)).toContain("errors/not-found");
  });
});
