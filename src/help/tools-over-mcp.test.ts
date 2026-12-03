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

describe("tools over MCP help articles", () => {
  it.each(["expose_tool", "call_exposed_tool", "list_exposed_tools", "tools over mcp", "exposed tools"])(
    "finds the guide for %s",
    (query) => {
      expect(top3(query)).toContain("tools-over-mcp");
    },
  );
  it.each([
    ["tool_not_exposed", "errors/tool-not-exposed"],
    ["tool_call_busy", "errors/tool-call-busy"],
    ["exposed_tool_failed", "errors/exposed-tool-failed"],
  ])("finds the error article for %s", (query, id) => {
    expect(top3(query)).toContain(id);
  });
});
