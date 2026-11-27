/**
 * The coding step's images: the wardby runtime (coding proxy) plus the chosen
 * provider's own images -- the Codex worker, Claude Code's worker and tool
 * runner, or the Gemini CLI worker. Pulled by digest from a release, or built
 * from a source checkout and pinned by local image id (the Docker launcher
 * refuses mutable tags).
 */
import { join } from "node:path";

import { imageVariable } from "../config/providers.js";
import type { CodingProvider } from "../coding/provider.js";
import { isImmutableDockerImage } from "../providers/jobs/docker-isolation.js";
import type { CodingDeps } from "./coding.js";
import { resolveQuickstartImages } from "./images.js";

/** Stops the optional coding step with a message; the rest of quickstart carries on. */
export class CodingSkip extends Error {}

export interface PreparedImages {
  runtime: string;
  /** The Codex worker; only for codex. */
  worker?: string;
  /** Claude Code's worker and tool runner; only for claude-code. */
  claudeWorker?: string;
  claudeToolRunner?: string;
  /** The Gemini CLI worker; only for gemini-cli. */
  geminiWorker?: string;
}

function imageId(deps: CodingDeps, tag: string): string {
  const inspected = deps.run("docker", ["image", "inspect", "--format", "{{.Id}}", tag]);
  const id = inspected.stdout.trim();
  if (inspected.status !== 0 || !isImmutableDockerImage(id))
    throw new CodingSkip(`could not read the image id of ${tag}`);
  return id;
}

function build(deps: CodingDeps, dockerfile: string, tag: string, target?: string): void {
  deps.log(`Building ${tag} (this can take a few minutes the first time)...`);
  const args = ["build", "--file", join(deps.packageRoot, dockerfile), ...(target ? ["--target", target] : [])];
  const result = deps.run("docker", [...args, "--tag", tag, deps.packageRoot], { inherit: true });
  if (result.status !== 0) throw new CodingSkip(`docker build of ${tag} failed`);
}

/** Pulls `image`; an image that cannot be pulled is fine if Docker already has it (e.g. a local image id). */
function pullOrPresent(deps: CodingDeps, image: string): void {
  if (deps.run("docker", ["pull", image], { inherit: true }).status === 0) return;
  if (deps.run("docker", ["image", "inspect", image]).status === 0) return;
  throw new CodingSkip(`could not pull ${image}`);
}

/** Only the chosen provider's images: a Claude-only or Gemini-only setup never builds or pulls the Codex worker. */
export function prepareImages(
  provider: CodingProvider,
  config: Record<string, string>,
  deps: CodingDeps,
): PreparedImages {
  const resolved = resolveQuickstartImages({ env: deps.env, packageRoot: deps.packageRoot });
  if ("unavailable" in resolved) throw new CodingSkip(resolved.unavailable);
  if (resolved.source === "build") {
    build(deps, "deploy/Dockerfile", resolved.runtime, "runtime");
    if (provider === "gemini-cli") {
      const tag = resolved.geminiWorker ?? "wardby-gemini-coding-worker:local";
      build(deps, "src/gemini-coding-worker/Dockerfile", tag);
      return { runtime: resolved.runtime, geminiWorker: imageId(deps, tag) };
    }
    if (provider === "codex") {
      build(deps, "src/coding-worker/Dockerfile", resolved.worker);
      return { runtime: resolved.runtime, worker: imageId(deps, resolved.worker) };
    }
    const claudeWorker = resolved.claudeWorker ?? "wardby-claude-coding-worker:local";
    const claudeToolRunner = resolved.claudeToolRunner ?? "wardby-claude-tool-runner:local";
    build(deps, "src/claude-coding-worker/Dockerfile", claudeWorker);
    build(deps, "src/claude-tool-runner/Dockerfile", claudeToolRunner);
    return {
      runtime: resolved.runtime,
      claudeWorker: imageId(deps, claudeWorker),
      claudeToolRunner: imageId(deps, claudeToolRunner),
    };
  }
  let images: PreparedImages;
  if (provider === "gemini-cli") {
    const geminiWorker = resolved.geminiWorker || config.CODING_GEMINI_WORKER_IMAGE;
    if (!geminiWorker) {
      throw new CodingSkip(
        "The Gemini CLI image isn't available: set CODING_GEMINI_WORKER_IMAGE, upgrade to a release that publishes it, or run from a wardby source checkout",
      );
    }
    if (!isImmutableDockerImage(geminiWorker)) {
      throw new CodingSkip(
        "CODING_GEMINI_WORKER_IMAGE must be an immutable digest (repo@sha256:...) or local image id",
      );
    }
    images = { runtime: resolved.runtime, geminiWorker };
  } else if (provider === "codex") {
    if (!isImmutableDockerImage(resolved.worker)) {
      throw new CodingSkip("CODING_WORKER_IMAGE must be an immutable digest (repo@sha256:...) or local image id");
    }
    images = { runtime: resolved.runtime, worker: resolved.worker };
  } else {
    const claudeWorker = resolved.claudeWorker || config.CODING_CLAUDE_WORKER_IMAGE;
    const claudeToolRunner = resolved.claudeToolRunner || config.CODING_CLAUDE_TOOL_RUNNER_IMAGE;
    if (!claudeWorker || !claudeToolRunner) {
      throw new CodingSkip(
        "Claude Code images aren't available: set both CODING_CLAUDE_WORKER_IMAGE and CODING_CLAUDE_TOOL_RUNNER_IMAGE, upgrade to a release that publishes them, or run from a wardby source checkout",
      );
    }
    if (!isImmutableDockerImage(claudeWorker) || !isImmutableDockerImage(claudeToolRunner)) {
      throw new CodingSkip(
        "CODING_CLAUDE_WORKER_IMAGE and CODING_CLAUDE_TOOL_RUNNER_IMAGE must be immutable digests (repo@sha256:...) or local image ids",
      );
    }
    images = { runtime: resolved.runtime, claudeWorker, claudeToolRunner };
  }
  for (const image of [
    images.runtime,
    images.worker,
    images.claudeWorker,
    images.claudeToolRunner,
    images.geminiWorker,
  ]) {
    if (image) pullOrPresent(deps, image);
  }
  return images;
}

/** The Node + Python 3.12 workspace image for a provider: what the server's toolchain selection reads. */
export const NODE_PYTHON_ENV: Record<CodingProvider, string> = {
  codex: "CODING_WORKER_IMAGE_NODE_PYTHON_3_12",
  "claude-code": "CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON_3_12",
  "gemini-cli": "CODING_GEMINI_WORKER_IMAGE_NODE_PYTHON_3_12",
};

/**
 * Prepares the chosen provider's Node + Python image (Codex and Gemini CLI: the worker; Claude Code:
 * the tool runner, whose worker is the one already prepared). Returns undefined when this install has
 * none. An env override wins over every source, including a source build; a source build is pinned by local image id.
 * Throws CodingSkip when the image exists but cannot be built, pulled, or pinned.
 */
export function prepareNodePythonImage(
  provider: CodingProvider,
  config: Record<string, string>,
  deps: CodingDeps,
): string | undefined {
  const name = NODE_PYTHON_ENV[provider];
  const resolved = resolveQuickstartImages({ env: deps.env, packageRoot: deps.packageRoot });
  if ("unavailable" in resolved) return undefined;
  const released: Record<CodingProvider, string | undefined> = {
    codex: resolved.workerNodePython,
    "claude-code": resolved.claudeToolRunnerNodePython,
    "gemini-cli": resolved.geminiWorkerNodePython,
  };
  const fromEnv = imageVariable(deps.env[name]);
  if (!fromEnv && resolved.source === "build") {
    const tag = released[provider];
    if (!tag) return undefined;
    if (provider === "claude-code") build(deps, "src/claude-tool-runner/Dockerfile", tag, "node-python");
    else if (provider === "gemini-cli") build(deps, "src/gemini-coding-worker/Dockerfile", tag, "node-python");
    else build(deps, "src/coding-worker/Dockerfile.node-python", tag);
    return imageId(deps, tag);
  }
  const image = fromEnv || released[provider] || imageVariable(config[name]);
  if (!image) return undefined;
  if (!isImmutableDockerImage(image))
    throw new CodingSkip(`${name} must be an immutable digest (repo@sha256:...) or local image id`);
  pullOrPresent(deps, image);
  return image;
}
