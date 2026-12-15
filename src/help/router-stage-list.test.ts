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

describe("router stage list help", () => {
  it.each([
    "router stage list",
    "stages",
    "startAt",
    "start at a stage",
    "options stage",
    "partOf",
    "children stage",
    "wait for tickets",
  ])("finds the stage list article for %s", (query) => {
    expect(top3(query)).toContain("router-stage-list");
  });

  it.each([
    ["agent_stages_invalid", "errors/agent-stages-invalid"],
    ["project_stage_unknown", "errors/project-stage-unknown"],
    ["document_part_of_invalid", "errors/document-part-of-invalid"],
  ])("finds the error article first for %s", (query, id) => {
    expect(top3(query)[0]).toBe(id);
  });
});

describe("router finish help", () => {
  it.each(["routerFinish", "project_done", "project_waiting", "explicit finish", "waiting on"])(
    "finds the router finish article for %s",
    (query) => {
      expect(top3(query)).toContain("router-finish");
    },
  );

  it.each([
    ["project_done_not_approved", "errors/project-done-not-approved"],
    ["router_finish_not_explicit", "errors/router-finish-not-explicit"],
    ["project_not_waiting_stage", "errors/project-not-waiting-stage"],
    ["agent_router_finish_invalid", "errors/agent-router-finish-invalid"],
  ])("finds the error article first for %s", (query, id) => {
    expect(top3(query)[0]).toBe(id);
  });
});
