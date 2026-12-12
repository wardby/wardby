import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "#prisma";
import { startRouterRun } from "./start.js";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("../logger.js", () => ({ logger: { child: () => ({ warn, info: vi.fn() }) } }));

const input = {
  routerAgentId: "r",
  task: "t",
  triggeredById: "p",
  jobId: "j",
  documentIds: [] as string[],
  trigger: "manual" as const,
};

function setup(dispatch: (o: never) => Promise<unknown>) {
  const update = vi.fn(async () => ({}));
  const db = { reviewJob: { update } } as unknown as PrismaClient;
  const run = (extra: Record<string, unknown> = {}) =>
    startRouterRun({ db, executor: {} as never, dispatch: dispatch as never }, { ...input, ...extra });
  return { update, run };
}

describe("startRouterRun attribution (work index rule 4)", () => {
  const dispatchOf = (seen: unknown[]) => async (o: unknown) => {
    seen.push(o);
    return { run: { id: "run-1", status: "pending" } };
  };
  it("passes a routed intent built from the WorkItem row, without a snapshot", async () => {
    const seen: { attribution?: unknown }[] = [];
    const findUnique = vi.fn(async () => ({ provider: "jira", key: "PROJ-1", scopeKey: "PROJ" }));
    const db = { reviewJob: { update: vi.fn() }, workItem: { findUnique } } as unknown as PrismaClient;
    await startRouterRun(
      { db, executor: {} as never, dispatch: dispatchOf(seen) as never },
      { ...input, workItemId: "wi-1" },
    );
    expect(seen[0].attribution).toEqual({
      source: "routed",
      item: { provider: "jira", key: "PROJ-1", scopeKey: "PROJ", snapshot: null },
    });
  });
  it("passes no attribution without an issue (request_work), and none when the WorkItem is gone", async () => {
    const seen: { attribution?: unknown }[] = [];
    const db = {
      reviewJob: { update: vi.fn() },
      workItem: { findUnique: vi.fn(async () => null) },
    } as unknown as PrismaClient;
    const deps = { db, executor: {} as never, dispatch: dispatchOf(seen) as never };
    await startRouterRun(deps, { ...input });
    await startRouterRun(deps, { ...input, workItemId: "gone" });
    expect(seen.map((o) => "attribution" in o)).toEqual([false, false]);
  });
});

describe("startRouterRun job outcomes", () => {
  it("records started with the run", async () => {
    const { update, run } = setup(async () => ({ run: { id: "run-1", status: "pending" } }));
    expect(await run()).toEqual({ runId: "run-1" });
    expect(update).toHaveBeenCalledWith({ where: { id: "j" }, data: { routerRunId: "run-1", outcome: "started" } });
  });

  it("records run_refused and run_failed and keeps the job", async () => {
    for (const status of ["refused", "failed"]) {
      const { update, run } = setup(async () => ({ run: { id: "run-2", status, error: "x" } }));
      expect(await run()).toEqual({ refused: `run_${status}` });
      expect(update).toHaveBeenCalledWith({
        where: { id: "j" },
        data: { routerRunId: "run-2", outcome: `run_${status}` },
      });
    }
  });

  it("records route_failed and rethrows when a check or the dispatch throws", async () => {
    const { update, run } = setup(async () => {
      throw new Error("boom");
    });
    await expect(run()).rejects.toThrow("boom");
    expect(update).toHaveBeenCalledWith({ where: { id: "j" }, data: { outcome: "route_failed" } });
  });

  it("records project_not_open, and does not throw, when the work's project is parked, done or ended", async () => {
    const { update, run } = setup(async () => {
      throw new Error("project_not_open");
    });
    expect(await run({ projectId: "p" })).toEqual({ refused: "project_not_open" });
    expect(update).toHaveBeenCalledWith({ where: { id: "j" }, data: { outcome: "project_not_open" } });
  });

  it("records review_router_invalid when the agent stopped being a router", async () => {
    const { update, run } = setup(async (o: { beforePersist: (t: unknown, a: unknown) => Promise<boolean> }) => {
      expect(await o.beforePersist({}, { router: false })).toBe(false);
      return null;
    });
    expect(await run()).toEqual({ refused: "review_router_invalid" });
    expect(update).toHaveBeenCalledWith({ where: { id: "j" }, data: { outcome: "review_router_invalid" } });
  });

  it("a failed outcome write logs the job id and the error's name only, and still returns the result", async () => {
    warn.mockClear();
    const update = vi.fn(async () => {
      throw new TypeError("db down: secret-ish detail");
    });
    const db = { reviewJob: { update } } as unknown as PrismaClient;
    const dispatch = async () => ({ run: { id: "run-9", status: "pending" } });
    expect(await startRouterRun({ db, executor: {} as never, dispatch: dispatch as never }, input)).toEqual({
      runId: "run-9",
    });
    expect(warn).toHaveBeenCalledWith({ jobId: "j", errorName: "TypeError" }, "review job outcome not recorded");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("db down");
  });
});
