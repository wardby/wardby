// @vitest-environment jsdom
/**
 * The review panel's answer to a verdict change (#721 R6-5): once the run that reads this version has started, no
 * "starts in about a minute" and no "You can change this until…", only the one-sentence answer; in time, the answer
 * beside the usual lead.
 */
import { describe, expect, it, vi } from "vitest";
import type { Api, ReviewPayload } from "./api.js";
import { ReviewPanel, type ReviewHost } from "./review-ui.js";

const router = { id: "a1", name: "frank-router" };
const base: ReviewPayload = {
  state: "changes_requested",
  currentVersion: 1,
  progress: { approved: 0, total: 1 },
  reviewers: [
    {
      id: "r1",
      kind: "member",
      name: "Frankie",
      verdict: "changes_requested",
      versionNumber: 1,
      note: "Holding this back",
      current: true,
      me: true,
    },
  ],
  finalApprover: null,
  forced: null,
  set: { id: "s1", gate: false, gateKind: null, gateTier: null },
  // The change's own job waits out its minute: the stale signal the panel used to read as "not started yet".
  routing: { router, jobs: [], lastVerdict: { settling: true, mine: true } },
  writtenFrom: { title: "Critique", owner: "Frank Owner", agent: "frank-critic" },
  events: [],
  can: { submit: false, review: true, force: false, reopen: false, archive: false, unarchive: false },
};

function mount(over: Partial<ReviewPayload>) {
  document.body.replaceChildren();
  const banner = document.createElement("div");
  const panel = document.createElement("div");
  document.body.append(banner, panel);
  const host: ReviewHost = {
    api: { review: vi.fn() } as unknown as Api,
    banner,
    panel,
    showReviewTab: vi.fn(),
    showChanges: vi.fn(),
    loadLatest: vi.fn(() => Promise.resolve()),
    onLock: vi.fn(),
    onState: vi.fn(),
  };
  new ReviewPanel(host, { ...base, ...over }, 1);
  return panel;
}

describe("ReviewPanel: a verdict change answered in one sentence (#721 R6-5)", () => {
  it("too late: the answer names what goes on hold and for whom; no 'about a minute', no 'until'", () => {
    const panel = mount({ myChange: { to: "changes_requested", late: true, heldFor: null } });
    expect(panel.querySelector(".rv-change-answer")?.textContent).toBe(
      "Too late for the run already started: Critique was started from v1 without your change. Once it's in review it goes on hold for Frank Owner, who will see your change.",
    );
    expect(panel.querySelector(".rv-change-until")).toBeNull();
    const card = panel.querySelector(".rv-card")?.textContent ?? "";
    expect(card).not.toContain("starts in about a minute");
    expect(card).not.toContain("You can change this until");
  });

  it("too late and already held: the hold's owner", () => {
    const panel = mount({ myChange: { to: "changes_requested", late: true, heldFor: "Frank Owner" } });
    expect(panel.querySelector(".rv-change-answer")?.textContent).toBe(
      "Too late for the run already started. Critique is on hold for Frank Owner, who will see your change.",
    );
  });

  it("in time: a request for changes sends it back (#721 R8-5), and the window still open says so", () => {
    const panel = mount({ myChange: { to: "changes_requested", late: false, heldFor: null }, writtenFrom: null });
    expect(panel.querySelector(".rv-change-answer")?.textContent).toBe(
      "Sent back: the author is asked for a new version.",
    );
    expect(panel.querySelector(".rv-change-until")?.textContent).toBe(
      "You can change this until the next stage starts.",
    );
  });

  it("in time, but the router has started since: no stale 'In time' beside the late line (#721 R7-2)", () => {
    const panel = mount({
      myChange: { to: "changes_requested", late: false, heldFor: null },
      writtenFrom: null,
      routing: { router, jobs: [], lastVerdict: { settling: false, mine: true, started: true } },
    });
    expect(panel.textContent).not.toContain("In time");
  });

  it("a stage carried forward offers no verdict buttons (#721 R7-2)", () => {
    const panel = mount({ state: "replaced", myChange: null, writtenFrom: null });
    const buttons = [...panel.querySelectorAll("button")].map((b) => b.textContent ?? "");
    expect(buttons.some((t) => /^(?:Approve|Request changes)/u.test(t))).toBe(false);
  });

  it("no change: no answer", () => {
    const panel = mount({ myChange: null, writtenFrom: null });
    expect(panel.querySelector(".rv-change-answer")).toBeNull();
  });
});

describe("ReviewPanel: the lock banner carries Request changes (#721 R6-6)", () => {
  it("a reviewer whose Request changes unlocks it: the banner's button opens the Review tab's step", () => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    const lockBanner = document.createElement("div");
    document.body.append(lockBanner, banner, panel);
    const host: ReviewHost = {
      api: { review: vi.fn() } as unknown as Api,
      banner,
      panel,
      lockBanner,
      showReviewTab: vi.fn(),
      showChanges: vi.fn(),
      loadLatest: vi.fn(() => Promise.resolve()),
      onLock: vi.fn(),
      onState: vi.fn(),
    };
    new ReviewPanel(
      host,
      {
        ...base,
        state: "approved",
        reviewers: [{ ...base.reviewers[0], verdict: "approved", note: "Looks good" }],
        myChange: null,
        writtenFrom: null,
        // Past the settle minute (its router started): locked, not the change window (#721 R15 2.2).
        routing: { ...base.routing!, lastVerdict: { settling: false, mine: true } },
      },
      1,
    );
    expect(lockBanner.textContent).toBe(
      "Done · Accepted (v1) and locked. Request changes to unlock it, or ask someone who can edit it to reopen it.",
    );
    const button = [...lockBanner.querySelectorAll("button")].find((b) => b.textContent === "Request changes")!;
    button.click();
    expect(host.showReviewTab).toHaveBeenCalled();
    const step = panel.querySelector<HTMLTextAreaElement>(".rv-changes textarea");
    expect(step).not.toBeNull();
    // Never the saved approval note as the reason.
    expect(step!.value).toBe("");
  });
});

describe("ReviewPanel: the next stage written from another version (#721 R6-3)", () => {
  it("a reviewer asked about v2 while the Critique is written from v1 is told which counts", () => {
    const panel = mount({
      state: "in_review",
      currentVersion: 2,
      reviewers: [{ ...base.reviewers[0], verdict: "none", versionNumber: null, current: false, note: null }],
      routing: { router, jobs: [] },
      myChange: null,
      stageFrom: { title: null, agent: "frank-critic", owner: null, from: 1, status: "writing" },
    });
    expect(panel.querySelector(".rv-stage-from")?.textContent).toBe(
      "frank-critic is writing the next stage from v1, not this v2: it does not wait for your review. Once it's in review it goes on hold for its owner, who decides whether it is rewritten from v2.",
    );
  });
});
