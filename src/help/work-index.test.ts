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

describe("work index help articles", () => {
  it.each([
    ["work index", "work-index"],
    ["dashboard", "work-index"],
    ["list_work", "work-index"],
    ["attach_issue", "work-index"],
    ["moving on without you", "work-index"],
    ["your features", "work-index"],
    ["features in progress", "work-index"],
    ["your features in progress", "work-index"],
    ["your projects in progress", "work-index"],
    ["nothing needed from you", "work-index"],
    ["waiting for others", "work-index"],
    ["issueDocumentsBlock", "issue-documents-block"],
    ["Wardby documents", "issue-documents-block"],
    ["issue block", "issue-documents-block"],
    ["issue_not_tracked", "errors/issue-not-tracked"],
    ["work_not_found", "errors/work-not-found"],
  ])("finds %s", (query, id) => {
    expect(top3(query)).toContain(id);
  });
});
