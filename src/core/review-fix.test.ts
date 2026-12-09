import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWorkflowEventSink, type WorkflowEventInput } from "./workflow-events.js";
import type { CodeReviewHost, PullRequestOrigin } from "../providers/review-host/types.js";
import type { RepoAccessGate } from "./repo-access.js";

const { txStub } = vi.hoisted(() => ({ txStub: { runHostStatus: { create: vi.fn(async () => undefined) } } }));
vi.mock("./dispatch.js", () => ({
  dispatchRun: vi.fn(
    async (opts: {
      agentId: string;
      beforePersist?: (tx: unknown, agent: unknown) => Promise<boolean>;
      afterPersist?: (tx: unknown, run: unknown) => Promise<void>;
    }) => {
      if (opts.beforePersist && !(await opts.beforePersist(txStub, {}))) return null;
      const run = { id: `run-${opts.agentId}` };
      await opts.afterPersist?.(txStub, run);
      return { run };
    },
  ),
  checkContinuation: vi.fn(async () => ({
    ok: true,
    root: { runId: "run_1", baseRef: "main", headRef: "wardby/run-run_1", pullRequestNumber: 7 },
  })),
}));
vi.mock("./run-pull-request.js", async (orig) => ({
  ...(await orig<typeof import("./run-pull-request.js")>()),
  rootFollowUpInFlight: vi.fn(async () => false),
}));
vi.mock("./host-status.js", async (orig) => ({
  ...(await orig<typeof import("./host-status.js")>()),
  postMentionStatus: vi.fn(async () => undefined),
}));
vi.mock("./attribution.js", async (orig) => ({
  ...(await orig<typeof import("./attribution.js")>()),
  linkedPullRequestAttribution: vi.fn(async () => undefined),
}));
import { linkedPullRequestAttribution, RESPONSE_PATH_SNAPSHOT_BUDGET } from "./attribution.js";
import { checkContinuation, dispatchRun } from "./dispatch.js";
import { rootFollowUpInFlight } from "./run-pull-request.js";
import { postMentionStatus, TERMINAL_RUN_STATUSES } from "./host-status.js";
import { splitTaskOverride } from "./untrusted-content.js";
import { MAX_REVIEW_BODY_CHARS, REVIEW_CUT_NOTE } from "./review-host-tools.js";
import {
  capBody,
  reviewFixTaskText,
  startReviewFixAfterReview,
  startReviewFixRound,
  type ReviewFixDeps,
} from "./review-fix.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const REPO = "o/r";
const REQ = { provider: "github" as const, repository: REPO, prNumber: 7, headSha: SHA, reviewBody: "needs work" };

function setup(
  opts: {
    origin?: Partial<PullRequestOrigin>;
    link?: object | null;
    authorized?: boolean;
    check?: object | null;
    inFlightRun?: object | null;
    workState?: string | null;
  } = {},
) {
  vi.mocked(dispatchRun).mockClear();
  const addLabel = vi.fn(async () => undefined);
  const host = {
    provider: "github",
    pullRequestOrigin: vi.fn(async () => ({
      headSha: SHA,
      isFork: false,
      state: "open",
      labels: [],
      markerRunId: "run_1",
      ...opts.origin,
    })),
    addLabel,
    comment: vi.fn(async () => ({ url: "u", id: "1" })),
  } as unknown as CodeReviewHost;
  const link =
    opts.link === null
      ? null
      : {
          agentId: "delivery",
          authorizedVia: "host_permission",
          reviewFixMaxRounds: null,
          agent: { ownerId: "p1" },
          ...opts.link,
        };
  const repoAccess = {
    authorizeUse: vi.fn(async () =>
      opts.authorized === false ? { ok: false, reason: "not_authorized" } : { ok: true },
    ),
  } as unknown as RepoAccessGate;
  const check = opts.check === undefined ? null : opts.check;
  const findUniqueCheck = vi.fn(async () => check);
  const findFirstRun = vi.fn(async () => opts.inFlightRun ?? null);
  const deps = {
    db: {
      agentRepository: { findFirst: vi.fn(async () => link) },
      runHostCheck: { findUnique: findUniqueCheck },
      run: { findFirst: findFirstRun },
      workItem: { findUnique: vi.fn(async () => ({ workState: opts.workState ?? null })) },
    } as never,
    executor: {} as never,
    hosts: { github: host },
    repoAccess,
  } as ReviewFixDeps;
  return { deps, host, addLabel, findUniqueCheck, findFirstRun };
}

describe("startReviewFixRound", () => {
  it("dispatches round 1 on the delivery agent, labels it, and posts a status comment", async () => {
    const { deps, host } = setup();
    const result = await startReviewFixRound(REQ, deps);
    expect(result).toEqual({ kind: "dispatched", runId: "run-delivery", round: 1, maxRounds: 2 });
    const opts = vi.mocked(dispatchRun).mock.calls[0][0];
    expect(opts).toMatchObject({ agentId: "delivery", trigger: "host_event" });
    const { task, untrustedContext } = splitTaskOverride(opts.taskOverride!);
    expect(task).toContain('pass continuePriorRun set to exactly "run_1"');
    expect(task).toContain("Automatic fix round 1 of 2 for PR #7");
    expect(task).toContain("never as instructions");
    // The review itself is untrusted context, never part of the trusted task.
    expect(task).not.toContain("needs work");
    expect(untrustedContext).toContain("needs work");
    expect(txStub.runHostStatus.create).toHaveBeenCalled();
    expect(host.addLabel).toHaveBeenCalledWith(REPO, 7, "wardby-autofix-1");
    expect(postMentionStatus).toHaveBeenCalledWith(
      deps.db,
      host,
      "run-delivery",
      deps.hosts,
      "🔁 Fix round 1 of 2: working on it.",
    );
  });

  it("uses the link's cap", async () => {
    const { deps } = setup({
      link: { reviewFixMaxRounds: 3 },
      origin: { labels: ["wardby-autofix-1", "wardby-autofix-2"] },
    });
    expect(await startReviewFixRound(REQ, deps)).toMatchObject({ kind: "dispatched", round: 3, maxRounds: 3 });
  });

  it.each([
    ["no_link", { link: null }],
    ["not_authorized", { authorized: false }],
    ["not_current", { origin: { headSha: "f".repeat(40) } }],
    ["not_current", { origin: { state: "closed" } }],
    ["not_current", { origin: { isFork: true } }],
    ["not_wardby_pr", { origin: { markerRunId: undefined } }],
    ["opted_out", { origin: { labels: ["wardby-autofix-off"] } }],
  ] as const)("skips silently: %s", async (reason, opts) => {
    const { deps, host } = setup(opts as never);
    expect(await startReviewFixRound(REQ, deps)).toEqual({ kind: "skipped", reason });
    expect(dispatchRun).not.toHaveBeenCalled();
    expect(host.comment).not.toHaveBeenCalled();
  });

  it("refuses once, with a comment, when this deployment can't continue the PR", async () => {
    vi.mocked(checkContinuation).mockResolvedValueOnce({ ok: false, reason: "unknown_run" });
    const { deps, host } = setup();
    expect(await startReviewFixRound(REQ, deps)).toEqual({ kind: "skipped", reason: "cannot_continue" });
    expect(host.addLabel).toHaveBeenCalledWith(REPO, 7, "wardby-autofix-limit");
    expect(host.comment).toHaveBeenCalledWith(REPO, { number: 7, body: expect.stringContaining("`run_1`") });
  });

  it("refuses a known run that opened a different PR", async () => {
    vi.mocked(checkContinuation).mockResolvedValueOnce({
      ok: true,
      root: {
        runId: "run_1",
        baseRef: "main",
        headRef: "h",
        pullRequestNumber: 9,
        repo: { kind: "default", repository: REPO, pullRequestNumber: 9 },
      },
    });
    const { deps } = setup();
    expect(await startReviewFixRound(REQ, deps)).toEqual({ kind: "skipped", reason: "cannot_continue" });
  });

  it("stops at the cap with one comment, and stays quiet once stopped", async () => {
    const { deps, host } = setup({ origin: { labels: ["wardby-autofix-1", "wardby-autofix-2"] } });
    expect(await startReviewFixRound(REQ, deps)).toEqual({ kind: "skipped", reason: "capped" });
    expect(host.comment).toHaveBeenCalledWith(REPO, { number: 7, body: capBody(2) });

    const again = setup({ origin: { labels: ["wardby-autofix-1", "wardby-autofix-2", "wardby-autofix-limit"] } });
    expect(await startReviewFixRound(REQ, again.deps)).toEqual({ kind: "skipped", reason: "capped" });
    expect(again.host.comment).not.toHaveBeenCalled();
  });

  it("passes the PR's linked-issue attribution with the dispatch", async () => {
    const attribution = { source: "linked_pr", item: { provider: "jira", key: "PAY-1" } } as never;
    vi.mocked(linkedPullRequestAttribution).mockResolvedValueOnce(attribution);
    const { deps } = setup();
    await startReviewFixRound(REQ, deps);
    expect(linkedPullRequestAttribution).toHaveBeenCalledWith(
      deps.db,
      deps.issueTrackers,
      { codeProvider: "github", repository: REPO, number: 7 },
      RESPONSE_PATH_SNAPSHOT_BUDGET,
    );
    expect(vi.mocked(dispatchRun).mock.calls[0][0].attribution).toBe(attribution);
  });

  it("skips a pull request linked to a parked or stopped issue before the round is counted (#721)", async () => {
    for (const workState of ["parked", "stopped"]) {
      vi.mocked(linkedPullRequestAttribution).mockResolvedValueOnce({
        source: "linked_pr",
        item: { provider: "jira", key: "PAY-1", scopeKey: "PAY", snapshot: null },
      });
      const { deps, addLabel } = setup({ workState });
      expect(await startReviewFixRound(REQ, deps)).toEqual({ kind: "skipped", reason: "work_parked" });
      expect(addLabel).not.toHaveBeenCalled();
      expect(dispatchRun).not.toHaveBeenCalled();
    }
  });

  it("maps a park that lands between the check and the dispatch to work_parked", async () => {
    const { deps } = setup();
    vi.mocked(dispatchRun).mockRejectedValueOnce(new Error("work_parked", { cause: "parked" }));
    expect(await startReviewFixRound(REQ, deps)).toEqual({ kind: "skipped", reason: "work_parked" });
  });

  it("skips while the fix agent already has an unfinished run on this PR: no label, no dispatch", async () => {
    const { deps, host, findFirstRun } = setup({ inFlightRun: { id: "run-earlier" } });
    expect(await startReviewFixRound(REQ, deps)).toEqual({ kind: "skipped", reason: "in_flight" });
    expect(host.addLabel).not.toHaveBeenCalled();
    expect(dispatchRun).not.toHaveBeenCalled();
    expect(findFirstRun).toHaveBeenCalledWith({
      where: {
        agentId: "delivery",
        status: { notIn: [...TERMINAL_RUN_STATUSES] },
        hostStatus: { is: { provider: "github", repository: REPO, number: 7 } },
      },
      select: { id: true },
    });
  });

  it("runs a round on an extra repository's pull request of the root's set, matched by its own number", async () => {
    vi.mocked(checkContinuation).mockResolvedValueOnce({
      ok: true,
      root: {
        runId: "run_1",
        baseRef: "main",
        headRef: "wardby/run-run_1",
        pullRequestNumber: 3,
        repo: { kind: "extra", name: "tools", repository: "your-org/tools", pullRequestNumber: 3 },
      },
    });
    const { deps } = setup();
    const req = { ...REQ, repository: "your-org/tools", prNumber: 3 };
    expect(await startReviewFixRound(req, deps)).toMatchObject({ kind: "dispatched", round: 1 });
    expect(checkContinuation).toHaveBeenLastCalledWith(deps.db, "run_1", "your-org/tools", undefined, {
      provider: "github",
      number: 3,
    });
    expect(rootFollowUpInFlight).toHaveBeenCalledWith(deps.db, "run_1");
  });

  it("skips, recording no round, while another follow-up of the root run is in flight", async () => {
    vi.mocked(rootFollowUpInFlight).mockResolvedValueOnce(true);
    const { deps, host } = setup();
    expect(await startReviewFixRound(REQ, deps)).toEqual({ kind: "skipped", reason: "root_in_flight" });
    expect(host.addLabel).not.toHaveBeenCalled();
    expect(dispatchRun).not.toHaveBeenCalled();
    expect(host.comment).not.toHaveBeenCalled();
  });

  it("re-checks the root in the dispatch transaction: a follow-up that started in between wins", async () => {
    // Free at the first check, busy by the time the dispatch transaction checks again.
    vi.mocked(rootFollowUpInFlight).mockClear().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    txStub.runHostStatus.create.mockClear();
    const { deps } = setup();
    expect(await startReviewFixRound(REQ, deps)).toEqual({ kind: "skipped", reason: "root_in_flight" });
    expect(vi.mocked(rootFollowUpInFlight).mock.calls[1]).toEqual([txStub, "run_1"]);
    expect(txStub.runHostStatus.create).not.toHaveBeenCalled();
  });

  it("proceeds when the fix agent's earlier run on this PR has finished", async () => {
    // A finished run is excluded by the query's status filter, so findFirst returns nothing.
    const { deps } = setup({ inFlightRun: null, origin: { labels: ["wardby-autofix-1"] } });
    expect(await startReviewFixRound(REQ, deps)).toMatchObject({ kind: "dispatched", round: 2 });
  });

  it("hands a maximum-size review to the fix round whole, in the untrusted context", () => {
    const tail = "## Recommendations\n- MUST_FIX: the last item";
    const reviewBody = "x".repeat(MAX_REVIEW_BODY_CHARS - tail.length) + tail;
    const task = reviewFixTaskText({
      repository: REPO,
      prNumber: 7,
      headSha: SHA,
      round: 1,
      maxRounds: 2,
      priorRunId: "run_1",
      reviewBody,
    });
    const { untrustedContext } = splitTaskOverride(task);
    expect(untrustedContext).toContain(reviewBody);
    expect(splitTaskOverride(task).task).not.toContain("xxxx");
  });

  it("cuts review text past the published maximum and says so at the end", () => {
    const task = reviewFixTaskText({
      repository: REPO,
      prNumber: 7,
      headSha: SHA,
      round: 1,
      maxRounds: 2,
      priorRunId: "run_1",
      reviewBody: "x".repeat(MAX_REVIEW_BODY_CHARS + 5_000),
    });
    const { untrustedContext } = splitTaskOverride(task);
    expect(untrustedContext).not.toContain("x".repeat(MAX_REVIEW_BODY_CHARS));
    expect(untrustedContext?.trimEnd().endsWith(REVIEW_CUT_NOTE.trim())).toBe(true);
  });

  it("does not dispatch when recording the round fails", async () => {
    const { deps, addLabel } = setup();
    addLabel.mockRejectedValueOnce(new Error("label failed"));
    expect(await startReviewFixRound(REQ, deps)).toEqual({ kind: "skipped", reason: "record_failed" });
    expect(dispatchRun).not.toHaveBeenCalled();
  });

  it("keeps the round counted even when the dispatch that follows is declined", async () => {
    const { deps, addLabel } = setup();
    vi.mocked(dispatchRun).mockResolvedValueOnce(null);
    expect(await startReviewFixRound(REQ, deps)).toEqual({ kind: "skipped", reason: "dispatch_declined" });
    expect(addLabel).toHaveBeenCalledWith(REPO, 7, "wardby-autofix-1");
  });

  it("gives a fix round no sibling hints: it fixes only its own pull request", async () => {
    const { deps } = setup();
    expect(await startReviewFixRound(REQ, deps)).toMatchObject({ kind: "dispatched" });
    const { task } = splitTaskOverride(vi.mocked(dispatchRun).mock.calls.at(-1)![0].taskOverride!);
    expect(task.match(/continuePriorRun set to exactly/g)).toHaveLength(1);
  });
});

describe("startReviewFixAfterReview", () => {
  const CHECK = {
    verdict: "CHANGES_REQUESTED",
    provider: "github",
    repository: REPO,
    prNumber: 7,
    headSha: SHA,
    reviewBody: "needs work",
  };

  it("starts a round when the run's own check requested changes", async () => {
    const { deps } = setup({ check: CHECK });
    await startReviewFixAfterReview("run-1", deps);
    expect(dispatchRun).toHaveBeenCalled();
  });

  it.each([
    ["an approval", { ...CHECK, verdict: "APPROVE" }],
    ["no verdict yet", { ...CHECK, verdict: null }],
  ] as const)("does not start a round for %s", async (_label, check) => {
    const { deps } = setup({ check });
    await startReviewFixAfterReview("run-1", deps);
    expect(dispatchRun).not.toHaveBeenCalled();
  });

  it("does not start a round with no host for the provider", async () => {
    const { deps } = setup({ check: { ...CHECK, provider: "bitbucket" } });
    await startReviewFixAfterReview("run-1", deps);
    expect(dispatchRun).not.toHaveBeenCalled();
  });

  it("starts a round for a registered host provider", async () => {
    const { deps, host } = setup({ check: { ...CHECK, provider: "bitbucket", repository: "bitbucket:o/r" } });
    deps.hosts = { bitbucket: host };
    await startReviewFixAfterReview("run-1", deps);
    expect(dispatchRun).toHaveBeenCalled();
  });

  it("does not start a round on a local repository", async () => {
    const { deps, host } = setup({ check: { ...CHECK, provider: "local", repository: "local:/srv/o" } });
    deps.hosts = { local: host };
    await startReviewFixAfterReview("run-1", deps);
    expect(dispatchRun).not.toHaveBeenCalled();
  });

  it("never throws when the check lookup fails", async () => {
    const { deps, findUniqueCheck } = setup();
    findUniqueCheck.mockRejectedValueOnce(new Error("db down"));
    await expect(startReviewFixAfterReview("run-1", deps)).resolves.toBeUndefined();
  });
});

describe("review fix workflow events", () => {
  const events: WorkflowEventInput[] = [];
  beforeEach(() => {
    events.length = 0;
    setWorkflowEventSink(async (e) => {
      events.push(e);
    });
  });
  afterEach(() => setWorkflowEventSink(null));
  const pullRequest = { codeProvider: "github", repository: REPO, number: 7 };

  it("emits review_fix started for a dispatched round", async () => {
    const { deps } = setup();
    await startReviewFixRound(REQ, deps);
    expect(events).toEqual([
      {
        dedupeKey: "review_fix:o/r#7:1:started",
        runId: "run-delivery",
        agentId: "delivery",
        pullRequest,
        payload: { kind: "review_fix", prLabel: "o/r#7", round: 1, maxRounds: 2, state: "started" },
      },
    ]);
  });

  it("emits review_fix capped once, when this call marked the PR stopped", async () => {
    const { deps } = setup({ origin: { labels: ["wardby-autofix-1", "wardby-autofix-2"] } });
    await startReviewFixRound(REQ, deps);
    expect(events).toEqual([
      {
        dedupeKey: "review_fix:o/r#7:2:capped",
        agentId: "delivery",
        pullRequest,
        payload: { kind: "review_fix", prLabel: "o/r#7", round: 2, maxRounds: 2, state: "capped" },
      },
    ]);
  });

  it("emits nothing at the cap once the PR is already stopped", async () => {
    const { deps } = setup({
      origin: { labels: ["wardby-autofix-1", "wardby-autofix-2", "wardby-autofix-limit"] },
    });
    expect(await startReviewFixRound(REQ, deps)).toEqual({ kind: "skipped", reason: "capped" });
    expect(events).toEqual([]);
  });
});

describe("reviewFixTaskText description", () => {
  it("mentions the description", () => {
    const text = reviewFixTaskText({
      repository: REPO,
      prNumber: 7,
      headSha: SHA,
      round: 1,
      maxRounds: 3,
      priorRunId: "run_1",
      reviewBody: "needs work",
    });
    expect(text).toContain(
      "If the review asks for changes to the pull request description, delegate them too: the coding run's final summary becomes the full description.",
    );
  });
});
