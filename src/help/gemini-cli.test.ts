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
    ["gemini_rate_limited", "errors/coding-stream-quota-exceeded"],
    ["gemini_query_not_allowed", "errors/coding-proxy-refused"],
    ["vertex_auth_unavailable", "errors/coding-proxy-refused"],
    ["gemini_session_invalid", "errors/coding-proxy-refused"],
    ["gemini_route_required", "errors/coding-proxy-refused"],
    ["coding_failure_mcp_tool_names_collide", "errors/coding-mcp-tool-names-collide"],
  ])("finds %s", (code, id) => {
    expect(top3(code)).toContain(id);
  });
});

describe("Gemini CLI agents article", () => {
  it.each([
    ["gemini", "gemini-cli-agents"],
    ["gemini cli", "gemini-cli-agents"],
    ["gemini-cli", "gemini-cli-agents"],
    ["gemini-cli coding agent", "gemini-cli-agents"],
    ["webTools", "gemini-cli-agents"],
    ["subAgents", "gemini-cli-agents"],
    ["google search grounding", "gemini-cli-agents"],
    ["gemini resume", "resume-runs-locally"],
    ["sessionResume gemini", "resume-runs-locally"],
    ["mcp tool name too long gemini", "errors/coding-mcp-tool-names-collide"],
  ])("finds %s", (query, id) => {
    expect(top3(query)).toContain(id);
  });

  it("lists the resume article under the gemini-cli tag", () => {
    const page = catalog.pages.find((p) => p.id === "resume-runs-locally");
    expect(page?.tags).toContain("gemini-cli");
  });

  it("applies to the release that ships Gemini CLI agents", () => {
    const page = catalog.pages.find((p) => p.id === "gemini-cli-agents");
    expect(page?.appliesTo).toBe(">=0.11.0");
  });
});
