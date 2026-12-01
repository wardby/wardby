import { describe, expect, it } from "vitest";
import type { WardbyMcpServer } from "../server.js";
import { STYLE_BLOCKS_NOTE } from "../../core/documents/boards/rules.js";
import { registerDocumentTools } from "./documents.js";

/** The registered tools' descriptions, without a server or a database. */
function descriptions(): Map<string, string> {
  const out = new Map<string, string>();
  registerDocumentTools({
    registerTool: (spec: { name: string; description: string }) => out.set(spec.name, spec.description),
  } as unknown as WardbyMcpServer);
  return out;
}

describe("document tool descriptions", () => {
  it("explain a board's two style blocks where an agent reads or publishes a design", () => {
    const d = descriptions();
    for (const name of ["publish_version", "get_document"]) expect(d.get(name)).toContain(STYLE_BLOCKS_NOTE);
  });
});
