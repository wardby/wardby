/**
 * The waiting notifier's wiring, with fake timers and stub buses: changes to one project settle into one check, a run
 * that ends checks its projects, the parked sweep runs on its interval over the window since the last sweep, and stop
 * clears everything. The parked sweep reads in batches until none are left, so no project is starved.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWorkflowEventSink } from "../workflow-events.js";
import { startWaitingNotifier, sweepParkedDue, type SweepOptions, type WaitingDb } from "./waiting.js";

type Listener<E> = (event: E) => void;

function bus<E>() {
  const listeners = new Set<Listener<E>>();
  return {
    subscribe(l: Listener<E>) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    emit(e: E) {
      for (const l of listeners) l(e);
    },
    get size() {
      return listeners.size;
    },
  };
}

const db = {} as WaitingDb;
const T0 = new Date("2026-12-15T12:00:00Z");

describe("startWaitingNotifier", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  function start(over: Partial<Parameters<typeof startWaitingNotifier>[0]> = {}) {
    const projects = bus<{ projectId: string }>();
    const runs = bus<{ kind: string; runId: string; finishedAt?: string | null }>();
    const notify = vi.fn(async (_db: WaitingDb, _id: string) => 1);
    const sweep = vi.fn(async (_db: WaitingDb, _o: SweepOptions) => 0);
    const projectsOfRun = vi.fn(async (runId: string) => (runId === "r1" ? ["p1", "p2"] : []));
    const stop = startWaitingNotifier({
      db,
      projects,
      runs,
      projectsOfRun,
      notify,
      sweep,
      settleMs: 100,
      sweepMs: 1_000,
      firstSweepBackMs: 10_000,
      now: () => new Date(),
      ...over,
    });
    return { projects, runs, notify, sweep, projectsOfRun, stop };
  }

  it("gathers a project's changes for the settle time, then checks it once", async () => {
    const { projects, notify } = start();
    projects.emit({ projectId: "p1" });
    projects.emit({ projectId: "p1" });
    projects.emit({ projectId: "p2" });
    await vi.advanceTimersByTimeAsync(99);
    expect(notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(notify.mock.calls.map((c) => c[1]).sort()).toEqual(["p1", "p2"]);
    projects.emit({ projectId: "p1" });
    await vi.advanceTimersByTimeAsync(100);
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it("checks a run's projects only when the run has finished", async () => {
    const { runs, notify, projectsOfRun } = start();
    runs.emit({ kind: "run", runId: "r1", finishedAt: null });
    runs.emit({ kind: "step", runId: "r1", finishedAt: "2026-12-15T12:00:00Z" });
    await vi.advanceTimersByTimeAsync(200);
    expect(projectsOfRun).not.toHaveBeenCalled();
    runs.emit({ kind: "run", runId: "r1", finishedAt: "2026-12-15T12:00:00Z" });
    await vi.advanceTimersByTimeAsync(100);
    expect(notify.mock.calls.map((c) => c[1]).sort()).toEqual(["p1", "p2"]);
  });

  it("a failed lookup of a run's projects checks nothing and keeps listening", async () => {
    const projectsOfRun = vi.fn(async () => Promise.reject(new Error("db down")));
    const { runs, projects, notify } = start({ projectsOfRun });
    runs.emit({ kind: "run", runId: "r1", finishedAt: "2026-12-15T12:00:00Z" });
    await vi.advanceTimersByTimeAsync(200);
    expect(notify).not.toHaveBeenCalled();
    projects.emit({ projectId: "p3" });
    await vi.advanceTimersByTimeAsync(100);
    expect(notify).toHaveBeenCalledWith(db, "p3");
  });

  it("sweeps on its interval: the first looks back its set time, each next one from the last", async () => {
    const { sweep } = start();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sweep).toHaveBeenCalledTimes(2);
    const [first, second] = sweep.mock.calls.map((c) => c[1]);
    expect(first.since.getTime()).toBe(T0.getTime() - 10_000);
    expect(first.now?.getTime()).toBe(T0.getTime() + 1_000);
    expect(second.since.getTime()).toBe(first.now?.getTime());
    expect(second.now?.getTime()).toBe(T0.getTime() + 2_000);
  });

  it("stop unsubscribes, drops pending checks and ends the sweep", async () => {
    const { projects, runs, notify, sweep, stop } = start();
    projects.emit({ projectId: "p1" });
    stop();
    expect(projects.size).toBe(0);
    expect(runs.size).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(notify).not.toHaveBeenCalled();
    expect(sweep).not.toHaveBeenCalled();
  });
});

describe("sweepParkedDue", () => {
  beforeEach(() => setWorkflowEventSink(async () => undefined));
  afterEach(() => setWorkflowEventSink(null));

  it("reads every passed date in the window in batches, oldest first, so none is starved", async () => {
    const ids = ["a", "b", "c", "d", "e"];
    const findMany = vi.fn(async (args: { take: number; cursor?: { id: string }; skip?: number }) => {
      const from = args.cursor ? ids.indexOf(args.cursor.id) + (args.skip ?? 0) : 0;
      return ids.slice(from, from + args.take).map((id) => ({ id }));
    });
    const fake = { project: { findMany } } as unknown as WaitingDb;
    const notify = vi.fn(async (_db: WaitingDb, _id: string) => 1);
    const since = new Date("2026-12-15T11:55:00Z");
    expect(await sweepParkedDue(fake, { now: T0, since, batch: 2, notify })).toBe(5);
    expect(notify.mock.calls.map((c) => c[1])).toEqual(ids);
    expect(findMany).toHaveBeenCalledTimes(3);
    expect(findMany.mock.calls[0][0]).toMatchObject({
      where: { state: "parked", parkedUntil: { gt: since, lte: T0 } },
      orderBy: [{ parkedUntil: "asc" }, { id: "asc" }],
    });
  });

  it("does nothing while workflow events are off", async () => {
    setWorkflowEventSink(null);
    const findMany = vi.fn();
    const fake = { project: { findMany } } as unknown as WaitingDb;
    expect(await sweepParkedDue(fake, { since: T0 })).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });
});
