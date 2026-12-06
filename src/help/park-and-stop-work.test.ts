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

describe("park and stop work help", () => {
  it.each(["park_work", "stop_work", "reopen_work", "park work", "stop work"])("finds %s", (query) => {
    expect(top3(query)).toContain("park-and-stop-work");
  });

  it.each(["complete_work", "mark project done", "mark done"])("finds %s (#721 recovery 4)", (query) => {
    expect(top3(query)).toContain("park-and-stop-work");
  });

  it.each(["wrap up project", "finish project", "review no longer needed", "finishedText"])(
    "finds %s (#721 R6-1, R6-4)",
    (query) => {
      expect(top3(query)).toContain("park-and-stop-work");
    },
  );

  it("finds the work_not_done error", () => {
    expect(top3("work_not_done")).toContain("errors/work-not-done");
  });

  it("finds the work_parked error", () => {
    expect(top3("work_parked")).toContain("errors/work-parked");
  });

  it.each(["webhook work_parked", "wardbyIssue parked", "webhook 409 parked"])(
    "finds the work_parked error for a webhook refusal (%s)",
    (query) => {
      expect(top3(query)).toContain("errors/work-parked");
    },
  );
});
