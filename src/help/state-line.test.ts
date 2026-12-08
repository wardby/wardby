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

describe("one state line and the MCP state block help (#721 proposal 2, change 7)", () => {
  it.each(["state line", "verdicts in", "Carried into", "naming table", "Usually next in this loop", "Moved on"])(
    "finds document-states for %s",
    (query) => {
      expect(top3(query)).toContain("document-states");
    },
  );

  it.each(["state.label", "documentId alias", "list_work detail"])("finds the MCP article for %s", (query) => {
    expect(top3(query)).toContain("mcp-access");
  });

  it("finds the error article for document_id_argument_invalid", () => {
    expect(top3("document_id_argument_invalid")).toContain("errors/document-id-argument-invalid");
  });
});

describe("the brief as the first stage help (#721 proposal 1)", () => {
  it.each(["hand to router again", "see what router did", "handAgain"])(
    "finds finish-and-replace-documents for %s",
    (query) => {
      expect(top3(query)).toContain("finish-and-replace-documents");
    },
  );

  it.each(["your features", "your brief", "finish your brief"])("finds work-index for %s", (query) => {
    expect(top3(query)).toContain("work-index");
  });

  it("finds the refusal for not_needed", () => {
    expect(top3("document_finish_refused not_needed")).toContain("errors/document-finish-refused");
  });
});

describe("recovery help (#721 recovery)", () => {
  it.each(["take back", "take it back", "undo finish", "stop the work"])(
    "finds finish-and-replace-documents for %s",
    (query) => {
      expect(top3(query)).toContain("finish-and-replace-documents");
    },
  );

  it.each(["reopen preview", "what does reopen do"])("finds document-review for %s", (query) => {
    expect(top3(query)).toContain("document-review");
  });

  it.each(["change my verdict after approving", "late verdict change", "changed their verdict"])(
    "finds late-notes for %s",
    (query) => {
      expect(top3(query)).toContain("late-notes");
    },
  );

  it("finds the refusal for too_late", () => {
    expect(top3("document_finish_refused too_late")).toContain("errors/document-finish-refused");
  });
});

describe("a hand-off that started nothing (#721 R16 4.1, I5)", () => {
  it.each(["nothing started", "started no agent", "ran and started no agent", "hand to router"])(
    "finds errors/handoff-started-nothing for %s, the old words included",
    (query) => {
      expect(top3(query)).toContain("errors/handoff-started-nothing");
    },
  );
});
