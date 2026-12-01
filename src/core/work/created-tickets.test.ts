/**
 * recordCreatedTicket never throws, and a failure is logged by ids and a code only (never the ticket's text or the
 * tracker's response).
 */
import { describe, expect, it, vi } from "vitest";

const warn = vi.hoisted(() => vi.fn());
vi.mock("../logger.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../logger.js")>();
  const quiet = { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { ...real, logger: { ...real.logger, child: () => ({ ...quiet, child: () => quiet }) } };
});

const { recordCreatedTicket } = await import("./created-tickets.js");

describe("recordCreatedTicket", () => {
  it("never throws; a database failure is logged by run id and code only", async () => {
    const secretText = "FAKE-SECRET-VALUE-123 in the ticket text";
    const db = {
      workItem: { findUnique: async () => null },
      $transaction: async () => {
        throw new Error(`work_db_down: ${secretText}`);
      },
    };
    await expect(
      recordCreatedTicket(db as never, undefined, {
        runId: "run-1",
        agentId: "a1",
        provider: "jira",
        key: "PROJ-9",
        text: secretText,
      }),
    ).resolves.toBeUndefined();
    const logged = warn.mock.calls.find((c) => c[1] === "created ticket not recorded");
    expect(logged?.[0]).toEqual({ runId: "run-1", code: "work_db_down" });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("FAKE-SECRET-VALUE-123");
  });
});
