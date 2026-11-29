import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CodingTaskInput } from "../coding/protocol.js";
import { deriveTunnelToken } from "../coding/tunnel-token.js";
import { safeOutputIssues, safeWorkerErrorCode } from "./errors.js";
import {
  boundedTaskPrompt,
  finishBudgetExhausted,
  finishWorkerRun,
  parseAgentOutput,
  prepareWorkerRun,
  type RunFrameOptions,
} from "./run-frame.js";
import type { ResultBundleModule } from "./types.js";

const input: CodingTaskInput = {
  schemaVersion: 1,
  runId: "run_frame",
  repository: "openai/example",
  baseRef: "main",
  headRef: "wardby/run-run_frame",
  task: "Add hello.txt",
  model: "google-ai-studio.gemini-4-neon",
  budgetUsd: 1,
  deadlineAt: "2099-01-01T00:00:00.000Z",
};
const valid = {
  schemaVersion: 1,
  runId: "run_frame",
  outcome: "changes_ready",
  summary: "Added hello.txt",
  tag: null,
  commitType: "feat",
  commitScope: null,
  commitTitle: "add hello.txt",
  pullRequest: null,
  tests: [],
};

const roots: string[] = [];
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

async function options(extra: Partial<RunFrameOptions> = {}): Promise<RunFrameOptions> {
  const root = await mkdtemp(join(tmpdir(), "wardby-run-frame-"));
  roots.push(root);
  return {
    input,
    workspace: root,
    planRoot: join(root, "plan"),
    proxyBaseUrl: "http://wardby-proxy:8787",
    capability: "rrp_0123456789abcdefFAKE",
    signal: new AbortController().signal,
    ...extra,
  };
}

describe("run frame", () => {
  it("keeps the Codex prompt wording the scripted model and wardby-sim read", () => {
    expect(boundedTaskPrompt("Do it", "run_1", "note")).toBe(
      "Complete this software-engineering task in the current workspace.\n\nTask:\nDo it\n\nnote\n\nThe final JSON runId must be run_1.",
    );
  });

  it("prepares the agent environment: shims first on PATH, workspace TMPDIR, registry config, no capability", async () => {
    const o = await options();
    const run = await prepareWorkerRun(o);
    expect(run.agentEnvironment.PATH.startsWith("/opt/wardby/bin:")).toBe(true);
    expect(run.agentEnvironment.TMPDIR).toBe(`${o.workspace}/.cache/tmp`);
    expect(JSON.stringify(run.agentEnvironment)).not.toContain(o.capability);
    expect(run.note).toContain("wardby-packages");
    expect(run.dependencyCache).toBeUndefined();
  });

  it("parses a valid answer and refuses an invalid one or another run's", () => {
    expect(parseAgentOutput(JSON.stringify(valid), "run_frame").outcome).toBe("changes_ready");
    const invalid = (() => {
      try {
        parseAgentOutput(JSON.stringify({ ...valid, tests: "none" }), "run_frame");
      } catch (error) {
        return error;
      }
    })();
    expect(safeWorkerErrorCode(invalid)).toBe("coding_output_invalid");
    expect(safeOutputIssues(invalid)).toEqual(["tests:invalid_type"]);
    expect(() => parseAgentOutput(JSON.stringify({ ...valid, runId: "other" }), "run_frame")).toThrow(
      "coding_output_run_mismatch",
    );
  });

  it("finishes with the completed progress event and the dependency cache report", async () => {
    const onProgress = vi.fn();
    const o = await options({ onProgress });
    const run = await prepareWorkerRun(o);
    const output = await finishWorkerRun(
      o,
      { ...run, dependencyCache: { projects: [], reason: "timeout" } },
      parseAgentOutput(JSON.stringify(valid), "run_frame"),
    );
    expect(output).toMatchObject({ outcome: "changes_ready", dependencyCache: { projects: [], reason: "timeout" } });
    expect(onProgress).toHaveBeenLastCalledWith({
      schemaVersion: 1,
      runId: "run_frame",
      type: "completed",
      outcome: "changes_ready",
    });
  });

  it("finishes a budget stop with the shared summary and keeps the work", async () => {
    const o = await options();
    const output = await finishBudgetExhausted(o, await prepareWorkerRun(o));
    expect(output).toEqual({
      schemaVersion: 1,
      runId: "run_frame",
      outcome: "budget_exhausted",
      summary: "The coding budget was exhausted before the task could complete.",
      tests: [],
    });
  });

  it("writes no file that holds the capability", async () => {
    const o = await options();
    await prepareWorkerRun(o);
    const { readdir } = await import("node:fs/promises");
    for (const entry of await readdir(join(o.workspace, ".cache"), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      expect(await readFile(join(entry.parentPath, entry.name), "utf8")).not.toContain(o.capability);
    }
  });
});

const SHA = "a".repeat(40);
const history = { repositories: [{ path: "/workspace", baseCommit: SHA, excludeCommits: [] }] };

/** A result-bundle module that records what it bundled; `git: false` is an image without git. */
function fakeBundles(behaviour: { git?: boolean; fail?: Error } = {}) {
  const bundled: string[] = [];
  const module = {
    gitAvailable: async () => behaviour.git ?? true,
    resolveHistoryPath: (path: string, roots: { workspace: string; reposRoot: string }) =>
      path === "/workspace" ? roots.workspace : null,
    createResultBundle: async (o: { repoPath: string }) => {
      if (behaviour.fail) throw behaviour.fail;
      bundled.push(o.repoPath);
    },
  } as unknown as ResultBundleModule;
  return { bundled, load: async () => module };
}

const answer = (outcome: "changes_ready" | "no_changes") =>
  parseAgentOutput(JSON.stringify({ ...valid, outcome }), "run_frame");

describe("run frame: git history (#536), for every in-container driver", () => {
  it("fails before anything else when the image has no git", async () => {
    const o = await options({
      input: { ...input, gitHistory: history },
      loadResultBundle: fakeBundles({ git: false }).load,
    });
    await expect(prepareWorkerRun(o)).rejects.toThrow("worker_git_unavailable");
  });

  it("bundles a changes_ready run and a budget stop, never a no_changes run", async () => {
    for (const [outcome, count] of [
      ["changes_ready", 1],
      ["no_changes", 0],
    ] as const) {
      const bundles = fakeBundles();
      const o = await options({ input: { ...input, gitHistory: history }, loadResultBundle: bundles.load });
      await finishWorkerRun(o, await prepareWorkerRun(o), answer(outcome));
      expect(bundles.bundled, outcome).toHaveLength(count);
    }
    const bundles = fakeBundles();
    const o = await options({ input: { ...input, gitHistory: history }, loadResultBundle: bundles.load });
    await finishBudgetExhausted(o, await prepareWorkerRun(o));
    expect(bundles.bundled).toEqual([o.workspace]);
  });

  it("a failed bundle never fails the run: one operator line with a fixed code, never git's text", async () => {
    const lines: Record<string, string>[] = [];
    for (const [error, code] of [
      [new Error("result_bundle_too_large"), "result_bundle_too_large"],
      [new Error("fatal: rrp_0123456789abcdefFAKE leaked"), "result_bundle_failed"],
    ] as const) {
      const o = await options({
        input: { ...input, gitHistory: history },
        loadResultBundle: fakeBundles({ fail: error }).load,
        operatorLog: (event) => lines.push(event),
      });
      const output = await finishWorkerRun(o, await prepareWorkerRun(o), answer("changes_ready"));
      expect(output.outcome).toBe("changes_ready");
      expect(lines.at(-1)).toEqual({ warning: "result_bundle_failed", path: "/workspace", code });
    }
    expect(JSON.stringify(lines)).not.toContain("rrp_");
  });
});

describe("run frame: plan files", () => {
  it("places the run's plan files before the agent starts", async () => {
    const files = [{ path: "design.md", contentBase64: Buffer.from("# Plan\n").toString("base64") }];
    const o = await options({ input: { ...input, planFiles: { files } } });
    await prepareWorkerRun(o);
    expect(await readFile(join(o.planRoot!, "design.md"), "utf8")).toBe("# Plan\n");
  });

  it("fails the run with worker_plan_files_failed on a refused path", async () => {
    const files = [{ path: ".hidden/x.md", contentBase64: Buffer.from("x").toString("base64") }];
    const o = await options({ input: { ...input, planFiles: { files } } });
    await expect(prepareWorkerRun(o)).rejects.toThrow("worker_plan_files_failed");
  });
});

describe("run frame: CONNECT tunnel", () => {
  it("gives the shells the tunnel-only token, never the capability, and trusts the given CA", async () => {
    const caCert = "-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n";
    const o = await options({ input: { ...input, tunnel: { port: 8443, caCert } } });
    const run = await prepareWorkerRun(o);
    const token = deriveTunnelToken(o.capability);
    expect(run.agentEnvironment.HTTPS_PROXY).toBe(`http://run:${token}@wardby-proxy:8443`);
    expect(run.agentEnvironment.NO_PROXY.split(",")).toContain("wardby-proxy");
    expect(JSON.stringify(run.agentEnvironment)).not.toContain(o.capability);
    const caFile = `${o.workspace}/.cache/tunnel/ca.crt`;
    expect(await readFile(caFile, "utf8")).toBe(caCert);
    expect(Object.values(run.agentEnvironment)).toContain(caFile);
  });

  it("sets no proxy variable without the tunnel", async () => {
    const run = await prepareWorkerRun(await options());
    expect(run.agentEnvironment.HTTPS_PROXY).toBeUndefined();
  });
});

describe("run frame: uv.lock through the registry", () => {
  const lock = (index: string): string =>
    `version = 1\n\n[[package]]\nname = "idna"\nversion = "3.7"\nsource = { registry = "${index}" }\n`;

  it("points the lock at the proxy before the agent and restores it for a changes_ready run only", async () => {
    for (const [outcome, after] of [
      ["changes_ready", lock("https://pypi.org/simple")],
      ["no_changes", lock("http://wardby-proxy:8787/registry/pypi/simple")],
    ] as const) {
      const o = await options();
      await writeFile(join(o.workspace, "uv.lock"), lock("https://pypi.org/simple"));
      const run = await prepareWorkerRun(o);
      expect(await readFile(join(o.workspace, "uv.lock"), "utf8")).toBe(
        lock("http://wardby-proxy:8787/registry/pypi/simple"),
      );
      await finishWorkerRun(o, run, answer(outcome));
      expect(await readFile(join(o.workspace, "uv.lock"), "utf8"), outcome).toBe(after);
    }
  });
});
