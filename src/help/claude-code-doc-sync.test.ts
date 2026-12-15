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

describe("Claude Code Markdown sync help article", () => {
  it.each([
    "wardby-sync",
    "/wardby-sync",
    "markdown sync",
    "syncRoots",
    "sync markdown to wardby",
    ".wardby.yml",
    "superpowers",
    "turn on markdown sync",
    "wardby plugin markdown sync",
    "wardby-sync settings",
    "wardby_sync_settings",
    "wardby-sync status",
    "change set name",
    "rename a set",
    "markdown sync owner writer agent",
    "default writer agent",
    "markdown sync default owner",
    "@agent writer agent",
    "change the owner of a set",
    "change a set's writer agent",
  ])("finds it for %s", (query) => {
    expect(top3(query)).toContain("claude-code-doc-sync");
  });
});
