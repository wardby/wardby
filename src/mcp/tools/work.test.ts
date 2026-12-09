import { describe, expect, it } from "vitest";
import { cappedClosed, MCP_CLOSED_SHOWN } from "./work.js";

describe("list_work summary.closed (#721 R16 P3)", () => {
  it("gives the count and only the newest few, each with its line", () => {
    const closed = Array.from({ length: 40 }, (_, i) => ({
      documentId: `d${i}`,
      title: `T${i}`,
      linkText: `T${i}`,
      pagePath: `/d/d${i}`,
      workState: "stopped" as const,
      closedBy: "Dana Owner",
      closedAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
    }));
    const out = cappedClosed(closed);
    expect(out.closedCount).toBe(40);
    expect(out.closed).toHaveLength(MCP_CLOSED_SHOWN);
    expect(out.closed[0].documentId).toBe("d39");
    expect(out.closed[0].closedText).toBe("T39: closed by Dana Owner; your review is no longer needed.");
  });
});
