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

describe("Gemini CLI error articles", () => {
  it.each([
    ["worker_agent_cli_incompatible", "errors/worker-agent-cli-incompatible"],
    ["coding_context_file_refused", "errors/coding-context-file-refused"],
    ["worker_run_settings_invalid", "errors/worker-run-settings-invalid"],
    ["worker_repository_missing", "errors/worker-repository-missing"],
    ["gemini_method_not_supported", "errors/coding-proxy-refused"],
    ["web_tools_not_allowed", "errors/coding-proxy-refused"],
    ["vertex_project_unset", "errors/coding-proxy-refused"],
    ["gemini_quota_exhausted", "errors/coding-stream-quota-exceeded"],
  ])("finds %s", (code, id) => {
    expect(top3(code)).toContain(id);
  });
});
