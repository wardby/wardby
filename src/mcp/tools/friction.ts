/**
 * Friction report MCP tools (#840). report_friction lets an agent working for a wardby user record where it got
 * stuck; list_friction_reports shows a caller their own reports (every reporter's with admin:view);
 * update_friction_report is an admin's triage. The rules, redaction included, live in core/friction/reports.ts.
 *
 * Secret values: when the report names an agent or run the caller can read, that agent's secret values are
 * loaded and every free-text field is redacted against them by exact value before it is stored; token-shaped
 * values are always redacted. The values themselves never leave this handler.
 */
import type { FrictionReport } from "#prisma";
import { check } from "../../authz/index.js";
import { principalNames } from "../../core/documents/comments.js";
import {
  FRICTION_ATTEMPT_RESULTS,
  FRICTION_IMPACTS,
  FRICTION_LIMITS,
  FRICTION_OUTCOMES,
  FRICTION_SOURCES,
  FRICTION_STATUSES,
  FrictionError,
  MAX_LIST_LIMIT,
  SUGGESTED_FRICTION_LABELS,
  createFrictionReport,
  listFrictionReports,
  triageFrictionReport,
  type FrictionAttempt,
  type FrictionImpact,
  type FrictionOutcome,
  type FrictionSource,
  type FrictionStatus,
} from "../../core/friction/reports.js";
import { loadAgentSecretValues } from "../../core/secret-guard.js";
import type { McpRequestContext } from "../context.js";
import { McpError } from "../errors.js";
import { requireAgentAccess } from "../auth/access.js";
import type { WardbyMcpServer } from "../server.js";
import { textResult } from "./text-result.js";

const STATUS: Record<FrictionError["code"], number> = {
  invalid_field: 400,
  too_many_reports: 429,
  report_not_found: 404,
};

function toMcpError(err: unknown): unknown {
  if (!(err instanceof FrictionError)) return err;
  return new McpError(STATUS[err.code], err.message);
}

const text = (maxLength: number, description: string) => ({ type: "string", maxLength, description });

interface ReportArgs {
  summary: string;
  struggle: string;
  outcome: FrictionOutcome;
  impact: FrictionImpact;
  labels?: string[];
  attempts?: FrictionAttempt[];
  suggestion?: string;
  toolName?: string;
  errorCode?: string;
  runId?: string;
  agentId?: string;
  documentId?: string;
  helpArticleIds?: string[];
  model?: string;
}

interface ListArgs {
  all?: boolean;
  id?: string;
  status?: FrictionStatus;
  label?: string;
  outcome?: FrictionOutcome;
  source?: FrictionSource;
  since?: string;
  limit?: number;
  cursor?: string;
}

interface UpdateArgs {
  id: string;
  status?: FrictionStatus;
  addLabels?: string[];
  removeLabels?: string[];
  triageNote?: string | null;
  issueUrl?: string | null;
}

/**
 * The agent whose secret values the report is redacted against: the run's agent, or the named agent. The caller
 * must be able to read it (404 otherwise, as for any agent tool). Both named and different = refused.
 */
async function linkedAgentId(ctx: McpRequestContext, args: Pick<ReportArgs, "runId" | "agentId">) {
  let agentId = args.agentId;
  if (args.runId) {
    const run = await ctx.db.run.findUnique({ where: { id: args.runId }, select: { agentId: true } });
    if (!run) throw new McpError(404, `Run "${args.runId}" was not found.`);
    if (agentId && agentId !== run.agentId) {
      throw new McpError(400, `Run "${args.runId}" belongs to a different agent than agentId.`);
    }
    agentId = run.agentId;
  }
  if (!agentId) return undefined;
  await requireAgentAccess(ctx, agentId, "read");
  return agentId;
}

async function linkedSecretValues(ctx: McpRequestContext, agentId: string | undefined): Promise<string[]> {
  if (!agentId) return [];
  const named = await loadAgentSecretValues(ctx.db, ctx.providers.secrets, agentId);
  return named.flatMap((n) => n.values);
}

function view(report: FrictionReport, names: Map<string, string>) {
  return {
    id: report.id,
    createdAt: report.createdAt.toISOString(),
    source: report.source,
    reporter: { id: report.reporterId, name: names.get(report.reporterId) ?? null },
    clientId: report.clientId,
    model: report.clientModel,
    summary: report.summary,
    labels: report.labels,
    struggle: report.struggle,
    attempts: report.attempts,
    outcome: report.outcome,
    impact: report.impact,
    suggestion: report.suggestion,
    links: {
      toolName: report.toolName,
      errorCode: report.errorCode,
      runId: report.runId,
      agentId: report.agentId,
      documentId: report.documentId,
      helpArticleIds: report.helpArticleIds,
    },
    triage: {
      status: report.status,
      note: report.triageNote,
      issueUrl: report.issueUrl,
      triagedBy: report.triagedById ? { id: report.triagedById, name: names.get(report.triagedById) ?? null } : null,
      triagedAt: report.triagedAt?.toISOString() ?? null,
    },
  };
}

async function views(ctx: McpRequestContext, reports: FrictionReport[]) {
  const ids = reports.flatMap((r) => [r.reporterId, ...(r.triagedById ? [r.triagedById] : [])]);
  const names = await principalNames(ctx.db, ids);
  return reports.map((r) => view(r, names));
}

export function registerFrictionTools(mcp: WardbyMcpServer): void {
  mcp.registerTool<ReportArgs>({
    name: "report_friction",
    description:
      "Record friction you hit while working for this Wardby user, so the people who run Wardby can fix the cause. " +
      "Call it after you needed a workaround, or gave up, because of an agent, a tool, an MCP tool, the docs, " +
      "access, the sandbox or a budget. Say what you were trying to do and what went wrong (struggle), each " +
      "workaround you tried and whether it worked (attempts), and how it ended (outcome). Add labels (suggested: " +
      `${SUGGESTED_FRICTION_LABELS.join(", ")}; any lowercase label is accepted). Link the run, agent, tool or ` +
      "error code when you have one. Wardby records you and the time itself. Never include secret values: " +
      "token-shaped text, and the linked agent's secret values, are replaced with [REDACTED] before the report is " +
      "saved. Returns the report's id.",
    permission: "agents:read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["summary", "struggle", "outcome", "impact"],
      properties: {
        summary: text(FRICTION_LIMITS.summary, "One line on what got in the way."),
        struggle: text(FRICTION_LIMITS.struggle, "What you were trying to do, and what went wrong."),
        outcome: {
          type: "string",
          enum: [...FRICTION_OUTCOMES],
          description: "worked_around: you got past it; blocked: you could not finish; gave_up: you stopped trying.",
        },
        impact: {
          type: "string",
          enum: [...FRICTION_IMPACTS],
          description: "minor: a small detour; slowed: it cost real time; blocked: the work could not be done.",
        },
        labels: {
          type: "array",
          maxItems: FRICTION_LIMITS.labels,
          items: { type: "string", maxLength: FRICTION_LIMITS.label },
          description: `Up to ${FRICTION_LIMITS.labels} short labels, e.g. ${SUGGESTED_FRICTION_LABELS.join(", ")}.`,
        },
        attempts: {
          type: "array",
          maxItems: FRICTION_LIMITS.attempts,
          description: "Each workaround you tried, in order.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["what", "result"],
            properties: {
              what: text(FRICTION_LIMITS.attemptWhat, "What you tried."),
              result: { type: "string", enum: [...FRICTION_ATTEMPT_RESULTS] },
            },
          },
        },
        suggestion: text(FRICTION_LIMITS.suggestion, "What would have helped: a better error, a tool, a doc."),
        toolName: text(FRICTION_LIMITS.toolName, "The tool or MCP tool involved, if any."),
        errorCode: text(FRICTION_LIMITS.errorCode, "The error code you got, if any."),
        runId: text(FRICTION_LIMITS.id, "The Wardby run involved, if any. You must be able to read its agent."),
        agentId: text(FRICTION_LIMITS.id, "The Wardby agent involved, if any. You must be able to read it."),
        documentId: text(FRICTION_LIMITS.id, "The Wardby document involved, if any."),
        helpArticleIds: {
          type: "array",
          maxItems: FRICTION_LIMITS.helpArticleIds,
          items: { type: "string", maxLength: FRICTION_LIMITS.id },
          description: "Ids of help articles you read (get_help_article) while stuck.",
        },
        model: text(FRICTION_LIMITS.clientModel, "The model you run on, if you know it."),
      },
    },
    handler: async (args, ctx) => {
      const agentId = await linkedAgentId(ctx, args);
      const secretValues = await linkedSecretValues(ctx, agentId);
      const identity = ctx.tokenIdentity ?? {};
      try {
        const report = await createFrictionReport(
          ctx.db,
          {
            source: "agent",
            reporterId: ctx.principal.id,
            clientId: identity.client_id ?? identity.azp ?? identity.cid ?? null,
            secretValues,
          },
          { ...args, agentId, clientModel: args.model },
        );
        return textResult({
          id: report.id,
          status: report.status,
          createdAt: report.createdAt.toISOString(),
          labels: report.labels,
          message: "Thanks: your friction report is saved for the people who run Wardby to triage.",
        });
      } catch (err) {
        throw toMcpError(err);
      }
    },
  });

  mcp.registerTool<ListArgs>({
    name: "list_friction_reports",
    description:
      "List friction reports, newest first: your own, or every reporter's with all: true (needs admin:view). " +
      "Filter by status, label, outcome, source or since (an ISO date-time); give id for one report. Pages with " +
      "limit and cursor (the last id of the previous page).",
    permission: "agents:read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        all: { type: "boolean", description: "Every reporter's reports (needs admin:view)." },
        id: { type: "string", maxLength: FRICTION_LIMITS.id },
        status: { type: "string", enum: [...FRICTION_STATUSES] },
        label: { type: "string", maxLength: FRICTION_LIMITS.label },
        outcome: { type: "string", enum: [...FRICTION_OUTCOMES] },
        source: { type: "string", enum: [...FRICTION_SOURCES] },
        since: { type: "string", format: "date-time" },
        limit: { type: "integer", minimum: 1, maximum: MAX_LIST_LIMIT },
        cursor: { type: "string", maxLength: FRICTION_LIMITS.id },
      },
    },
    handler: async (args, ctx) => {
      if (args.all && check(ctx, ["admin:view"]) !== null) {
        throw new McpError(403, "Listing every reporter's friction reports needs admin:view.");
      }
      const since = args.since ? new Date(args.since) : undefined;
      if (since && Number.isNaN(since.getTime())) throw new McpError(400, "since must be an ISO date-time.");
      try {
        const reports = await listFrictionReports(ctx.db, {
          reporterId: args.all ? undefined : ctx.principal.id,
          id: args.id,
          status: args.status,
          label: args.label,
          outcome: args.outcome,
          source: args.source,
          since,
          limit: args.limit,
          cursor: args.cursor,
        });
        const limit = args.limit ?? 50;
        return textResult({
          reports: await views(ctx, reports),
          nextCursor: reports.length === limit ? reports[reports.length - 1].id : null,
        });
      } catch (err) {
        throw toMcpError(err);
      }
    },
  });

  mcp.registerTool<UpdateArgs>({
    name: "update_friction_report",
    description:
      "Triage a friction report (admins): set its status (new, triaged, fixed, wont_fix, duplicate), add or " +
      "remove labels, write a triage note, or link the tracking issue (issueUrl). null clears the note or the " +
      "link. Records you and the time as its last triage.",
    permission: "agents:admin",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: { type: "string", maxLength: FRICTION_LIMITS.id },
        status: { type: "string", enum: [...FRICTION_STATUSES] },
        addLabels: {
          type: "array",
          maxItems: FRICTION_LIMITS.labels,
          items: { type: "string", maxLength: FRICTION_LIMITS.label },
        },
        removeLabels: {
          type: "array",
          maxItems: FRICTION_LIMITS.labels,
          items: { type: "string", maxLength: FRICTION_LIMITS.label },
        },
        triageNote: { type: ["string", "null"], maxLength: FRICTION_LIMITS.triageNote },
        issueUrl: { type: ["string", "null"], maxLength: FRICTION_LIMITS.issueUrl },
      },
    },
    handler: async (args, ctx) => {
      try {
        const report = await triageFrictionReport(ctx.db, args.id, ctx.principal.id, args);
        const [shown] = await views(ctx, [report]);
        return textResult(shown);
      } catch (err) {
        throw toMcpError(err);
      }
    },
  });
}
