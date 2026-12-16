import { randomUUID } from "node:crypto";
import { atLeast } from "../../core/grants.js";
import { MAX_REVIEW_NOTE_CHARS } from "../../core/documents/limits.js";
import { claimJob } from "../../core/review-routing/jobs.js";
import { startRouterRun } from "../../core/review-routing/start.js";
import { rankByWords, rankRouters } from "../../core/review-routing/request.js";
import { exposedToolsFor } from "./exposed-tools.js";
import { agentAccessResolver } from "../auth/access.js";
import { McpError } from "../errors.js";
import type { McpRequestContext } from "../context.js";
import type { WardbyMcpServer } from "../server.js";
import { textResult } from "./text-result.js";
import { requireTriggerable } from "./trigger.js";
import { liveAgentWhere } from "../../core/live-agent.js";
import { createProject } from "../../core/projects/create.js";
import { REQUEST_EVENT_PREFIX } from "../../core/router-project.js";
import { projectStageLines, resolveStartStage } from "../../core/projects/stage-brief.js";
import { MAX_STAGE_LABEL_CHARS } from "../../core/projects/stage-list.js";
import { requestDocumentsText, stageListText } from "../../core/review-routing/task.js";
import {
  parseRequestDocuments,
  readableRequestDocuments,
  REQUEST_DOCUMENTS_SCHEMA,
  REQUEST_ISSUE_SCHEMA,
  trackedRequestIssue,
} from "./request-inputs.js";

/** The most router names a no-match answer lists. */
const MAX_YOURS = 20;
const INVALID_ROUTER = "review_router_invalid: router must name a router agent you can run.";

/** The routers the caller can run, with their owners' names. A router the caller cannot run never appears. */
async function runnableRouters(ctx: McpRequestContext) {
  const [rows, accessOf] = await Promise.all([
    ctx.db.agent.findMany({
      where: liveAgentWhere({ router: true, kind: "native" }),
      select: {
        id: true,
        name: true,
        description: true,
        ownerId: true,
        owner: { select: { authUser: { select: { displayName: true } } } },
      },
    }),
    agentAccessResolver(ctx),
  ]);
  return rows
    .filter((r) => atLeast("agent", accessOf(r), "execute"))
    .map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      ownerName: r.owner?.authUser?.displayName ?? null,
    }));
}

/** Longest tool description request_work repeats; list_exposed_tools has the full text. */
const MAX_TOOL_DESCRIPTION = 300;

/** The exposed tools the caller can call that fit the request (#701), best first. */
async function callableTools(ctx: McpRequestContext, request: string) {
  const items = (await exposedToolsFor(ctx, { callableOnly: true })).map(({ row }) => ({
    toolId: row.id,
    name: row.name,
    description: row.description,
  }));
  // Rank on the whole description; only the answer is shortened.
  return rankByWords(request, items).map((t) => ({ ...t, description: t.description.slice(0, MAX_TOOL_DESCRIPTION) }));
}

/**
 * request_work (#646, spec §5): a person asks for work without knowing which agent does it. Without `router`, it
 * ranks the routers the caller can run and starts nothing; with `router`, it starts that router with the request as
 * its task (router: true means its owner accepts requests from people who can run it), as trigger_agent starts a
 * run, and opens a review job so the documents the work produces route back to it. With `router`, `documents` gives
 * the run tree read on those documents for this request (#796), and `issue` attributes the router run to an issue.
 */
export function registerRequestWorkTool(mcp: WardbyMcpServer): void {
  mcp.registerTool({
    name: "request_work",
    permission: "runs:trigger",
    description:
      "Ask for work in plain words. Without router: returns up to 5 routers you can run that fit the request (none started), and up to 5 Wardby tools you can call yourself (tools) when some fit. " +
      "For a question a listed tool can answer, call it with call_exposed_tool (inputSchema from list_exposed_tools) instead of starting a router: it runs no agent. " +
      "If one router clearly fits, start it by calling again with router, and tell the person which one; ask the person only when several fit. " +
      "With router: starts it with your request. " +
      "A router whose routerProject is none makes no project: its work stays in loose sets, which you can read. " +
      "startAt (only with router): a stage label on that router's stage list (get_agent stages) to start the work there; earlier stages show as Not run. Refused with project_stage_unknown when it is not on the list, the router has none, or the router makes no project. " +
      "documents (only with router; ignored without): up to 20 document ids you can read that the work needs; the router and the agents it starts may read them for this request only, and its task lists them. Refused with document_not_found when you cannot read one. " +
      "issue (only with router; ignored without): the issue the work is for, as jira:PROJ-1 or github:owner/repo#1, tracked by an agent you can read (issue_not_tracked otherwise); the run counts toward it and the sets it makes are linked to it.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        request: { type: "string", minLength: 1, maxLength: MAX_REVIEW_NOTE_CHARS },
        router: { type: "string" },
        startAt: { type: "string", minLength: 1, maxLength: MAX_STAGE_LABEL_CHARS },
        documents: REQUEST_DOCUMENTS_SCHEMA,
        issue: REQUEST_ISSUE_SCHEMA,
      },
      required: ["request"],
    },
    handler: async (rawArgs: unknown, ctx) => {
      const args = (rawArgs ?? {}) as {
        request?: unknown;
        router?: unknown;
        startAt?: unknown;
        documents?: unknown;
        issue?: unknown;
      };
      // The request is people-written: no message below repeats it.
      if (typeof args.request !== "string" || args.request.trim() === "") {
        throw new McpError(400, "Invalid request_work arguments: request: write what you need, in plain words.");
      }
      if (args.request.length > MAX_REVIEW_NOTE_CHARS) {
        throw new McpError(
          400,
          `Invalid request_work arguments: request: at most ${MAX_REVIEW_NOTE_CHARS} characters.`,
        );
      }
      if (args.router !== undefined && typeof args.router !== "string") {
        throw new McpError(400, "Invalid request_work arguments: router: must be an agent id.");
      }
      if (args.startAt !== undefined && (typeof args.startAt !== "string" || args.router === undefined)) {
        throw new McpError(400, "Invalid request_work arguments: startAt: a stage label, only with router.");
      }
      const request = args.request;

      if (args.router === undefined) {
        const [routers, tools] = await Promise.all([runnableRouters(ctx), callableTools(ctx, request)]);
        const ranked = rankRouters(request, routers);
        const toolHint = tools.length > 0 ? { tools } : {};
        if (ranked.length > 0) return textResult({ routers: ranked, ...toolHint });
        return textResult({
          routers: [],
          ...toolHint,
          yours: routers
            .map((r) => r.name)
            .sort()
            .slice(0, MAX_YOURS),
        });
      }

      const routerId = args.router;
      const row = await ctx.db.agent.findUnique({
        where: liveAgentWhere({ id: routerId }),
        include: { codingProfile: true },
      });
      // Same access answer as trigger_agent (404 below read, 403 below execute); no task override applies.
      const agent = await requireTriggerable(ctx, row, routerId, {});
      if (!agent.router || agent.kind !== "native") throw new McpError(400, INVALID_ROUTER);
      // The stage to start at, as the router's list spells it. The label is the caller's: no message repeats it.
      // A router that makes no project (#846) has no stages to start at.
      const noProject = agent.routerProject === "none";
      let startStage: string | null = null;
      if (typeof args.startAt === "string" && noProject) {
        throw new McpError(
          400,
          "project_stage_unknown: startAt needs a project, and this router makes none (routerProject none); call again without startAt.",
        );
      }
      if (typeof args.startAt === "string") {
        try {
          startStage = await resolveStartStage(ctx.db, agent.id, args.startAt);
        } catch (err) {
          if (!(err instanceof Error) || err.message !== "project_stage_unknown") throw err;
          throw new McpError(
            400,
            "project_stage_unknown: startAt must be a stage label on the router's stage list (get_agent stages); this router has no such stage.",
          );
        }
      }

      // What the request carries, checked before anything exists: a refusal starts nothing (#796).
      const documents =
        args.documents === undefined
          ? []
          : await readableRequestDocuments(ctx, parseRequestDocuments("request_work", args.documents));
      const workItemId = args.issue === undefined ? null : await trackedRequestIssue(ctx, "request_work", args.issue);

      const job = await claimJob(ctx.db, {
        reviewEventId: `${REQUEST_EVENT_PREFIX}${randomUUID()}`,
        documentId: null,
        setId: null,
        routerAgentId: agent.id,
        startedById: ctx.principal.id,
        rootJobId: null,
      });
      if (!job) throw new Error("request_work: the request key was already claimed.");
      // A hand-off to a router makes the project, before the run starts (spec section 6); its stages come from
      // the sets the router's runs make. A router that makes no project (routerProject none) gets none: its sets
      // stay loose, and the person asking reads them (core/router-project.ts).
      const { projectId, created } = noProject
        ? { projectId: null, created: false }
        : await createProject(ctx.db, {
            ownerId: ctx.principal.id,
            routerAgentId: agent.id,
            triggerKind: "request",
            triggerRef: job.id,
            startStage,
          });
      // With a stage list on the router, its task carries it after the request (spec section 2).
      const stageLines = stageListText(await projectStageLines(ctx.db, projectId));
      const extra = [...requestDocumentsText(documents), ...stageLines];
      const task = extra.length > 0 ? [request, "", ...extra].join("\n") : request;
      const selfDefects = { db: ctx.db, issueTrackers: ctx.providers.issueTrackers };
      // The shared router-start path: the job keeps its outcome (started, a refusal code, route_failed).
      // A start that is refused or throws hands nothing over: this request's project (new, and its own) goes with it.
      const dropProject = () =>
        projectId ? ctx.db.project.delete({ where: { id: projectId } }).catch(() => undefined) : Promise.resolve();
      const started = await startRouterRun(
        { db: ctx.db, executor: ctx.providers.executor, cipher: ctx.providers.secrets, selfDefects },
        {
          routerAgentId: agent.id,
          task,
          triggeredById: ctx.principal.id,
          jobId: job.id,
          projectId,
          // The router run reads them, and so does every run below it (runTreeGrant); no standing grant is made.
          documentIds: documents.map((d) => d.id),
          trigger: "manual",
          // Attributed as a routed review action's run is: the sets its run tree makes are linked to the issue.
          workItemId,
          // Re-checked through the transaction: a concurrent revoke or make_owner conflicts.
          recheck: async (tx, current) => {
            await requireTriggerable(ctx, current, agent.id, {}, tx);
          },
        },
      ).catch(async (err: unknown) => {
        if (created) await dropProject();
        throw err;
      });
      if ("refused" in started && created) await dropProject();
      const router = { id: agent.id, name: agent.name };
      if ("runId" in started) return textResult({ runId: started.runId, router });
      if (started.refused === "review_router_invalid") throw new McpError(400, INVALID_ROUTER);
      return textResult({ status: started.refused, router });
    },
  });
}
