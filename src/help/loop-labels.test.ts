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

describe("loop labels help", () => {
  it.each(["set_document_label", "doc_set_label", "loopLabels", "loop labels"])("finds the article for %s", (query) => {
    expect(top3(query)).toContain("loop-labels");
  });

  it.each(["label_mismatch", "label_unknown", "loop_labels_invalid"])("finds the error article for %s", (code) => {
    expect(top3(code)).toContain(`errors/${code.replace(/_/g, "-")}`);
  });
});
