import { describe, expect, it } from "vitest";
import type { WardbyMcpServer } from "../server.js";
import { STYLE_BLOCKS_NOTE } from "../../core/documents/boards/rules.js";
import { STAGE_CLOSE_REFUSAL_TEXT, STAGE_CLOSE_REFUSALS } from "../../core/documents/close-stage.js";
import { McpError } from "../errors.js";
import { mapped, registerDocumentTools } from "./documents.js";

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

describe("close_stage", () => {
  it("names every refusal reason in its description", () => {
    const text = descriptions().get("close_stage");
    for (const cause of STAGE_CLOSE_REFUSALS) expect(text).toContain(cause);
    expect(text).toContain("work_parked");
  });
  it("maps stage_close_refused to 409 with the reason and the shared words", async () => {
    const err = await mapped(() => Promise.reject(new Error("stage_close_refused", { cause: "review_pending" }))).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(McpError);
    expect((err as McpError).httpStatus).toBe(409);
    expect((err as McpError).message).toBe(
      `stage_close_refused: review_pending: ${STAGE_CLOSE_REFUSAL_TEXT.review_pending}`,
    );
  });
});
