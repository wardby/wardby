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

describe("registered skills help article", () => {
  it.each(["register_skill", "attach_skill", "register skills", "attach a skill to an agent", "SKILL.md"])(
    "finds it for %s",
    (query) => {
      expect(top3(query)).toContain("agent-skills");
    },
  );

  it("is linked from the repository skills article", () => {
    const page = catalog.pages.find((p) => p.id === "repo-instructions-and-skills");
    expect(page?.markdown).toContain("(agent-skills.md)");
  });
});
