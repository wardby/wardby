/**
 * The admin viewer API's contract (docs/viewer-api.md). Every response and
 * live event the API sends is defined here; build-schemas.ts publishes them as
 * JSON Schema under src/viewer/schemas/, which the viewer app generates its
 * types from (it never imports server source). Change a shape here, run
 * `npm run build:viewer-schemas`, and commit the regenerated files.
 */
import { z } from "zod";
import { REVIEW_STATES } from "../core/documents/review-state.js";
import { legacyJsonSchema } from "../core/zod-json-schema.js";

export const RunStatusSchema = z.enum([
  "pending",
  "running",
  "succeeded",
  "failed",
  "refused",
  "lost",
  "budget_exhausted",
  "cancelled",
]);

/** What started a run, resolved for display. A sub-agent run's cause is its parent (parentRunId). */
export const RunTriggerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("manual") }),
  z.object({ kind: z.literal("scheduled"), schedule: z.string().nullable() }),
  z.object({ kind: z.literal("webhook") }),
  z.object({ kind: z.literal("subagent") }),
  z.object({
    kind: z.literal("code_host"),
    provider: z.string(),
    repository: z.string(),
    number: z.number().int().nullable(),
    event: z.enum(["review", "mention"]),
  }),
  /** `url`: the issue's page on the tracker, or null when the server has no site configured for it. */
  z.object({ kind: z.literal("issue"), provider: z.string(), issueKey: z.string(), url: z.string().nullable() }),
  z.object({ kind: z.literal("host_event") }),
  /** Started by sending a document's comment threads to its agent. */
  z.object({ kind: z.literal("comment") }),
  /** Started by a plan's approval (onApproved "build", a `build ticket` command, or the next ticket of the chain). */
  z.object({ kind: z.literal("plan_approved") }),
  /** Started by a review action (a person's decision on a document or set) that reached a router agent. */
  z.object({ kind: z.literal("review_action") }),
]);

/** When the outcome happened (PR opened, comment last updated, check completed); null while a check is pending. */
const OutcomeAtSchema = z.string().nullable();

export const OutcomeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pull_request"),
    provider: z.string(),
    repository: z.string(),
    number: z.number().int(),
    url: z.string(),
    state: z.string().nullable(),
    at: OutcomeAtSchema,
  }),
  z.object({
    kind: z.literal("code_host_comment"),
    provider: z.string(),
    repository: z.string(),
    number: z.number().int(),
    at: OutcomeAtSchema,
  }),
  /** `url` opens the issue at wardby's comment, or null when the server has no site configured for it. */
  z.object({
    kind: z.literal("issue_comment"),
    provider: z.string(),
    issueKey: z.string(),
    url: z.string().nullable(),
    at: OutcomeAtSchema,
  }),
  z.object({
    kind: z.literal("check"),
    provider: z.string(),
    repository: z.string(),
    number: z.number().int().nullable(),
    completed: z.boolean(),
    at: OutcomeAtSchema,
  }),
]);

export const ServiceStatusSchema = z.object({
  name: z.string(),
  state: z.enum(["pending", "probing", "ready", "failed"]),
  attempts: z.number().int().nullable(),
  reason: z.string().nullable(),
  readyAt: z.string().nullable(),
  failedAt: z.string().nullable(),
  createdAt: z.string(),
});

export const GraphRunSchema = z.object({
  id: z.string(),
  parentRunId: z.string().nullable(),
  agentId: z.string(),
  agentName: z.string(),
  agentKind: z.enum(["native", "coding"]),
  /** The coding run's model, else the agent's. */
  model: z.string(),
  /** The coding worker (e.g. `codex`, `claude-code`); null for native runs. */
  codingProvider: z.string().nullable(),
  /** Where a native run executed, snapshotted at start; null for coding runs and runs from before the field existed. */
  nativeExecutionMode: z.enum(["control-plane", "sandbox"]).nullable(),
  /** The warm pool worker (container or pod name) a sandbox run claimed, while its record lasts; null otherwise. */
  warmWorkerName: z.string().nullable(),
  status: RunStatusSchema,
  trigger: RunTriggerSchema,
  turns: z.number().int(),
  tokensIn: z.number().int(),
  tokensOut: z.number().int(),
  costUsd: z.number(),
  budgetUsd: z.number(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  heartbeatAt: z.string().nullable(),
  outcomes: z.array(OutcomeSchema),
  /** The services a coding run was started with, recorded or not; empty for native runs. */
  declaredServices: z.array(z.object({ name: z.string(), version: z.string() })),
  /** Recorded readiness of the run's services (none before status tracking existed). */
  services: z.array(ServiceStatusSchema),
});

export const BudgetGroupSpendSchema = z.object({
  id: z.string(),
  name: z.string(),
  dailyBudgetUsd: z.number().nullable(),
  spentTodayUsd: z.number(),
});

export const GraphSnapshotSchema = z.object({
  generatedAt: z.string(),
  since: z.string(),
  limit: z.number().int(),
  truncated: z.boolean(),
  runs: z.array(GraphRunSchema),
  spend: z.object({ todayUsd: z.number(), groups: z.array(BudgetGroupSpendSchema) }),
});

/**
 * One recorded run step (docs/viewer-api.md): a tool call or what the model said, one line. Stored
 * already redacted (src/core/run-steps/writer.ts); a step's call id and detail text are never sent.
 */
export const RunStepSchema = z.object({
  seq: z.number().int(),
  at: z.string(),
  kind: z.enum(["tool", "said"]),
  /** The tool's display name (`Bash`, `Edit`, `mcp:<tool>`); null for said. */
  tool: z.string().nullable(),
  summary: z.string(),
  /** `ok`, `error` or `exit N` once the result is back; null until then and for said. */
  status: z.string().nullable(),
});

export const RunDetailSchema = GraphRunSchema.extend({
  error: z.string().nullable(),
  finalText: z.string().nullable(),
  childRunIds: z.array(z.string()),
  /** The run's newest steps (at most 200), oldest first; see `stepsOmitted` for earlier ones. */
  steps: z.array(RunStepSchema),
  /** Earlier recorded steps not included in `steps`. */
  stepsOmitted: z.number().int(),
  /** Steps past the per-run limit, never recorded. */
  stepsDropped: z.number().int(),
  request: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Untrusted text: what the run was asked to do (its task from a caller, webhook, issue or lead), without the agent's standing instructions. The agent's secret values and token-shaped values are masked. At most the first 8,000 characters; see requestTruncated. Null when the run has none or it can't be checked for secrets. Absent from servers older than 0.9.6.",
    ),
  requestTruncated: z
    .boolean()
    .optional()
    .describe("True when request is only the first 8,000 characters of a longer text."),
  coding: z
    .object({
      provider: z.string(),
      repository: z.string(),
      baseRef: z.string(),
      headRef: z.string(),
      queuedAt: z.string().nullable(),
      failureCategory: z.string().nullable(),
      services: z.array(
        z.object({
          name: z.string(),
          version: z.string(),
          image: z.string(),
          envNames: z.array(z.string()),
        }),
      ),
      repositories: z
        .array(
          z.object({
            name: z.string(),
            access: z.enum(["read", "write"]),
            asRemote: z.boolean(),
            repository: z.string(),
            requestedRef: z.string().nullable(),
            resolvedSha: z.string().nullable(),
            pullRequestNumber: z.number().int().nullable(),
            pullRequestUrl: z.string().nullable(),
            resultBranch: z.string().nullable(),
            outcome: z.string().nullable(),
          }),
        )
        .describe(
          "The other repositories of a multi-repository coding run, in order (the default repository is `repository` above, with its pull request in `result`); empty for a single-repository run. Absent from servers older than the release that added it.",
        ),
    })
    .nullable(),
});

export const ViewerEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("run"),
    runId: z.string(),
    parentRunId: z.string().nullable(),
    agentId: z.string(),
    status: RunStatusSchema,
    turns: z.number().int(),
    tokensIn: z.number().int(),
    tokensOut: z.number().int(),
    costUsd: z.number(),
    finishedAt: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("service"),
    runId: z.string(),
    name: z.string(),
    state: z.enum(["pending", "probing", "ready", "failed"]),
    attempts: z.number().int().nullable(),
  }),
  z.object({
    kind: z.literal("outcome"),
    runId: z.string(),
    /** Which table changed (the viewer NOTIFY trigger names them). */
    source: z.enum(["pull_request", "host_status", "issue_status", "host_check"]),
  }),
  /** A run recorded a step, or a step's status arrived (the RunStep NOTIFY trigger). */
  z.object({
    kind: z.literal("step"),
    runId: z.string(),
    seq: RunStepSchema.shape.seq,
    stepKind: RunStepSchema.shape.kind,
    tool: RunStepSchema.shape.tool,
    summary: RunStepSchema.shape.summary,
    status: RunStepSchema.shape.status,
    at: RunStepSchema.shape.at,
  }),
]);

export type RunTriggerInfo = z.infer<typeof RunTriggerSchema>;
export type Outcome = z.infer<typeof OutcomeSchema>;
export type ServiceStatus = z.infer<typeof ServiceStatusSchema>;
export type GraphRun = z.infer<typeof GraphRunSchema>;
export type GraphSnapshot = z.infer<typeof GraphSnapshotSchema>;
export type RunDetail = z.infer<typeof RunDetailSchema>;
export type RunStepView = z.infer<typeof RunStepSchema>;
export type ViewerEvent = z.infer<typeof ViewerEventSchema>;

/** How this deployment runs coding jobs, for the desktop viewer's Infrastructure view (GET /admin/api/infra). */
export const InfraInfoSchema = z.object({
  launcher: z.enum(["local", "docker", "kubernetes", "substrate"]),
  kubernetes: z
    .object({
      namespace: z.string(),
      platform: z.string(),
      runtimeClass: z.string().nullable(),
      proxyService: z.string(),
      runLabel: z.string(),
      runLabelHashChars: z.number().int(),
      componentLabel: z.record(z.string(), z.string()),
      managedByLabel: z.record(z.string(), z.string()),
    })
    .nullable(),
  /** How sandbox-mode native agents run; null when NATIVE_SANDBOX_LAUNCHER is unset. */
  native: z
    .object({
      launcher: z.enum(["docker", "kubernetes", "substrate"]),
      /** Idle workers kept ready for runs to claim (0 = no pool). */
      warmPoolSize: z.number().int(),
      kubernetes: z
        .object({
          namespace: z.string(),
          runtimeClass: z.string().nullable(),
          runLabel: z.string(),
          componentLabel: z.record(z.string(), z.string()),
          warmPoolLabel: z.record(z.string(), z.string()),
          warmWorkerLabel: z.string(),
        })
        .nullable(),
      /** NATIVE_SANDBOX_LAUNCHER=substrate: the atespace and the worker template's name; null otherwise. */
      substrate: z.object({ atespace: z.string(), template: z.string() }).nullable(),
    })
    .nullable(),
});
export type InfraInfo = z.infer<typeof InfraInfoSchema>;

/**
 * The documents and designs the signed-in admin owns or was granted read access to (GET /admin/api/documents).
 * Metadata only: never content or comments. `mine` is ownership by the caller.
 * `reviewState` is the document review state (help: document-review).
 */
export const DocumentListSchema = z.object({
  documents: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      kind: z.enum(["document", "design"]),
      mine: z.boolean(),
      agent: z.object({ id: z.string(), name: z.string() }).nullable(),
      repository: z.string().nullable(),
      path: z.string().nullable(),
      updatedAt: z.string(),
      latestVersion: z.number().int(),
      /** The document review state (help: document-review). */
      reviewState: z.enum(REVIEW_STATES),
      /** Working | waiting | closed | archived, from the review state (#721). */
      superState: z.enum(["working", "waiting", "closed", "archived"]),
      /** Accepted | declined | finished | replaced once closed; else null. */
      outcome: z.enum(["accepted", "declined", "finished", "replaced"]).nullable(),
      /** Who declined it: "person", or "choice" (another option was chosen); null unless it is declined. */
      declinedBy: z.enum(["person", "choice"]).nullable(),
      /** The page that opens it: "/d/<id>", relative to the server's origin. */
      pagePath: z.string(),
    }),
  ),
  truncated: z.boolean(),
});
export type DocumentList = z.infer<typeof DocumentListSchema>;

export const VIEWER_SCHEMAS = {
  "graph-snapshot": GraphSnapshotSchema,
  "run-detail": RunDetailSchema,
  "viewer-event": ViewerEventSchema,
  "infra-info": InfraInfoSchema,
  "document-list": DocumentListSchema,
} as const;

/** A viewer schema's JSON Schema (draft-07 keywords, no `$schema`), as the published files spell it. */
export function viewerJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = legacyJsonSchema(z.toJSONSchema(schema, { target: "draft-07", io: "output" })) as Record<
    string,
    unknown
  >;
  delete json.$schema;
  return json;
}
