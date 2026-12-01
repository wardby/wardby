import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BLOCK_DRAIN_BUDGET_MS, BLOCK_DRAIN_INTERVAL_MS, startBlockDrainLoop } from "./block-writer.js";

describe("startBlockDrainLoop", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("drains every BLOCK_DRAIN_INTERVAL_MS (30 s), only while this process is the leader", async () => {
    let leader = false;
    const drain = vi.fn(async () => 0);
    const loop = startBlockDrainLoop({ isLeader: () => leader, drain });
    await vi.advanceTimersByTimeAsync(BLOCK_DRAIN_INTERVAL_MS);
    expect(BLOCK_DRAIN_INTERVAL_MS).toBe(30_000);
    expect(drain).not.toHaveBeenCalled();
    leader = true;
    await vi.advanceTimersByTimeAsync(BLOCK_DRAIN_INTERVAL_MS);
    expect(drain).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(BLOCK_DRAIN_INTERVAL_MS);
    expect(drain).toHaveBeenCalledTimes(2);
    await loop.stop();
    await vi.advanceTimersByTimeAsync(BLOCK_DRAIN_INTERVAL_MS * 4);
    expect(drain).toHaveBeenCalledTimes(2);
  });

  it("never starts a second drain while one is still running, even after the interval abandons it", async () => {
    let finish: (n: number) => void = () => undefined;
    const drain = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          finish = resolve;
        }),
    );
    const loop = startBlockDrainLoop({ isLeader: () => true, drain });
    await vi.advanceTimersByTimeAsync(BLOCK_DRAIN_INTERVAL_MS);
    expect(drain).toHaveBeenCalledTimes(1);
    // Far past the drain's 60 s budget and the interval's timeout: the hung drain still blocks the next one.
    await vi.advanceTimersByTimeAsync(BLOCK_DRAIN_BUDGET_MS * 5);
    expect(drain).toHaveBeenCalledTimes(1);
    finish(0);
    await vi.advanceTimersByTimeAsync(BLOCK_DRAIN_INTERVAL_MS);
    expect(drain).toHaveBeenCalledTimes(2);
    finish(0);
    await loop.stop();
  });

  it("a drain that throws does not stop the loop", async () => {
    const drain = vi.fn(async () => {
      throw new Error("boom");
    });
    const loop = startBlockDrainLoop({ isLeader: () => true, drain });
    await vi.advanceTimersByTimeAsync(BLOCK_DRAIN_INTERVAL_MS * 2);
    expect(drain).toHaveBeenCalledTimes(2);
    await loop.stop();
  });
});
