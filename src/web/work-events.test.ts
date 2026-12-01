import { describe, expect, it, vi } from "vitest";
import { coalescedChecks } from "./work-events.js";

/** A check whose answers the test releases one by one. */
function slowCheck(answer: (batch: string[]) => boolean) {
  const calls: { batch: string[]; release: () => void }[] = [];
  const check = vi.fn(
    (batch: string[]) =>
      new Promise<boolean>((resolve) => {
        calls.push({ batch, release: () => resolve(answer(batch)) });
      }),
  );
  return { check, calls };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("coalescedChecks", () => {
  it("a burst of 20 run events starts at most 2 checks: one, then one re-check of everything that came meanwhile", async () => {
    const { check, calls } = slowCheck(() => false);
    const onYes = vi.fn();
    const consider = coalescedChecks({ check, key: (t: string) => t, skip: () => false, onYes });
    for (let i = 0; i < 20; i++) consider(`run-${i}`);
    expect(check).toHaveBeenCalledTimes(1);
    calls[0].release();
    await flush();
    expect(check).toHaveBeenCalledTimes(2);
    // The re-check covers every event that arrived while the first ran, once each.
    expect(calls[1].batch).toEqual(Array.from({ length: 19 }, (_, i) => `run-${i + 1}`));
    calls[1].release();
    await flush();
    expect(check).toHaveBeenCalledTimes(2);
    expect(onYes).not.toHaveBeenCalled();
  });

  it("repeated events for one target while a check runs re-check it once", async () => {
    const { check, calls } = slowCheck(() => false);
    const consider = coalescedChecks({ check, key: (t: string) => t, skip: () => false, onYes: () => undefined });
    for (let i = 0; i < 20; i++) consider("run-1");
    calls[0].release();
    await flush();
    expect(calls[1].batch).toEqual(["run-1"]);
  });

  it("an event that arrived during a check that said no is not lost: its re-check says yes", async () => {
    const { check, calls } = slowCheck((batch) => batch.includes("readable"));
    const onYes = vi.fn();
    const consider = coalescedChecks({ check, key: (t: string) => t, skip: () => false, onYes });
    consider("hidden");
    consider("readable");
    calls[0].release();
    await flush();
    calls[1].release();
    await flush();
    expect(onYes).toHaveBeenCalledTimes(1);
  });

  it("a yes covers the events that came meanwhile; skip() (a changed already due) starts no check", async () => {
    const { check, calls } = slowCheck(() => true);
    let due = false;
    const consider = coalescedChecks({
      check,
      key: (t: string) => t,
      skip: () => due,
      onYes: () => {
        due = true;
      },
    });
    consider("a");
    consider("b");
    calls[0].release();
    await flush();
    expect(check).toHaveBeenCalledTimes(1);
    consider("c");
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("a check that throws counts as no and the loop goes on", async () => {
    const check = vi.fn(async () => {
      throw new Error("db down");
    });
    const consider = coalescedChecks({ check, key: (t: string) => t, skip: () => false, onYes: () => undefined });
    consider("a");
    await flush();
    consider("b");
    await flush();
    expect(check).toHaveBeenCalledTimes(2);
  });
});
