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

describe("comments on a document's inputs help", () => {
  it.each([
    "input comments",
    "send comment from input",
    "Comments on inputs",
    "From inputs",
    "inputThreadIds",
    "inputThreads",
  ])("finds the article for %s", (query) => {
    expect(top3(query)).toContain("input-comments");
  });

  it("finds the error article for input_thread_target_unsupported", () => {
    expect(top3("input_thread_target_unsupported")).toContain("errors/input-thread-target-unsupported");
  });
});

describe("late verdict notes help", () => {
  it.each(["late note", "late notes", "note after router started", "late_note", "lateNotes", "added after"])(
    "finds the article for %s",
    (query) => {
      expect(top3(query)).toContain("late-notes");
    },
  );
});
