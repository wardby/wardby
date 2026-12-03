import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "#prisma";
import { checkTool, probeTools, startToolHealthLoop } from "./tool-health.js";

const GOOD_PARAMS = "z.object({ q: z.string() })";
const CODES = ["tool_params_invalid", "tool_code_invalid", "tool_params_zod3", "tool_check_failed"];

describe("checkTool", () => {
  it("passes a tool whose schema and code compile", async () => {
    expect(await checkTool({ paramsZod: GOOD_PARAMS, code: "return { q: params.q };" })).toBeNull();
  });

  it("returns a fixed code for each failure, never error text", async () => {
    const cases: [string, string, string][] = [
      ["not zod {{{", "return 1;", "tool_params_invalid"],
      [GOOD_PARAMS, "return (", "tool_code_invalid"],
      // Would escape a spliced wrapper; as a string argument it only fails to parse.
      [GOOD_PARAMS, "}); while(true){} ((", "tool_code_invalid"],
      ["z.object({ q: z.string() }).nonstrict()", "return 1;", "tool_params_zod3"],
    ];
    for (const [paramsZod, code, expected] of cases) {
      const result = await checkTool({ paramsZod, code });
      expect(result).toBe(expected);
      expect(CODES).toContain(result);
    }
  });

  it("never runs the body", async () => {
    expect(await checkTool({ paramsZod: GOOD_PARAMS, code: "throw new Error('x')" })).toBeNull();
    expect(await checkTool({ paramsZod: GOOD_PARAMS, code: "while (true) {}" })).toBeNull();
  });
});

describe("probeTools", () => {
  it("asks only for tools never checked or checked before this process started, never-checked first", async () => {
    const findMany = vi.fn(async (_args: unknown) => []);
    const db = { tool: { findMany } } as unknown as PrismaClient;
    expect(await probeTools({ db })).toBe(0);
    const args = findMany.mock.calls[0][0] as { where: { OR: unknown[] } };
    expect(args).toMatchObject({
      orderBy: [{ healthCheckedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
      take: 20,
    });
    expect(args.where.OR[0]).toEqual({ healthCheckedAt: null });
  });

  it("never throws when the tool list cannot be read", async () => {
    const db = { tool: { findMany: async () => Promise.reject(new Error("db down")) } } as unknown as PrismaClient;
    expect(await probeTools({ db })).toBe(0);
  });
});

describe("startToolHealthLoop", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("checks every 5 minutes from the leader only", async () => {
    let leader = false;
    const probe = vi.fn(async () => 0);
    const loop = startToolHealthLoop({ isLeader: () => leader, probe });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(probe).not.toHaveBeenCalled();
    leader = true;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(probe).toHaveBeenCalledTimes(1);
    await loop.stop();
  });
});
