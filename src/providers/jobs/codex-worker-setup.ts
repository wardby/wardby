/**
 * What a single-actor run's Substrate bridge (Codex, Gemini CLI) needs from the trusted launcher:
 * the run's registry-only token (deriveRegistryToken, never the capability), which the bridge hands the
 * unchanged worker as WARDBY_REGISTRY_TOKEN, what the workspace upload leaves out and, for Gemini
 * CLI, the per-command timeout (per-run launcher data, so never in the shared template). Staged
 * as BLOB.toolSetup(token) and served by the coding proxy to the workspace holder (here the agent
 * actor). The bridge parses exactly this shape. On a run with extra repositories, `repositories`
 * (HolderSetupRepository, shared with the Claude Code tool setup) tells the holder's bridge which
 * /repos/<name> folders to seed and collect: names and access only, never a host path or a ref.
 */
import { collectExclusions, type CollectExclusions } from "../../coding/collect-exclude.js";
import { deriveRegistryToken } from "../../coding/registry/token.js";
import { REPOSITORY_MOUNT_ROOT } from "./storage-init.js";
import type { JobSpec } from "./types.js";

/** One extra repository as the holder bridge's setup lists it (never a host path or a ref). */
export interface HolderSetupRepository {
  name: string;
  access: "read" | "write";
  /** A write extra whose /repos/<name> is in the input's gitHistory.repositories. */
  collectResultBundle?: true;
}

/**
 * The spec's extras in spec order, or undefined for a spec without any. `historyPaths` are the
 * staged input's gitHistory.repositories paths (inputGitHistory); only a write extra collects a
 * result bundle, since a read one is never collected.
 */
export function holderSetupRepositories(
  spec: Pick<JobSpec, "repositories">,
  historyPaths: ReadonlySet<string>,
): HolderSetupRepository[] | undefined {
  if (spec.repositories === undefined) return undefined;
  return spec.repositories.map(({ name, access }) => ({
    name,
    access,
    ...(access === "write" && historyPaths.has(`${REPOSITORY_MOUNT_ROOT}/${name}`)
      ? { collectResultBundle: true as const }
      : {}),
  }));
}

/** One service's start script, as the holder bridge's setup lists it (in servicesInOrder order). */
export interface HolderSetupService {
  name: string;
  /** serviceStartScript(service): carries serviceEnv and the commands; never logged. */
  script: string;
}

export interface SingleActorSetup {
  schemaVersion: 1;
  /** deriveRegistryToken(capability): the run's registry-only token. Never the capability. */
  registryToken: string;
  collectExclude: CollectExclusions;
  /** Present (true) only on a git-history run. */
  collectResultBundle?: true;
  /** Present only on a run with extra repositories. */
  repositories?: HolderSetupRepository[];
  /** Present only on a run with services: their start scripts, by name order. */
  services?: HolderSetupService[];
  /** Present exactly with `services`: servicesWaitMs(...), the bridge's bound for all of them. */
  servicesWaitMs?: number;
  /** Gemini CLI only: WARDBY_COMMAND_TIMEOUT_MS for the worker (JobSpec.commandTimeouts.defaultMs). */
  commandTimeoutMs?: number;
}

/** Same bound as the Claude tool setup's whole document (CLAUDE_TOOL_SETUP_LIMITS.maxSetupBytes). */
export const SINGLE_ACTOR_SETUP_LIMITS = { maxSetupBytes: 96 * 1024 } as const;

/**
 * JSON for BLOB.toolSetup(token). Throws "single_actor_setup_provider" for a spec of any provider but
 * Codex or Gemini CLI, "single_actor_setup_invalid" for a Gemini CLI spec without its command timeout,
 * "single_actor_setup_too_large" past the bound. A Gemini CLI spec must have
 * passed assertRunSettings (validateSpec), so its commandTimeouts.defaultMs is set and in bounds.
 */
export function singleActorSetup(
  spec: JobSpec,
  capability: string,
  options: {
    collectResultBundle: boolean;
    repositories?: HolderSetupRepository[];
    services?: { entries: HolderSetupService[]; waitMs: number };
  },
): string {
  if (spec.provider !== "codex" && spec.provider !== "gemini-cli") throw new Error("single_actor_setup_provider");
  const commandTimeoutMs = spec.provider === "gemini-cli" ? spec.commandTimeouts?.defaultMs : undefined;
  if (spec.provider === "gemini-cli" && commandTimeoutMs === undefined) throw new Error("single_actor_setup_invalid");
  const setup: SingleActorSetup = {
    schemaVersion: 1,
    registryToken: deriveRegistryToken(capability),
    // The Kubernetes launcher's default for a spec without exclusions: the built-in names.
    collectExclude: spec.collectExclude ?? collectExclusions([]),
    ...(options.collectResultBundle ? { collectResultBundle: true as const } : {}),
    // Rebuilt field by field, so nothing but a name, an access and the bundle flag is ever written.
    ...(options.repositories
      ? {
          repositories: options.repositories.map(({ name, access, collectResultBundle }) => ({
            name,
            access,
            ...(collectResultBundle ? { collectResultBundle: true as const } : {}),
          })),
        }
      : {}),
    // Rebuilt field by field: only a name and its script. The scripts carry serviceEnv (never logged).
    ...(options.services
      ? {
          services: options.services.entries.map(({ name, script }) => ({ name, script })),
          servicesWaitMs: options.services.waitMs,
        }
      : {}),
    // A number only (validated by assertRunSettings): never anything else of the spec.
    ...(commandTimeoutMs !== undefined ? { commandTimeoutMs } : {}),
  };
  const raw = JSON.stringify(setup);
  if (Buffer.byteLength(raw) > SINGLE_ACTOR_SETUP_LIMITS.maxSetupBytes) {
    throw new Error("single_actor_setup_too_large");
  }
  return raw;
}
