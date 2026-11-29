import { z } from "zod";
import { isAbsolute, resolve } from "node:path";

export const CODING_PROTOCOL_VERSION = 1 as const;
/** The code host every coding run's repository and pull request live on (see pullRequestUrlSchema); the one place to change when another is added. */
export const CODING_CODE_PROVIDER = "github";
/** result.json and the agent output file: room for a full summary and test list, JSON-escaped. */
export const MAX_CODING_ARTIFACT_BYTES = 256 * 1024;
/** input.json without plan files: the size the control plane trims Claude Code context to (container.ts). */
export const MAX_CODING_BASE_INPUT_BYTES = 512 * 1024;
/**
 * The plan folder (docs: agent plan documents): a tmpfs in the Codex worker and in Claude Code's
 * tool runner, outside /workspace, so nothing in it is ever collected, committed or in a PR.
 */
export const PLAN_FOLDER_PATH = "/tmp/wardby-plan";
/** The worker's plan-files output, next to result.json in /run/wardby/output. */
export const PLAN_FILES_ARTIFACT = "plan-files.json";
/** Enforced by the worker (plan-folder.mjs, which keeps its own copy) and again by the control plane. */
export const PLAN_FILES_LIMITS = {
  maxFiles: 200,
  maxFileBytes: 1024 * 1024,
  maxTotalBytes: 8 * 1024 * 1024,
  maxPathBytes: 512,
  maxDepth: 4,
  maxSkipped: 50,
} as const;
/** Base64 of `bytes` (padded). */
export function base64Length(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}
/** The plan files' share of input.json and the size of plan-files.json: base64 of the total, plus 1 KiB per file. */
export const MAX_PLAN_FILES_WIRE_BYTES =
  base64Length(PLAN_FILES_LIMITS.maxTotalBytes) + PLAN_FILES_LIMITS.maxFiles * 1024 + 64 * 1024;
/** The worker input artifact (input.json): Claude Code repo context and, on a plan run, its plan files. */
export const MAX_CODING_INPUT_BYTES = MAX_CODING_BASE_INPUT_BYTES + MAX_PLAN_FILES_WIRE_BYTES;
/** Bounds on CodingTaskInput.claudeContext, enforced by the builder (src/coding/claude-context.ts) and this schema. */
export const CLAUDE_CONTEXT_LIMITS = { maxFiles: 200, maxFileBytes: 64 * 1024, maxTotalBytes: 256 * 1024 } as const;
// 64 KiB: room for the agent's task, a lead's request and an event's original request (issue and PR
// bodies are bounded at 65,536 characters). Workers check it against their own copy, so a change here
// needs a driver image built from it and pinned in the worker Dockerfiles.
export const MAX_CODING_TASK_BYTES = 64 * 1024;
/** Room reserved at the end of a composed task for lines the executor appends (e.g. the base commit). */
export const CODING_TASK_TRAILER_RESERVE_BYTES = 256;
/**
 * A coding run's summary (the agent's final message, posted as the PR body):
 * longer text is cut at a line boundary with SUMMARY_TRUNCATED_MARKER rather
 * than failing the run.
 */
export const MAX_CODING_SUMMARY_BYTES = 64 * 1024;
export const SUMMARY_TRUNCATED_MARKER = "\n\n[summary truncated]";
export const MAX_CODING_TESTS = 64;
export const MAX_CODING_TEST_COMMAND_BYTES = 2 * 1024;
export const MAX_TAG_BYTES = 32;
/** The workspace volume bounds every launcher enforces (docker-isolation.ts, kubernetes-isolation.ts). */
export const MIN_CODING_DISK_MB = 64;
export const MAX_CODING_DISK_MB = 32_768;

/**
 * Coding-run services (docs/coding-services.md): the catalog name and version
 * grammar, shared by the repository's .wardby/services.yaml, the catalog, and
 * the worker input.
 */
export const CODING_SERVICE_NAME = /^[a-z][a-z0-9-]{0,39}$/;
export const CODING_SERVICE_VERSION = /^[0-9A-Za-z][0-9A-Za-z._-]{0,19}$/;
export const MAX_CODING_SERVICES = 5;
/** A variable a service hands the agent's shells (DATABASE_URL, PGHOST, REDIS_URL, ...). */
export const CODING_SERVICE_ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
export const MAX_CODING_SERVICE_ENV = 16;
export const MAX_CODING_SERVICE_ENV_VALUE_BYTES = 1024;

/**
 * A worker's output-schema failure, reduced to where and how it failed, never
 * what the model wrote: `<path>:<zod issue code>`, where the path is dot-joined
 * schema keys and array indices (`$` for the root). Unrecognized keys the model
 * invented are carried only as the `unrecognized_keys` code, never by name.
 */
export const MAX_CODING_OUTPUT_ISSUES = 8;
export const SAFE_CODING_OUTPUT_ISSUE =
  /^(?:\$|[a-z][A-Za-z]{0,31}(?:\.(?:[a-z][A-Za-z]{0,31}|\d{1,3})){0,7}):[a-z_]{1,32}$/;

const MAX_REPOSITORY_INPUT_BYTES = 512;
const MAX_REF_BYTES = 255;
const MAX_MODEL_BYTES = 128;
const MAX_RUN_ID_BYTES = 128;
const MAX_COST_USD = 1_000_000;
const MAX_JSON_NESTING_DEPTH = 64;
const INVALID_MULTILINE_CONTROL = /[\u0000\u000B\u000C\u000E-\u001F\u007F]/;
export const INVALID_SINGLE_LINE_CONTROL = /[\u0000-\u001F\u007F]/;

export function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/**
 * `text` unchanged when `measure(text) <= max`; otherwise its longest prefix
 * that fits with `marker` appended, cut back to the last line break when one
 * is in the second half, and never inside a surrogate pair.
 */
export function truncateText(
  text: string,
  max: number,
  measure: (value: string) => number = byteLength,
  marker: string = SUMMARY_TRUNCATED_MARKER,
): string {
  if (measure(text) <= max) return text;
  const room = max - measure(marker);
  if (room <= 0) return marker.trim();
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (measure(text.slice(0, mid)) <= room) low = mid;
    else high = mid - 1;
  }
  let cut = text.slice(0, low);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  const lineBreak = cut.lastIndexOf("\n");
  if (lineBreak > cut.length / 2) cut = cut.slice(0, lineBreak);
  return `${cut.trimEnd()}${marker}`;
}

/**
 * A summary field: over-long text is redacted, then truncated (truncateText),
 * then checked like any bounded text. Redacting first keeps a credential that
 * straddles the cut from leaving its front half in the output.
 */
function summaryText() {
  return z.preprocess(
    (value) =>
      typeof value === "string" ? truncateText(redactTokenShapedValues(value), MAX_CODING_SUMMARY_BYTES) : value,
    boundedText(MAX_CODING_SUMMARY_BYTES),
  );
}

function boundedText(maxBytes: number, singleLine = false) {
  const invalidControl = singleLine ? INVALID_SINGLE_LINE_CONTROL : INVALID_MULTILINE_CONTROL;
  return z
    .string()
    .refine((value) => byteLength(value) <= maxBytes, `must be at most ${maxBytes} UTF-8 bytes`)
    .refine((value) => !invalidControl.test(value), "must not contain control characters")
    .refine((value) => value.trim().length > 0, "must not be blank");
}

/**
 * Names the worker owns: its shell basics, anything that would redirect a
 * process's loader or network proxy, and the registry proxy's and Wardby's own
 * settings. No service may set one, whatever its catalog entry says.
 */
const RESERVED_SERVICE_ENV_NAMES = new Set([
  "HOME",
  "LANG",
  "LC_ALL",
  "PATH",
  "SHELL",
  "TMPDIR",
  "USER",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "NODE_OPTIONS",
  "NODE_PATH",
  "PYTHONPATH",
  "PYTHONHOME",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
]);
const RESERVED_SERVICE_ENV_PREFIXES = [
  "WARDBY_",
  "CODEX_",
  "OPENAI_",
  "ANTHROPIC_",
  "PIP_",
  "NPM_CONFIG_",
  "YARN_",
  "PNPM_",
  "COREPACK_",
  "UV_",
  "GIT_",
];

export function isReservedServiceEnvName(name: string): boolean {
  return (
    RESERVED_SERVICE_ENV_NAMES.has(name) || RESERVED_SERVICE_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

const serviceEnvValueSchema = z
  .string()
  .refine(
    (value) => byteLength(value) <= MAX_CODING_SERVICE_ENV_VALUE_BYTES,
    `must be at most ${MAX_CODING_SERVICE_ENV_VALUE_BYTES} UTF-8 bytes`,
  )
  .refine((value) => !INVALID_SINGLE_LINE_CONTROL.test(value), "must not contain control characters");

/** The variables one service hands the agent's shells: upper-case names wardby does not reserve. */
export const CodingServiceTestEnvSchema = z.record(z.string(), serviceEnvValueSchema).superRefine((env, ctx) => {
  const names = Object.keys(env);
  if (names.length > MAX_CODING_SERVICE_ENV) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `must have at most ${MAX_CODING_SERVICE_ENV} variables` });
  }
  for (const name of names) {
    if (!CODING_SERVICE_ENV_NAME.test(name) || isReservedServiceEnvName(name)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [name],
        message: "must be an upper-case variable name wardby does not reserve",
      });
    }
  }
});

const workerServiceSchema = z
  .object({
    name: z.string().regex(CODING_SERVICE_NAME),
    version: z.string().regex(CODING_SERVICE_VERSION),
    testEnv: CodingServiceTestEnvSchema,
  })
  .strict();

function repositoryParts(value: string): [owner: string, repository: string] {
  if (byteLength(value) > MAX_REPOSITORY_INPUT_BYTES || INVALID_SINGLE_LINE_CONTROL.test(value)) {
    throw new Error("invalid GitHub repository");
  }

  let candidate = value.trim();
  if (candidate.startsWith("https://")) {
    const url = new URL(candidate);
    if (
      url.protocol !== "https:" ||
      url.hostname.toLowerCase() !== "github.com" ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new Error("repository must be an uncredentialed github.com URL");
    }
    candidate = url.pathname.replace(/^\/+|\/+$/g, "");
  } else if (candidate.includes("://") || candidate.includes("@") || candidate.includes(":")) {
    throw new Error("repository URLs and credentials are not allowed");
  }

  if (candidate.endsWith(".git")) candidate = candidate.slice(0, -4);
  const parts = candidate.split("/");
  if (parts.length !== 2) throw new Error("repository must be owner/name");
  const [owner, repository] = parts;
  const ownerPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
  const repositoryPattern = /^[A-Za-z0-9._-]{1,100}$/;
  if (!ownerPattern.test(owner) || !repositoryPattern.test(repository) || repository === "." || repository === "..") {
    throw new Error("invalid GitHub owner or repository name");
  }
  return [owner.toLowerCase(), repository.toLowerCase()];
}

export function normalizeGitHubRepository(value: string): string {
  return repositoryParts(value).join("/");
}

function isGitHubRepository(value: string): boolean {
  try {
    normalizeGitHubRepository(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * The shape of every branch a coding run pushes: `wardby/` plus one safe
 * component (`wardby/run-<runId>`, `wardby/<ISSUE-KEY>`, `wardby/<name>`, each
 * optionally `-N` for a repeat). Which branch a run gets is decided and
 * stored by the control plane at dispatch (core/coding-branch.ts); the worker
 * and the VCS layer only check this shape.
 */
export const WARDBY_HEAD_REF = /^wardby\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function isWardbyHeadRef(value: string): boolean {
  return WARDBY_HEAD_REF.test(value);
}

export function normalizeGitRef(value: string): string {
  let ref = value.trim();
  if (ref.startsWith("refs/heads/")) ref = ref.slice("refs/heads/".length);
  if (!ref || byteLength(ref) > MAX_REF_BYTES || ref === "@" || ref.startsWith("-")) {
    throw new Error("invalid Git ref");
  }
  if (
    /[\u0000-\u0020\u007F~^:?*\\[]/.test(ref) ||
    ref.startsWith("/") ||
    ref.endsWith("/") ||
    ref.endsWith(".") ||
    ref.includes("//") ||
    ref.includes("..") ||
    ref.includes("@{")
  ) {
    throw new Error("invalid Git ref");
  }
  const components = ref.split("/");
  if (components.some((part) => !part || part.startsWith(".") || part.endsWith(".lock"))) {
    throw new Error("invalid Git ref");
  }
  return ref;
}

function isGitRef(value: string): boolean {
  try {
    normalizeGitRef(value);
    return true;
  } catch {
    return false;
  }
}

/** Repository identity prefix for a git folder on the wardby host: `local:/abs/path`. */
export const LOCAL_REPO_PREFIX = "local:";

/** A coding link's folder under /repos/ (and its name in the run's input and output). */
export const CODING_REPOSITORY_NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/;
/** Names the run's default repository (/workspace) in a driver's pullRequests; never a link name. */
export const RESERVED_REPOSITORY_NAME = "workspace";
export function isCodingRepositoryName(value: string): boolean {
  return CODING_REPOSITORY_NAME.test(value) && value !== RESERVED_REPOSITORY_NAME;
}

export function isLocalRepository(value: string): boolean {
  return value.startsWith(LOCAL_REPO_PREFIX);
}

/** Upper bound on a whole `local:/abs/path` value, in UTF-8 bytes. */
export const MAX_LOCAL_REPOSITORY_BYTES = 4096;

/**
 * Syntactic only: at most MAX_LOCAL_REPOSITORY_BYTES, no ASCII control
 * characters (NUL included), absolute, normalized; returns "local:/abs/path"
 * (no trailing slash).
 */
export function normalizeLocalRepository(value: string): string {
  if (!isLocalRepository(value)) throw new Error("local repository must start with local:");
  if (byteLength(value) > MAX_LOCAL_REPOSITORY_BYTES) {
    throw new Error(`local repository must be at most ${MAX_LOCAL_REPOSITORY_BYTES} UTF-8 bytes`);
  }
  const path = value.slice(LOCAL_REPO_PREFIX.length);
  if (INVALID_SINGLE_LINE_CONTROL.test(path)) {
    throw new Error("local repository path must not contain control characters");
  }
  if (!isAbsolute(path)) throw new Error("local repository path must be absolute");
  return `${LOCAL_REPO_PREFIX}${resolve(path)}`;
}

function isCodingRepository(value: string): boolean {
  if (!isLocalRepository(value)) return isGitHubRepository(value);
  try {
    normalizeLocalRepository(value);
    return true;
  } catch {
    return false;
  }
}

function normalizeCodingRepository(value: string): string {
  return isLocalRepository(value) ? normalizeLocalRepository(value) : normalizeGitHubRepository(value);
}

const repositorySchema = z
  .string()
  .refine(
    isCodingRepository,
    "must be a canonical name, an uncredentialed github.com repository, or local:/absolute/path",
  )
  .transform(normalizeCodingRepository);

export const CodingBaseRefSchema = z.string().refine(isGitRef, "must be a safe branch ref").transform(normalizeGitRef);

export const COMMIT_SHA = /^[0-9a-f]{40}$/;
/** Extras one run's input and JobSpec can carry; CODING_MAX_RUN_REPOSITORIES (default plus extras) is capped at this + 1. */
export const MAX_RUN_REPOSITORIES_IN_INPUT = 16;
/** A read link's ref: a branch, a tag, or a full commit SHA (stored lower-case). */
export const CodingReadRefSchema = z
  .string()
  .refine(
    (value) => COMMIT_SHA.test(value.toLowerCase()) || isGitRef(value),
    "must be a branch, a tag or a 40-hex commit SHA",
  )
  .transform((value) => (COMMIT_SHA.test(value.toLowerCase()) ? value.toLowerCase() : normalizeGitRef(value)));

export const CodingTaskOverrideSchema = boundedText(MAX_CODING_TASK_BYTES);

/**
 * A section rendered to fit whatever room the task leaves (the knowledge note:
 * src/knowledge/note.ts). Declared structurally so this module, which coding
 * workers ship as a single file, imports nothing new.
 */
export interface FittedSection {
  /** The section text within `maxBytes`, or undefined when it does not fit. */
  render(maxBytes: number): string | undefined;
}

/**
 * A coding worker receives only its task text, so a coding agent's own
 * instructions (its systemPrompt) travel inside that text, ahead of the
 * request, followed by any note wardby generates for the run (the services it
 * started: src/coding/services/note.ts). Blank instructions and no note leave
 * the task unchanged. The combination must still fit MAX_CODING_TASK_BYTES;
 * exceeding it is an error naming both parts rather than a silent truncation.
 * A knowledge note, when given, goes between the standing instructions and the
 * request and is fitted into whatever room is left: it is cut, or dropped,
 * never the cause of an error.
 */
export function composeCodingTask(
  instructions: string | null | undefined,
  task: string,
  note?: string,
  knowledge?: FittedSection,
): string {
  const standing = [instructions?.trim(), note?.trim()].filter((part): part is string => Boolean(part)).join("\n\n");
  const base = standing ? `Standing instructions for this coding agent:\n${standing}\n\nRequest:\n${task}` : task;
  if (byteLength(base) > MAX_CODING_TASK_BYTES) {
    throw new Error(
      `The coding agent's instructions (${byteLength(standing)} bytes) plus this task (${byteLength(task)} bytes) ` +
        `exceed the ${MAX_CODING_TASK_BYTES}-byte coding task limit; shorten one of them.`,
    );
  }
  if (!knowledge) return base;
  const prefix = standing ? `Standing instructions for this coding agent:\n${standing}\n\n` : "";
  const suffix = `\n\nRequest:\n${task}`;
  const room = MAX_CODING_TASK_BYTES - byteLength(prefix) - byteLength(suffix) - CODING_TASK_TRAILER_RESERVE_BYTES;
  const rendered = room > 0 ? knowledge.render(room) : undefined;
  return rendered ? `${prefix}${rendered}${suffix}` : base;
}

const runIdSchema = boundedText(MAX_RUN_ID_BYTES, true).refine(
  (value) => /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value),
  "must be an opaque identifier",
);

const modelSchema = boundedText(MAX_MODEL_BYTES, true).refine(
  (value) => /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value),
  "must be a model identifier",
);

const usageSchema = z
  .object({
    tokensIn: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    tokensOut: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    costUsd: z.number().finite().nonnegative().max(MAX_COST_USD),
  })
  .strict();

const SAFE_TAG = new RegExp(`^[A-Za-z0-9][A-Za-z0-9._/-]{0,${MAX_TAG_BYTES - 1}}$`);

/**
 * The tag only labels a pull request title, so a model's malformed tag must not
 * sink an otherwise finished run. A tag that already passes is kept as-is; any
 * other string becomes a lowercase slug (runs of disallowed characters to "-",
 * no leading or trailing punctuation, at most MAX_TAG_BYTES), and one with
 * nothing usable left, or a non-string, becomes null. GitHub finalization still
 * re-validates whatever survives.
 */
export function normalizeCodingTag(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== "string") return null;
  if (SAFE_TAG.test(value)) return value;
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9._/-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, MAX_TAG_BYTES)
    .replace(/[^a-z0-9]+$/, "");
  return SAFE_TAG.test(slug) ? slug : null;
}

// ------------------------------------------------------------ conventional-commit subject

// The model-written parts of the pull request title and the run's commit. They live here, not in
// the subject builder, because this module is shipped to workers as a single file (the agent
// output schema below validates them).

export const COMMIT_TYPES = [
  "feat",
  "fix",
  "docs",
  "style",
  "refactor",
  "perf",
  "test",
  "build",
  "ci",
  "chore",
] as const;
export type CommitType = (typeof COMMIT_TYPES)[number];

export const MAX_COMMIT_SCOPE_LENGTH = 32;
/** Room for a title however long the model made it: the subject is cut back to MAX_COMMIT_SUBJECT_LENGTH. */
export const MAX_COMMIT_TITLE_INPUT = 200;

const SAFE_SCOPE = /^[a-z0-9][a-z0-9._/-]*$/;
/** What a model writes for "no scope" when the field is typed as text: the word, not an omitted value. */
const EMPTY_SCOPE_WORDS: ReadonlySet<string> = new Set(["null", "none", "undefined", "n/a", "na"]);

/** A listed type, case-insensitively; anything else (including a non-string) is undefined. */
export function normalizeCommitType(value: unknown): CommitType | undefined {
  if (typeof value !== "string") return undefined;
  const lowered = value.trim().toLowerCase();
  return (COMMIT_TYPES as readonly string[]).includes(lowered) ? (lowered as CommitType) : undefined;
}

/** A lowercase slug of at most MAX_COMMIT_SCOPE_LENGTH characters, or undefined when nothing usable is left. */
export function normalizeCommitScope(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9._/-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, MAX_COMMIT_SCOPE_LENGTH)
    .replace(/[^a-z0-9]+$/, "");
  return SAFE_SCOPE.test(slug) && !EMPTY_SCOPE_WORDS.has(slug) ? slug : undefined;
}

/**
 * One plain line: whitespace and control characters collapse to single spaces, a leading
 * `type:` or `type(scope):` the model repeated is dropped, and a trailing period goes.
 * Undefined when nothing is left.
 */
export function normalizeCommitTitle(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const title = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(new RegExp(`^(?:${COMMIT_TYPES.join("|")})(?:\\([^)]*\\))?!?:\\s*`, "i"), "")
    .replace(/[.\s]+$/, "")
    .slice(0, MAX_COMMIT_TITLE_INPUT);
  return title.length > 0 ? title : undefined;
}

/**
 * The tag schemas' type. Zod 4 types a transform's output key as required, but
 * an absent tag still parses to an absent key (as under Zod 3), so the type
 * keeps the key optional. Types only: the emitted protocol.js is unchanged.
 */
type OptionalTagSchema = z.ZodOptional<z.ZodType<string | undefined, string | null | undefined>>;

/**
 * A short, caller-visible reference (e.g. a ticket ID) surfaced in the PR title. Never free text.
 * Accepts null as well as undefined: OpenAI's strict Structured Outputs mode requires every
 * property in an object schema with additionalProperties:false to be listed in "required" —
 * optionality there is expressed by a nullable type, not by omitting the key. The worker's raw
 * JSON therefore always carries a "tag" key, with null meaning "no tag" (coding-worker/driver.ts).
 */
const tagSchema = z
  .string()
  .regex(SAFE_TAG, "must be a short, safe tag")
  .nullable()
  .optional()
  .transform((value) => value ?? undefined) as unknown as OptionalTagSchema;

/** The outcomes an agent may report per test command; see test-outcomes.ts for how they count. */
export const TEST_OUTCOMES = ["passed", "failed", "expected_failure", "skipped"] as const;
export type TestOutcome = (typeof TEST_OUTCOMES)[number];
/** The `outcome` description both coding workers send in their result schema. */
export const TEST_OUTCOME_DESCRIPTION =
  "passed or failed: how the command ended. expected_failure: a run you made fail on purpose, such as the run of a new test before the fix (test-first); it is listed but not counted as a failed check. skipped: a command you could not run here, such as one that needs network access; say why in the summary.";

const testResultSchema = z
  .object({
    command: boundedText(MAX_CODING_TEST_COMMAND_BYTES, true),
    outcome: z.enum(TEST_OUTCOMES),
  })
  .strict();

/** Upper bound on CodingAgentProfile.maxTurns (Claude Code runs). */
export const MAX_CODING_TURNS = 1000;
/** The Claude Code worker's turn limit when the agent sets none; the run's budget and timeout are the real limits. */
export const DEFAULT_CLAUDE_MAX_TURNS = 200;
/**
 * The most output tokens per model reply on a Claude Code or Gemini CLI run when the agent sets
 * none (CodingAgentProfile.maxOutputTokens); thinking counts toward it. The coding
 * proxy reserves maxOutputTokens x the model's output price per request against
 * the run budget, so higher values need a larger budget.
 */
export const DEFAULT_CODING_MAX_OUTPUT_TOKENS = 32_000;
/** The Claude Code name of DEFAULT_CODING_MAX_OUTPUT_TOKENS (the same default; Gemini CLI uses it too). */
export const DEFAULT_CLAUDE_MAX_OUTPUT_TOKENS = DEFAULT_CODING_MAX_OUTPUT_TOKENS;
/** Bounds on CodingAgentProfile.maxOutputTokens (Claude Code runs). */
export const MIN_CLAUDE_MAX_OUTPUT_TOKENS = 1024;
export const MAX_CLAUDE_MAX_OUTPUT_TOKENS = 128_000;

/** Longest line a debug-traced worker writes to its log (src/coding-worker/debug-trace.ts). */
export const MAX_DEBUG_TRACE_LINE_BYTES = 16 * 1024;
/** A traced run's total trace output when the agent sets no cap (CodingAgentProfile.debugTraceMaxMb), in MiB. */
export const DEFAULT_DEBUG_TRACE_MAX_MB = 2;
/** Upper bound on CodingAgentProfile.debugTraceMaxMb. */
export const MAX_DEBUG_TRACE_MAX_MB = 64;

/** C0 and C1 control characters, which have no place in a context file path. */
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * A repo-relative POSIX path with no empty, ".", or ".." segment, no backslash, no control
 * character, and nothing under .git.
 */
export function isSafeContextPath(path: string): boolean {
  if (path.length === 0 || path.length > 512 || path.startsWith("/") || path.includes("\\")) return false;
  if (CONTROL_CHARACTER.test(path)) return false;
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return false;
  return segments[0] !== ".git";
}

const ALLOWED_CONTEXT_FILES = new Set(["CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"]);
const CONTEXT_SKILL_PATH = /^\.claude\/skills\/[^/]+\/SKILL\.md$/;
/** A workflow script (#582): `.claude/workflows/<name>.js`, shipped only on a workflow run. */
export const CONTEXT_WORKFLOW_PATH = /^\.claude\/workflows\/[A-Za-z0-9_-]{1,64}\.js$/;

/**
 * Whether a Claude Code context file may be shipped to (and written by) the worker: a safe path
 * that is CLAUDE.md, .claude/CLAUDE.md, AGENTS.md, a .claude/skills/<name>/SKILL.md, a
 * .claude/workflows/<name>.js workflow script (#582: read only for the run's own workflow), or any other
 * Markdown file outside every .claude directory that is not a CLAUDE.local.md. This keeps
 * repository settings, hooks, MCP configuration, agents, commands, and personal memory out of
 * Claude Code's native loading. Not part of the input schema: a refused file is dropped, and never
 * fails the run.
 */
export function isAllowedContextPath(path: string): boolean {
  if (!isSafeContextPath(path)) return false;
  if (ALLOWED_CONTEXT_FILES.has(path) || CONTEXT_SKILL_PATH.test(path) || CONTEXT_WORKFLOW_PATH.test(path)) return true;
  const segments = path.toLowerCase().split("/");
  if (!path.endsWith(".md")) return false;
  if (segments.includes(".claude")) return false;
  return segments[segments.length - 1] !== "claude.local.md";
}

/**
 * A plan-relative POSIX path: at most maxPathBytes, at most maxDepth segments, no empty, ".", ".."
 * or dot-leading segment, no backslash and no control character. Never absolute.
 */
export function isSafePlanPath(path: string): boolean {
  if (path.length === 0 || byteLength(path) > PLAN_FILES_LIMITS.maxPathBytes) return false;
  if (path.startsWith("/") || path.includes("\\") || CONTROL_CHARACTER.test(path)) return false;
  const segments = path.split("/");
  if (segments.length > PLAN_FILES_LIMITS.maxDepth) return false;
  return segments.every((segment) => segment !== "" && !segment.startsWith("."));
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
export const PlanFileWireSchema = z
  .object({
    path: z.string().refine(isSafePlanPath, "must be a safe plan path"),
    contentBase64: z
      .string()
      .max(base64Length(PLAN_FILES_LIMITS.maxFileBytes))
      .refine((value) => value.length % 4 === 0 && BASE64.test(value), "must be base64"),
  })
  .strict();
export type PlanFileWire = z.infer<typeof PlanFileWireSchema>;

/** Decoded size of a base64 string (no decode). */
function base64Bytes(value: string): number {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

/** Unique paths and the total limit, for the input and for the output. */
function refinePlanFiles(files: readonly PlanFileWire[], ctx: z.RefinementCtx, path: (string | number)[]): void {
  const paths = files.map((file) => file.path);
  if (new Set(paths).size !== paths.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: "must name each path once" });
  }
  let total = 0;
  for (const file of files) {
    const bytes = base64Bytes(file.contentBase64);
    if (bytes > PLAN_FILES_LIMITS.maxFileBytes) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: "plan file too large" });
    }
    total += bytes;
  }
  if (total > PLAN_FILES_LIMITS.maxTotalBytes) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: "plan too large" });
  }
}

export const ClaudeContextFileSchema = z
  .object({
    path: z.string().refine(isSafeContextPath, "must be a safe repo-relative path"),
    content: z
      .string()
      .refine((value) => Buffer.byteLength(value) <= CLAUDE_CONTEXT_LIMITS.maxFileBytes, "file too large"),
  })
  .strict();
export type ClaudeContextFile = z.infer<typeof ClaudeContextFileSchema>;

export const RunRepositoryInputSchema = z
  .object({
    name: z.string().refine(isCodingRepositoryName, "must be a repository folder name"),
    path: z.string(),
    access: z.enum(["read", "write"]),
    repository: repositorySchema,
    commit: z.string().regex(COMMIT_SHA),
  })
  .strict()
  .refine((value) => value.path === `/repos/${value.name}`, { path: ["path"], message: "must be /repos/<name>" });
export type RunRepositoryInput = z.infer<typeof RunRepositoryInputSchema>;

/**
 * Git history in the workspace (CodingAgentProfile.gitHistory, #536): each repository that keeps its
 * `.git`, the commit it was prepared at, and the remote tips whose commits are already in the control
 * plane (a result bundle excludes them). Written only on a run with history, so every other input is
 * unchanged for workers that predate it (their strict schema would refuse the key).
 */
export const GitHistoryInputSchema = z
  .object({
    repositories: z
      .array(
        z
          .object({
            /** "/workspace" or "/repos/<name>". */
            path: z.string(),
            baseCommit: z.string().regex(COMMIT_SHA),
            excludeCommits: z.array(z.string().regex(COMMIT_SHA)).max(17),
          })
          .strict(),
      )
      .min(1)
      .max(17),
  })
  .strict();
export type GitHistoryInput = z.infer<typeof GitHistoryInputSchema>;

export const CodingTaskInputSchema = z
  .object({
    schemaVersion: z.literal(CODING_PROTOCOL_VERSION),
    runId: runIdSchema,
    repository: repositorySchema,
    baseRef: CodingBaseRefSchema,
    headRef: CodingBaseRefSchema,
    task: CodingTaskOverrideSchema,
    model: modelSchema,
    budgetUsd: z.number().finite().positive().max(MAX_COST_USD),
    deadlineAt: z.string().datetime({ offset: true }),
    /**
     * Revision-in-place: set when this run pushes a new commit onto the
     * branch/PR the named run
     * (the thread's ROOT CodingRun, always -- never a chain) originally
     * opened, instead of opening a fresh branch of its own. Resolved and
     * verified server-side (dispatch.ts) against the database; this schema
     * only enforces that headRef is internally consistent with it.
     */
    continuationOf: z.object({ runId: runIdSchema }).strict().optional(),
    /**
     * Admin-requested debug trace (CodingAgentProfile.debugTraceUntil): the
     * worker writes its full stream trace to its own log. Absent means off;
     * the control plane writes the key only when true, so an input for an
     * untraced run is unchanged for workers that predate it.
     */
    debugTrace: z.boolean().optional(),
    /**
     * Dependency cache (CodingAgentProfile.dependencyCache, fixed on the run at
     * dispatch). The control plane writes the key only when true, so an input
     * for any other run is unchanged for workers that predate it (their strict
     * schema would refuse the key).
     */
    dependencyCache: z.literal(true).optional(),
    /**
     * Session resume (CodingAgentProfile.sessionResume, fixed on the run at dispatch): the worker keeps
     * Claude Code's session and writes a sanitised transcript next to its result. Written only when
     * true, so other runs' input is unchanged for workers that predate it.
     */
    sessionResume: z.literal(true).optional(),
    /**
     * The coding proxy's CONNECT tunnel port, written only when the tunnel is on and the launcher is
     * Docker or Kubernetes (docs/coding-proxy-tunnel.md). The Codex worker points its shells' proxy
     * variables at it. Absent on every other input, which is unchanged for workers that predate it.
     * caCert: the public CA certificate the proxy intercepts TLS with, when the operator set one
     * (CODING_TUNNEL_TRUST_CA_CERT_FILE), for the worker to place and point its shells' trust variables at.
     */
    tunnel: z
      .object({
        port: z.number().int().min(1).max(65535),
        caCert: z
          .string()
          .min(1)
          .max(16 * 1024)
          .optional(),
      })
      .strict()
      .optional(),
    /**
     * Claude Code only, never written by the control plane: the Substrate agent bridge sets it on a warm
     * follow-up round (SUBSTRATE_WARM_ROUNDS) to the previous round's session id, so the worker resumes
     * that session. Absent on every other input, which is unchanged.
     */
    resumeSessionId: z
      .string()
      .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
      .optional(),
    /**
     * The run's workspace volume size in MiB (the job's limits.diskMb), so the dependency cache can
     * stay inside it: on Kubernetes the emptyDir sizeLimit is invisible to statfs. Written only with
     * dependencyCache, so every other input is unchanged for workers that predate it.
     */
    diskMb: z.number().int().min(MIN_CODING_DISK_MB).max(MAX_CODING_DISK_MB).optional(),
    /**
     * Cap on a traced run's total trace output, in MiB (CodingRun.debugTraceMaxMb).
     * Written only on a traced run whose agent sets one; absent means the
     * worker default (DEFAULT_DEBUG_TRACE_MAX_MB).
     */
    debugTraceMaxMb: z.number().int().min(1).max(MAX_DEBUG_TRACE_MAX_MB).optional(),
    /**
     * Claude Code turn limit (CodingAgentProfile.maxTurns, fixed on the run at
     * dispatch). Absent means the worker default; written only when the agent
     * sets one, so other runs' input is unchanged for workers that predate it.
     */
    maxTurns: z.number().int().min(1).max(MAX_CODING_TURNS).optional(),
    /**
     * Claude Code and Gemini CLI output tokens per model reply (CodingAgentProfile.maxOutputTokens,
     * fixed on the run at dispatch). Absent means the worker default
     * (DEFAULT_CODING_MAX_OUTPUT_TOKENS); written only when the agent sets one, so
     * other runs' input is unchanged for workers that predate it.
     */
    maxOutputTokens: z.number().int().min(MIN_CLAUDE_MAX_OUTPUT_TOKENS).max(MAX_CLAUDE_MAX_OUTPUT_TOKENS).optional(),
    /**
     * Coding-run services started next to this run (docs/coding-services.md):
     * each one's catalog name and version, and the variables the agent's shells
     * receive. Absent means none; the control plane writes the key only when a
     * run has services, so every other input is unchanged for workers that
     * predate it.
     */
    services: z.array(workerServiceSchema).min(1).max(MAX_CODING_SERVICES).optional(),
    /**
     * Load the repository's agent skills (CodingAgentProfile.repoSkills, fixed on the run at
     * dispatch). Absent means true; the control plane writes the key only when false, so other
     * runs' input is unchanged for workers that predate it.
     */
    repoSkills: z.boolean().optional(),
    /**
     * Claude Code runs (CodingAgentProfile.claudeBareMode, fixed on the run at dispatch): false
     * turns off Claude Code's bare mode so it loads claudeContext natively. Absent means true;
     * written only when false.
     */
    claudeBareMode: z.boolean().optional(),
    /**
     * Claude Code runs: the repository's CLAUDE.md, its @imports, and (when repoSkills) each
     * .claude/skills/<name>/SKILL.md, read by the control plane from the prepared workspace.
     * Absent when there is nothing to load.
     */
    claudeContext: z
      .object({ files: z.array(ClaudeContextFileSchema).min(1).max(CLAUDE_CONTEXT_LIMITS.maxFiles) })
      .strict()
      .optional(),
    /**
     * Claude Code only (#582): run the workflow script `.claude/workflows/<name>.js` (shipped in
     * claudeContext) with the Workflow tool. `args` is trigger_agent's workflowArgs, or the task text.
     * Written only on a workflow run.
     */
    workflow: z
      .object({
        name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        args: z.union([z.string(), z.record(z.string(), z.unknown())]),
        /** The string field of the script's returned object to use, word for word, as the run's summary. */
        replyField: z
          .string()
          .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)
          .optional(),
      })
      .strict()
      .optional(),
    /** Extra repositories (#537), mounted at /repos/<name>; written only when the run has some. */
    repositories: z.array(RunRepositoryInputSchema).min(1).max(MAX_RUN_REPOSITORIES_IN_INPUT).optional(),
    /** Git history (#536); written only when the run has it. */
    gitHistory: GitHistoryInputSchema.optional(),
    /**
     * Plan files the worker writes to PLAN_FOLDER_PATH before the agent starts (a plan revision, a
     * builder's approved design). Written only when there are some.
     */
    planFiles: z
      .object({ files: z.array(PlanFileWireSchema).min(1).max(PLAN_FILES_LIMITS.maxFiles) })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const repositoryNames = (value.repositories ?? []).map((entry) => entry.name);
    if (new Set(repositoryNames).size !== repositoryNames.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["repositories"], message: "must name each repository once" });
    }
    if (!isWardbyHeadRef(value.headRef)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["headRef"],
        message: "must be a wardby/<name> branch",
      });
    }
    if (value.diskMb !== undefined && value.dependencyCache !== true) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["diskMb"], message: "only with dependencyCache" });
    }
    const names = (value.services ?? []).map((service) => service.name);
    if (new Set(names).size !== names.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["services"], message: "must name each service once" });
    }
    const contextFiles = value.claudeContext?.files ?? [];
    const paths = contextFiles.map((file) => file.path);
    if (new Set(paths).size !== paths.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["claudeContext", "files"],
        message: "must name each path once",
      });
    }
    const total = contextFiles.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0);
    if (total > CLAUDE_CONTEXT_LIMITS.maxTotalBytes) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["claudeContext", "files"], message: "context too large" });
    }
    if (value.planFiles) refinePlanFiles(value.planFiles.files, ctx, ["planFiles", "files"]);
  });

const optionalTag = z.preprocess(normalizeCodingTag, tagSchema) as unknown as OptionalTagSchema;

/** Codex's strict mode lists every key as required, so null means "none" here too. */
const nullable = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => (v === null ? undefined : v), schema.optional());

/** The final answer's pullRequest field, for both workers' JSON schemas and prompts (#586). */
export const PULL_REQUEST_CHOICE_DESCRIPTION =
  'Set to "none" only when the task says not to open a pull request: the branch is pushed and no pull request is opened. Otherwise leave it out (null).';

/**
 * A run's request to push its branch without opening a pull request (#586): "none". Model-written,
 * so normalized rather than rejected: any other value, null included, is the normal path.
 */
export const pullRequestChoice = z.preprocess(
  (value) => (value === "none" ? "none" : undefined),
  z.literal("none").optional(),
);

/** One pull request's note in a multi-repository run (#537); `workspace` names /workspace. */
export const PullRequestNoteSchema = z
  .object({
    name: z.string().min(1).max(63),
    title: optionalTag,
    description: summaryText(),
    mergeOrder: nullable(z.number().int().min(1).max(99)),
    // This extra repository's branch only, with no pull request (#586).
    pullRequest: pullRequestChoice,
  })
  .strict();
export type PullRequestNote = z.infer<typeof PullRequestNoteSchema>;

const agentOutputFields = {
  schemaVersion: z.literal(CODING_PROTOCOL_VERSION),
  runId: runIdSchema,
  outcome: z.enum(["changes_ready", "no_changes", "budget_exhausted"]),
  summary: summaryText(),
  tests: z.array(testResultSchema).max(MAX_CODING_TESTS),
  // Model-written, so normalized rather than rejected; see normalizeCodingTag.
  tag: optionalTag,
  pullRequests: nullable(z.array(PullRequestNoteSchema).max(MAX_RUN_REPOSITORIES_IN_INPUT)),
  // The conventional-commit subject (see the section above). Model-written too, so each is normalized
  // to a usable value or dropped (null and absent alike), never rejected.
  commitType: z.preprocess(normalizeCommitType, z.enum(COMMIT_TYPES).optional()),
  commitScope: z.preprocess(normalizeCommitScope, z.string().optional()),
  commitTitle: z.preprocess(normalizeCommitTitle, z.string().optional()),
  // The default repository's branch only, with no pull request (#586).
  pullRequest: pullRequestChoice,
};

function redactAgentOutput<
  T extends {
    summary: string;
    tests: { command: string }[];
    tag?: string;
    commitScope?: string;
    commitTitle?: string;
    pullRequests?: { title?: string; description: string }[];
  },
>(value: T): T {
  return {
    ...value,
    ...(value.pullRequests !== undefined
      ? {
          pullRequests: value.pullRequests.map((pr) => ({
            ...pr,
            description: redactTokenShapedValues(pr.description),
            ...(pr.title !== undefined ? { title: redactTokenShapedValues(pr.title) } : {}),
          })),
        }
      : {}),
    summary: redactTokenShapedValues(value.summary),
    tests: value.tests.map((test) => ({ ...test, command: redactTokenShapedValues(test.command) })),
    ...(value.tag !== undefined ? { tag: redactTokenShapedValues(value.tag) } : {}),
    ...(value.commitScope !== undefined ? { commitScope: redactTokenShapedValues(value.commitScope) } : {}),
    ...(value.commitTitle !== undefined ? { commitTitle: redactTokenShapedValues(value.commitTitle) } : {}),
  };
}

/** What the model returns. Strict: it can never carry a worker-written field such as dependencyCache. */
export const CodingAgentOutputSchema = z.object(agentOutputFields).strict().transform(redactAgentOutput);

// ------------------------------------------------------------ dependency cache report

/**
 * The run's dependency cache (src/coding-worker/dependency-cache.mjs), as the worker reports it in
 * result.json and the control plane stores it (CodingRun.dependencyCacheResult, get_run). Worker-
 * written, never model-written: the model's output schema above refuses the key. Only stable codes,
 * repository folder names and bounded numbers; never npm output.
 */
export const MAX_DEPENDENCY_CACHE_PROJECTS = 4;
export const DEPENDENCY_CACHE_OUTCOMES = ["hit", "nearest", "cold", "skipped", "refused"] as const;
export const DEPENDENCY_CACHE_REBUILD_OUTCOMES = ["ok", "failed", "timeout", "skipped", "unsealed"] as const;
const DEPENDENCY_CACHE_CODE = /^[a-z][a-z0-9_]{0,63}$/;
/** "." or up to three folder segments: the proxy's project-path rule (dependency-cache/key.ts). */
export const DEPENDENCY_CACHE_PATH =
  /^(?:\.|[A-Za-z0-9_@+-][A-Za-z0-9._@+-]{0,99}(?:\/[A-Za-z0-9_@+-][A-Za-z0-9._@+-]{0,99}){0,2})$/;
const MAX_DEPENDENCY_CACHE_NUMBER = Number.MAX_SAFE_INTEGER;
const dependencyCacheCount = z.number().int().min(0).max(MAX_DEPENDENCY_CACHE_NUMBER);

const dependencyCacheProjectSchema = z
  .object({
    path: z
      .string()
      .regex(DEPENDENCY_CACHE_PATH)
      .refine((path) => !path.split("/").includes("node_modules")),
    result: z.enum(DEPENDENCY_CACHE_OUTCOMES),
    key: z
      .string()
      .regex(/^[a-z0-9]{1,64}$/)
      .optional(),
    sizeBytes: dependencyCacheCount.optional(),
    restoreMs: dependencyCacheCount.optional(),
    installMs: dependencyCacheCount.optional(),
    reason: z.string().regex(DEPENDENCY_CACHE_CODE).optional(),
    rebuild: z.enum(DEPENDENCY_CACHE_REBUILD_OUTCOMES).optional(),
  })
  .strict();

export const DependencyCacheReportSchema = z
  .object({
    projects: z.array(dependencyCacheProjectSchema).max(MAX_DEPENDENCY_CACHE_PROJECTS),
    /** Projects left out of `projects` (over the cap, or not reportable). */
    omitted: z.number().int().min(1).max(MAX_DEPENDENCY_CACHE_NUMBER).optional(),
    /** Set when no project could be reported at all: a stable code (timeout, internal_error, worker_error, ...). */
    reason: z.string().regex(DEPENDENCY_CACHE_CODE).optional(),
  })
  .strict();

export type DependencyCacheProject = z.infer<typeof dependencyCacheProjectSchema>;
export type DependencyCacheReport = z.infer<typeof DependencyCacheReportSchema>;

const INSTALLED_OUTCOMES: ReadonlySet<string> = new Set(["hit", "nearest", "cold"]);
const RESTORED_OUTCOMES: ReadonlySet<string> = new Set(["hit", "nearest"]);
const MAX_RAW_DEPENDENCY_CACHE_PROJECTS = 1024;

/**
 * Bounds whatever the module (or a tool runner over its socket) returned into a report: projects
 * that don't fit the schema are dropped and counted in `omitted`; past the cap, installed and
 * refused projects are kept ahead of skipped ones, in their original order. A value that isn't a
 * report at all becomes `{ projects: [], reason: "report_invalid" }`. Never throws.
 */
export function sanitizeDependencyCacheReport(value: unknown): DependencyCacheReport {
  const invalid = (): DependencyCacheReport => ({ projects: [], reason: "report_invalid" });
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.projects) || raw.projects.length > MAX_RAW_DEPENDENCY_CACHE_PROJECTS) return invalid();
  if (Object.keys(raw).some((key) => key !== "projects" && key !== "reason" && key !== "omitted")) return invalid();
  const valid: DependencyCacheProject[] = [];
  for (const project of raw.projects) {
    const parsed = dependencyCacheProjectSchema.safeParse(project);
    if (parsed.success) valid.push(parsed.data);
  }
  const kept = valid
    .map((project, index) => ({ project, index, rank: project.result === "skipped" ? 1 : 0 }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, MAX_DEPENDENCY_CACHE_PROJECTS)
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.project);
  const earlier = typeof raw.omitted === "number" && Number.isSafeInteger(raw.omitted) && raw.omitted > 0;
  const omitted = Math.min(
    MAX_DEPENDENCY_CACHE_NUMBER,
    raw.projects.length - kept.length + (earlier ? (raw.omitted as number) : 0),
  );
  const reason = typeof raw.reason === "string" && DEPENDENCY_CACHE_CODE.test(raw.reason) ? raw.reason : undefined;
  return {
    projects: kept,
    ...(omitted > 0 ? { omitted } : {}),
    ...(reason ? { reason } : {}),
  };
}

/** Folders the dependency cache installed (hit, nearest or cold), "." for the repository root. */
export function installedDependencyFolders(report: DependencyCacheReport | undefined): string[] {
  return (report?.projects ?? []).filter((project) => INSTALLED_OUTCOMES.has(project.result)).map((p) => p.path);
}

/** Folders whose node_modules came from a cached snapshot (hit or nearest): the PR body's line. */
export function restoredDependencyFolders(report: DependencyCacheReport | undefined): string[] {
  return (report?.projects ?? []).filter((project) => RESTORED_OUTCOMES.has(project.result)).map((p) => p.path);
}

/** The one line both workers add to the agent's prompt when dependencies were installed; else undefined. */
export function dependencyCacheTaskNote(report: DependencyCacheReport | undefined): string | undefined {
  const folders = installedDependencyFolders(report);
  if (folders.length === 0) return undefined;
  const named = folders.map((path) => (path === "." ? "the repo root" : path)).join(", ");
  return `Dependencies are pre-installed from the committed lockfile in: ${named}. Don't run \`npm ci\` there; add packages with a single install command.`;
}

/**
 * What a worker writes to result.json and the control plane reads back: the model's output plus
 * worker-written fields. `dependencyCache` is written only on a run whose input asked for it, so an
 * older control plane never sees the key; a malformed one is bounded (sanitizeDependencyCacheReport)
 * rather than failing the run.
 */
export const CodingWorkerOutputSchema = z
  .object({
    ...agentOutputFields,
    dependencyCache: z
      .unknown()
      .optional()
      .transform((value) => (value === undefined ? undefined : sanitizeDependencyCacheReport(value))),
  })
  .strict()
  .transform(({ dependencyCache, ...value }) => ({
    ...redactAgentOutput(value),
    ...(dependencyCache !== undefined ? { dependencyCache } : {}),
  }));

/** A branch page or compare link Wardby built from the repository and branch: https, bounded. */
const branchLinkSchema = z
  .string()
  .max(8192)
  .url()
  .refine((value) => value.startsWith("https://"), "must be an https URL");

const pullRequestUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.hostname.toLowerCase() === "github.com" &&
        !url.port &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    } catch {
      return false;
    }
  }, "must be an uncredentialed github.com URL");

export const CodingRunResultSchema = z
  .object({
    schemaVersion: z.literal(CODING_PROTOCOL_VERSION),
    outcome: z.enum(["pull_request_opened", "pull_request_updated", "branch_pushed", "no_changes", "budget_exhausted"]),
    repository: repositorySchema,
    baseRef: CodingBaseRefSchema,
    headRef: CodingBaseRefSchema.optional(),
    commitSha: z
      .string()
      .regex(/^[0-9a-fA-F]{40}$/)
      .transform((value) => value.toLowerCase())
      .optional(),
    pullRequestUrl: pullRequestUrlSchema.optional(),
    pullRequestNumber: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    // A branch pushed with no pull request (#586): the remote's page for it, and where to open one.
    branchUrl: branchLinkSchema.optional(),
    compareUrl: branchLinkSchema.optional(),
    summary: summaryText(),
    tests: z.array(testResultSchema).max(MAX_CODING_TESTS),
    usage: usageSchema,
    tag: tagSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    const prFields = [value.headRef, value.commitSha, value.pullRequestUrl, value.pullRequestNumber];
    const isPrOutcome = value.outcome === "pull_request_opened" || value.outcome === "pull_request_updated";
    if (isPrOutcome && prFields.some((field) => field === undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "a PR outcome requires all PR fields" });
    }
    if (value.outcome === "branch_pushed") {
      if (value.headRef === undefined || value.commitSha === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "a pushed-branch outcome requires headRef and commitSha",
        });
      }
      if (value.pullRequestUrl !== undefined || value.pullRequestNumber !== undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "a pushed-branch outcome has no pull request" });
      }
    } else if (!isPrOutcome && prFields.some((field) => field !== undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "non-PR outcomes must not include PR fields" });
    }
    if (value.pullRequestUrl && value.pullRequestNumber) {
      const expected = `https://github.com/${value.repository}/pull/${value.pullRequestNumber}`;
      if (value.pullRequestUrl !== expected) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["pullRequestUrl"],
          message: "must match repository and PR number",
        });
      }
    }
  })
  .transform((value) => ({
    ...value,
    summary: redactTokenShapedValues(value.summary),
    tests: value.tests.map((test) => ({ ...test, command: redactTokenShapedValues(test.command) })),
    ...(value.tag !== undefined ? { tag: redactTokenShapedValues(value.tag) } : {}),
  }));

export type CodingTaskInput = z.infer<typeof CodingTaskInputSchema>;
export type CodingAgentOutput = z.infer<typeof CodingAgentOutputSchema>;
export type CodingWorkerOutput = z.infer<typeof CodingWorkerOutputSchema>;
export type CodingRunResult = z.infer<typeof CodingRunResultSchema>;

/** Parses stored worker output into the only coding result shape callers may receive. */
export function publicCodingRunResult(value: unknown): CodingRunResult | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = CodingRunResultSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Bounded body: as `[\s\S]*?` every `-----BEGIN …` with no `END` after it
 * scanned to end of input (131 ms per 200 KB, quadratic in the number of
 * BEGINs). 6 KiB covers an RSA-4096 key.
 */
const PEM_PRIVATE_KEY =
  /-----BEGIN (?:[A-Z ]{1,32} )?PRIVATE KEY-----[\s\S]{0,6144}?-----END (?:[A-Z ]{1,32} )?PRIVATE KEY-----/g;

const TOKEN_PATTERNS = [
  // Not after a letter or digit: "task-…", "risk-…" and "disk-…" words are
  // not keys, and redacting them garbled run output and failed knowledge
  // checks on file names such as "mcp-task-cancellation-stamp.md".
  /(?<![A-Za-z0-9])sk-(?:ant-)?[A-Za-z0-9_-]{16,}/gi,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  /rrp_[A-Za-z0-9_-]{32,}/g,
  // A coding run's MCP token (src/coding/mcp-token.ts).
  /rmt_[A-Za-z0-9_-]{20,}/g,
  /rv[a-z]_[0-9a-f-]{36}\.[A-Za-z0-9_-]{20,}/gi,
  // A JWT — an IdP access/ID token in delegating auth mode, and what a JWKS or
  // token-exchange failure is most likely to quote back. The HEADER segment is
  // bounded because something does follow it: the literal `\.`. `-` is in the
  // class but is not a word character, so `\b` matches before every `eyJ` that
  // follows a hyphen, and each of those starts scanned the whole remaining run
  // hunting for a dot that never comes — `"eyJ-".repeat(50_000)` took 13.7 s.
  // Bounded, 64 ms. 512 is far above any real JOSE header; the later segments
  // stay generous because a long payload is a real shape.
  /\beyJ[A-Za-z0-9_-]{8,512}\.[A-Za-z0-9_-]{8,8192}(?:\.[A-Za-z0-9_-]{1,8192})?/g,
  // Google OAuth access tokens (workload identity, GCS, Vertex). Open-ended is
  // safe HERE and the reason does not generalise: nothing follows the final
  // group, so the greedy run simply succeeds and consumes instead of
  // backtracking (re-measured on separator-run shapes, not space-separated
  // ones: `("ya29." + "a"*20 + "-").repeat(7_700)` stays under 5 ms).
  /\bya29\.[A-Za-z0-9._-]{10,}/g,
  // An AWS secret access key only in key=value form: the bare 40-char shape is
  // indistinguishable from a git commit sha and would redact half of every
  // workspace error. The separator runs are BOUNDED — as `["'\s]*` this was
  // quadratic (21 s on 200 KB of spaces, because the lookbehind rescans the
  // whole preceding whitespace run at every position).
  /(?<=(?:aws_)?secret_?access_?key["'\s]{0,8}[:=]["'\s]{0,8})[A-Za-z0-9/+=]{16,4096}/gi,
  PEM_PRIVATE_KEY,
];

/**
 * Credentials in a URL's userinfo, where the password need not look like a
 * token. Every run here is bounded: as `[a-z0-9+.-]*` the scheme alone made
 * this quadratic — at every start position the engine consumed the whole
 * remaining lowercase/digit run before failing on `://`, so 200 KB of plain
 * lowercase text (no URL, no `@`, no `:` needed) took 20.5 s and stalled the
 * single-threaded control plane. Bounded, the same input takes 18 ms.
 */
const URL_CREDENTIALS = /([a-z][a-z0-9+.-]{0,31}:\/\/)[^/\s:@]{1,512}:[^/\s@]{1,512}@/gi;

/**
 * The longest span any pattern that needs a trailing anchor can match — URL
 * userinfo (1 061 chars) and a PEM block (6 262). `redactAndTruncate` relies on
 * it: see there. Exported with the patterns themselves so the invariant is
 * TESTED, not merely documented — raising a bound below without raising this
 * fails `protocol.test.ts`'s max-span test rather than silently breaking the
 * window argument.
 */
export const MAX_REDACTED_SPAN = 8 * 1024;

/**
 * The patterns that cannot match at all without their trailing anchor (`@`,
 * `-----END …`), which is exactly the property that makes them, and only them,
 * sensitive to the truncation window.
 */
export const TRAILING_ANCHORED_PATTERNS = { urlCredentials: URL_CREDENTIALS, pemPrivateKey: PEM_PRIVATE_KEY };

export function redactTokenShapedValues(value: string): string {
  const redacted = TOKEN_PATTERNS.reduce((text, pattern) => text.replace(pattern, "[REDACTED]"), value);
  return redacted.replace(URL_CREDENTIALS, "$1[REDACTED]@");
}

/**
 * Redact, then truncate to `limit` — for callers that keep only a prefix of a
 * potentially huge string (git output is capped at 2 MiB, an error message is
 * unbounded). Redacting first is the security-critical half: truncating first
 * could cut a credential in two and log the front of it.
 *
 * Scanning megabytes to keep 8 KiB is wasted event-loop time, so redaction runs
 * over `limit + MAX_REDACTED_SPAN` characters instead of the whole string. That
 * is safe because a credential with any character inside `limit` lies entirely
 * within that window: the two patterns that need a trailing anchor to match at
 * all (URL userinfo, PEM) are bounded well under `MAX_REDACTED_SPAN`, and every
 * open-ended pattern still matches — and so still redacts — the part of the
 * secret that falls inside the window. Whatever lies beyond the window is
 * dropped, not logged.
 */
export function redactAndTruncate(value: string, limit: number): string {
  return redactTokenShapedValues(value.slice(0, limit + MAX_REDACTED_SPAN)).slice(0, limit);
}

function parseJsonWithoutDuplicateKeys(text: string, maxBytes = MAX_CODING_ARTIFACT_BYTES): unknown {
  if (byteLength(text) > maxBytes) throw new Error("coding_artifact_size_limit");
  let offset = 0;

  const whitespace = () => {
    while (/\s/.test(text[offset] ?? "")) offset += 1;
  };
  const string = (): string => {
    const start = offset;
    if (text[offset++] !== '"') throw new Error("coding_artifact_invalid_json");
    while (offset < text.length) {
      const character = text[offset++];
      if (character === '"') {
        try {
          return JSON.parse(text.slice(start, offset)) as string;
        } catch {
          throw new Error("coding_artifact_invalid_json");
        }
      }
      if (character === "\\") offset += 1;
      else if (character.charCodeAt(0) < 0x20) throw new Error("coding_artifact_invalid_json");
    }
    throw new Error("coding_artifact_invalid_json");
  };
  const value = (depth = 0): void => {
    if (depth > MAX_JSON_NESTING_DEPTH) throw new Error("coding_artifact_nesting_limit");
    whitespace();
    if (text[offset] === "{") {
      offset += 1;
      whitespace();
      const keys = new Set<string>();
      if (text[offset] === "}") {
        offset += 1;
        return;
      }
      for (;;) {
        whitespace();
        const key = string();
        if (keys.has(key)) throw new Error(`coding_artifact_duplicate_key:${key}`);
        keys.add(key);
        whitespace();
        if (text[offset++] !== ":") throw new Error("coding_artifact_invalid_json");
        value(depth + 1);
        whitespace();
        const separator = text[offset++];
        if (separator === "}") return;
        if (separator !== ",") throw new Error("coding_artifact_invalid_json");
      }
    }
    if (text[offset] === "[") {
      offset += 1;
      whitespace();
      if (text[offset] === "]") {
        offset += 1;
        return;
      }
      for (;;) {
        value(depth + 1);
        whitespace();
        const separator = text[offset++];
        if (separator === "]") return;
        if (separator !== ",") throw new Error("coding_artifact_invalid_json");
      }
    }
    if (text[offset] === '"') {
      string();
      return;
    }
    const token = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(offset));
    if (!token) throw new Error("coding_artifact_invalid_json");
    offset += token[0].length;
  };

  value();
  whitespace();
  if (offset !== text.length) throw new Error("coding_artifact_invalid_json");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("coding_artifact_invalid_json");
  }
}

export function parseCodingTaskInputJson(text: string): CodingTaskInput {
  return CodingTaskInputSchema.parse(parseJsonWithoutDuplicateKeys(text, MAX_CODING_INPUT_BYTES));
}

export function parseCodingAgentOutputJson(text: string): CodingAgentOutput {
  return CodingAgentOutputSchema.parse(parseJsonWithoutDuplicateKeys(text));
}

/** The control plane's read of a worker's result.json (see CodingWorkerOutputSchema). */
export function parseCodingWorkerOutputJson(text: string): CodingWorkerOutput {
  return CodingWorkerOutputSchema.parse(parseJsonWithoutDuplicateKeys(text));
}

export function parseCodingRunResultJson(text: string): CodingRunResult {
  return CodingRunResultSchema.parse(parseJsonWithoutDuplicateKeys(text));
}

export const PLAN_FILES_ERRORS = [
  "plan_too_large",
  "plan_folder_invalid",
  "plan_files_failed",
  "plan_tool_unavailable",
] as const;
export type PlanFilesError = (typeof PLAN_FILES_ERRORS)[number];

const planOkSchema = z
  .object({
    schemaVersion: z.literal(CODING_PROTOCOL_VERSION),
    runId: runIdSchema,
    status: z.literal("ok"),
    files: z.array(PlanFileWireSchema).max(PLAN_FILES_LIMITS.maxFiles),
    skipped: z.array(z.string().refine(isSafePlanPath)).max(PLAN_FILES_LIMITS.maxSkipped),
    skippedUnnamed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  })
  .strict()
  .superRefine((value, ctx) => refinePlanFiles(value.files, ctx, ["files"]));
const planErrorSchema = z
  .object({
    schemaVersion: z.literal(CODING_PROTOCOL_VERSION),
    runId: runIdSchema,
    status: z.literal("error"),
    error: z.enum(PLAN_FILES_ERRORS),
  })
  .strict();

/** What a worker writes to PLAN_FILES_ARTIFACT; the control plane parses it again (untrusted bytes). */
export const CodingPlanFilesOutputSchema = z.union([planOkSchema, planErrorSchema]);
export type CodingPlanFilesOutput = z.infer<typeof CodingPlanFilesOutputSchema>;

export function parsePlanFilesOutputJson(text: string): CodingPlanFilesOutput {
  return CodingPlanFilesOutputSchema.parse(parseJsonWithoutDuplicateKeys(text, MAX_PLAN_FILES_WIRE_BYTES));
}
