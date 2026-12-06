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

describe("hold and rerun help (#721)", () => {
  it.each(["on hold", "rewrite", "review as is", "input changed on hold", "rewrite with agent", "input changed"])(
    "finds the article for %s",
    (query) => {
      expect(top3(query)).toContain("hold-and-rerun");
    },
  );

  it.each([
    ["document_on_hold", "errors/document-on-hold"],
    ["document_not_on_hold", "errors/document-not-on-hold"],
  ])("finds the error article for %s", (query, id) => {
    expect(top3(query)).toContain(id);
  });
});
