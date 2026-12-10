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

describe("document page help", () => {
  it.each([
    "diagram full screen",
    "zoom diagram",
    "comment on diagram",
    "diagram comments",
    "comment on a diagram shape",
  ])("finds the diagrams article for %s", (query) => {
    expect(top3(query)).toContain("document-diagrams");
  });

  it.each(["wrap code", "code block long lines", "diff horizontal scroll"])(
    "finds the documents article for %s",
    (query) => {
      expect(top3(query)).toContain("documents");
    },
  );

  it.each(["read only frontmatter"])("finds the read-only article for %s", (query) => {
    expect(top3(query)).toContain("read-only-documents");
  });
});
