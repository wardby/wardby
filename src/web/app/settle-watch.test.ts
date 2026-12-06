import { describe, expect, it } from "vitest";
import { reviewInFlux } from "./settle-watch.js";

const job = (outcome: string | null, decision: string | null = null) => ({
  at: new Date(),
  eventId: "e",
  outcome,
  routerName: "feature-router",
  started: [],
  waitingFor: [],
  decision,
});
const review = (jobs: ReturnType<typeof job>[], lastVerdict: object | null = null) =>
  ({ routing: { jobs, lastVerdict } }) as unknown as Parameters<typeof reviewInFlux>[0];

describe("reviewInFlux (#721 R7-8)", () => {
  it("a router about to run, being started, queued or deciding is in flux", () => {
    expect(reviewInFlux(review([], { settling: true, mine: true }))).toBe(true);
    expect(reviewInFlux(review([job(null)]))).toBe(true);
    expect(reviewInFlux(review([job("settling")]))).toBe(true);
    expect(reviewInFlux(review([job("started", "feature-router is deciding what starts next…")]))).toBe(true);
  });
  it("a decision made, a refusal, or no routing is settled", () => {
    expect(
      reviewInFlux(review([job("started", "Moved on: critic is writing the Critique (feature-router decided).")])),
    ).toBe(false);
    expect(reviewInFlux(review([job("awaiting_verdicts")]))).toBe(false);
    expect(reviewInFlux(review([], { settling: false, mine: true, started: true }))).toBe(false);
    expect(reviewInFlux({ routing: undefined } as unknown as Parameters<typeof reviewInFlux>[0])).toBe(false);
  });
});
