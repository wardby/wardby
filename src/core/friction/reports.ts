/**
 * Friction reports (#840): where an agent working for a wardby user got stuck, what it tried, and how it ended.
 * Shared by the report_friction / list_friction_reports / update_friction_report MCP tools and, later, the web
 * app's own report form, so validation, redaction and limits live in one place.
 *
 * Rules:
 * - Wardby sets the reporter, the source, the client and every timestamp; the caller never can.
 * - Every free-text field is redacted before it is stored or cut: by exact value against the secret values the
 *   caller passes (the linked agent's), then by token shape, through the shared redactor (coding/redact.ts).
 *   Redacting before cutting keeps a token from surviving as a cut-off prefix.
 * - Labels are lowercased and deduped; a label that redaction changed is dropped, never stored.
 * - A reporter may file at most {@link MAX_REPORTS_PER_HOUR} reports an hour.
 */
import type { FrictionReport, Prisma, PrismaClient } from "#prisma";
import { redactSecrets } from "../../coding/redact.js";
import { cutUntrustedText } from "../untrusted-content.js";

export const FRICTION_SOURCES = ["agent", "person"] as const;
export const FRICTION_OUTCOMES = ["worked_around", "blocked", "gave_up"] as const;
export const FRICTION_IMPACTS = ["minor", "slowed", "blocked"] as const;
export const FRICTION_ATTEMPT_RESULTS = ["worked", "partly", "failed"] as const;
export const FRICTION_STATUSES = ["new", "triaged", "fixed", "wont_fix", "duplicate"] as const;
/** Offered to reporters as a starting point; any label matching {@link LABEL_PATTERN} is accepted. */
export const SUGGESTED_FRICTION_LABELS = ["agent", "tool", "mcp-tool", "docs", "auth", "sandbox", "budget"] as const;

export type FrictionSource = (typeof FRICTION_SOURCES)[number];
export type FrictionOutcome = (typeof FRICTION_OUTCOMES)[number];
export type FrictionImpact = (typeof FRICTION_IMPACTS)[number];
export type FrictionAttemptResult = (typeof FRICTION_ATTEMPT_RESULTS)[number];
export type FrictionStatus = (typeof FRICTION_STATUSES)[number];

/** Field limits, in characters. The MCP schema enforces the same ones on input. */
export const FRICTION_LIMITS = {
  summary: 200,
  struggle: 8000,
  attemptWhat: 2000,
  attempts: 20,
  suggestion: 4000,
  triageNote: 4000,
  label: 40,
  labels: 8,
  id: 200,
  toolName: 200,
  errorCode: 100,
  clientModel: 100,
  helpArticleIds: 20,
  issueUrl: 2000,
} as const;

export const MAX_REPORTS_PER_HOUR = 30;
export const LABEL_PATTERN = /^[a-z0-9][a-z0-9:_-]*$/;

export type FrictionErrorCode = "invalid_field" | "friction_rate_limited" | "report_not_found";

export class FrictionError extends Error {
  constructor(
    readonly code: FrictionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "FrictionError";
  }
}

export interface FrictionAttempt {
  what: string;
  result: FrictionAttemptResult;
}

export interface NewFrictionReport {
  summary: string;
  struggle: string;
  outcome: FrictionOutcome;
  impact: FrictionImpact;
  labels?: readonly string[];
  attempts?: readonly FrictionAttempt[];
  suggestion?: string;
  toolName?: string;
  errorCode?: string;
  runId?: string;
  agentId?: string;
  documentId?: string;
  helpArticleIds?: readonly string[];
  clientModel?: string;
}

/** What wardby itself knows about the report: never taken from the reporter's input. */
export interface FrictionReporter {
  source: FrictionSource;
  reporterId: string;
  clientId?: string | null;
  /** Exact secret values to keep out (the linked agent's, every escaped form). */
  secretValues?: readonly string[];
}

type FrictionDb = Pick<PrismaClient, "frictionReport">;

function oneOf<T extends string>(field: string, value: unknown, allowed: readonly T[]): T {
  if (typeof value === "string" && (allowed as readonly string[]).includes(value)) return value as T;
  throw new FrictionError("invalid_field", `${field} must be one of: ${allowed.join(", ")}.`);
}

/** Redacts, then cuts to `limit`. */
function clean(text: string, limit: number, secrets: readonly string[]): string {
  return cutUntrustedText(redactSecrets(text.trim(), secrets), limit).text;
}

function optional(text: string | undefined | null, limit: number, secrets: readonly string[]): string | null {
  if (text == null) return null;
  const out = clean(text, limit, secrets);
  return out === "" ? null : out;
}

function required(field: string, text: unknown, limit: number, secrets: readonly string[]): string {
  const out = typeof text === "string" ? clean(text, limit, secrets) : "";
  if (out === "") throw new FrictionError("invalid_field", `${field} is required.`);
  return out;
}

/**
 * Lowercased, deduped labels, at most {@link FRICTION_LIMITS.labels}. A label redaction changed is dropped;
 * any other label that does not match {@link LABEL_PATTERN} is refused.
 */
export function normalizeLabels(labels: readonly string[] | undefined, secrets: readonly string[] = []): string[] {
  const out: string[] = [];
  for (const raw of labels ?? []) {
    const trimmed = raw.trim();
    const label = trimmed.toLowerCase();
    if (label === "") continue;
    // Check both forms: redaction is case-sensitive, and the lowercased form is what is stored.
    if (redactSecrets(trimmed, secrets) !== trimmed || redactSecrets(label, secrets) !== label) continue;
    if (label.length > FRICTION_LIMITS.label || !LABEL_PATTERN.test(label)) {
      throw new FrictionError(
        "invalid_field",
        `Label "${label.slice(0, FRICTION_LIMITS.label)}" is not allowed: use up to ${FRICTION_LIMITS.label} lowercase letters, digits, "-", "_" or ":".`,
      );
    }
    if (!out.includes(label)) out.push(label);
  }
  if (out.length > FRICTION_LIMITS.labels) {
    throw new FrictionError("invalid_field", `At most ${FRICTION_LIMITS.labels} labels.`);
  }
  return out;
}

/** Saves a report. Refuses a reporter past the hourly limit. */
export async function createFrictionReport(
  db: FrictionDb,
  reporter: FrictionReporter,
  input: NewFrictionReport,
  now: Date = new Date(),
): Promise<FrictionReport> {
  const secrets = reporter.secretValues ?? [];
  // A soft limit: count and create are not atomic, so concurrent calls can go a little past it.
  const recent = await db.frictionReport.count({
    where: { reporterId: reporter.reporterId, createdAt: { gte: new Date(now.getTime() - 60 * 60 * 1000) } },
  });
  if (recent >= MAX_REPORTS_PER_HOUR) {
    throw new FrictionError(
      "friction_rate_limited",
      `friction_rate_limited: you have sent ${MAX_REPORTS_PER_HOUR} friction reports in the last hour; try again later.`,
    );
  }
  const attempts = input.attempts ?? [];
  if (attempts.length > FRICTION_LIMITS.attempts) {
    throw new FrictionError("invalid_field", `At most ${FRICTION_LIMITS.attempts} attempts.`);
  }
  const helpArticleIds = input.helpArticleIds ?? [];
  if (helpArticleIds.length > FRICTION_LIMITS.helpArticleIds) {
    throw new FrictionError("invalid_field", `At most ${FRICTION_LIMITS.helpArticleIds} help article ids.`);
  }
  const data: Prisma.FrictionReportCreateInput = {
    source: oneOf("source", reporter.source, FRICTION_SOURCES),
    reporterId: reporter.reporterId,
    clientId: reporter.clientId ? clean(reporter.clientId, FRICTION_LIMITS.id, secrets) : null,
    clientModel: optional(input.clientModel, FRICTION_LIMITS.clientModel, secrets),
    summary: required("summary", input.summary, FRICTION_LIMITS.summary, secrets),
    struggle: required("struggle", input.struggle, FRICTION_LIMITS.struggle, secrets),
    outcome: oneOf("outcome", input.outcome, FRICTION_OUTCOMES),
    impact: oneOf("impact", input.impact, FRICTION_IMPACTS),
    labels: normalizeLabels(input.labels, secrets),
    attempts: attempts.map((a, i) => ({
      what: required(`attempts[${i}].what`, a.what, FRICTION_LIMITS.attemptWhat, secrets),
      result: oneOf(`attempts[${i}].result`, a.result, FRICTION_ATTEMPT_RESULTS),
    })),
    suggestion: optional(input.suggestion, FRICTION_LIMITS.suggestion, secrets),
    toolName: optional(input.toolName, FRICTION_LIMITS.toolName, secrets),
    errorCode: optional(input.errorCode, FRICTION_LIMITS.errorCode, secrets),
    runId: optional(input.runId, FRICTION_LIMITS.id, secrets),
    agentId: optional(input.agentId, FRICTION_LIMITS.id, secrets),
    documentId: optional(input.documentId, FRICTION_LIMITS.id, secrets),
    helpArticleIds: [
      ...new Set(helpArticleIds.map((id) => clean(id, FRICTION_LIMITS.id, secrets)).filter((id) => id !== "")),
    ],
  };
  return db.frictionReport.create({ data });
}

export interface FrictionListFilter {
  /** Only this reporter's reports; absent = every reporter's (the caller has checked admin:view). */
  reporterId?: string;
  id?: string;
  status?: FrictionStatus;
  label?: string;
  outcome?: FrictionOutcome;
  source?: FrictionSource;
  since?: Date;
  limit?: number;
  /** The id of the last report of the previous page. */
  cursor?: string;
  /** Only reports linked to no agent or to one of these agents. */
  textVisibleAgentIds?: readonly string[];
}

export const MAX_LIST_LIMIT = 100;

/** Newest first, with the cursor of the next page (null on the last page). */
export async function listFrictionReports(
  db: FrictionDb,
  filter: FrictionListFilter,
): Promise<{ reports: FrictionReport[]; nextCursor: string | null }> {
  const where: Prisma.FrictionReportWhereInput = {};
  if (filter.reporterId) where.reporterId = filter.reporterId;
  if (filter.id) where.id = filter.id;
  if (filter.status) where.status = oneOf("status", filter.status, FRICTION_STATUSES);
  if (filter.outcome) where.outcome = oneOf("outcome", filter.outcome, FRICTION_OUTCOMES);
  if (filter.source) where.source = oneOf("source", filter.source, FRICTION_SOURCES);
  if (filter.label) where.labels = { has: filter.label.trim().toLowerCase() };
  if (filter.since) where.createdAt = { gte: filter.since };
  if (filter.textVisibleAgentIds) {
    where.OR = [{ agentId: null }, { agentId: { in: [...filter.textVisibleAgentIds] } }];
  }
  const take = Math.min(Math.max(filter.limit ?? 50, 1), MAX_LIST_LIMIT);
  // One extra row tells whether another page follows.
  const rows = await db.frictionReport.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: take + 1,
    ...(filter.cursor ? { cursor: { id: filter.cursor }, skip: 1 } : {}),
  });
  const reports = rows.slice(0, take);
  return { reports, nextCursor: rows.length > take ? reports[reports.length - 1].id : null };
}

export interface FrictionTriage {
  status?: FrictionStatus;
  addLabels?: readonly string[];
  removeLabels?: readonly string[];
  /** null clears it. */
  triageNote?: string | null;
  /** An http(s) URL of the tracking issue; null clears it. */
  issueUrl?: string | null;
}

function issueUrlOf(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new FrictionError("invalid_field", "issueUrl must be an http(s) URL.");
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
    throw new FrictionError("invalid_field", "issueUrl must be an http(s) URL with no user name or password.");
  }
  const out = url.toString();
  if (out.length > FRICTION_LIMITS.issueUrl) throw new FrictionError("invalid_field", "issueUrl is too long.");
  if (redactSecrets(out) !== out) throw new FrictionError("invalid_field", "issueUrl looks like it holds a token.");
  return out;
}

/** Applies an admin's triage and records who did it and when. */
export async function triageFrictionReport(
  db: FrictionDb & Pick<PrismaClient, "$transaction">,
  id: string,
  triagedById: string,
  triage: FrictionTriage,
  now: Date = new Date(),
): Promise<FrictionReport> {
  return db.$transaction(async (tx) => {
    // Lock the row so concurrent triage calls do not lose each other's label changes.
    const locked = await tx.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "FrictionReport" WHERE "id" = ${id} FOR UPDATE`;
    const report = locked.length > 0 ? await tx.frictionReport.findUnique({ where: { id } }) : null;
    if (!report) throw new FrictionError("report_not_found", `Friction report "${id}" was not found.`);
    const remove = new Set(normalizeLabels(triage.removeLabels));
    const labels = [...report.labels.filter((l) => !remove.has(l)), ...normalizeLabels(triage.addLabels)];
    const data: Prisma.FrictionReportUpdateInput = {
      labels: normalizeLabels(labels),
      triagedById,
      triagedAt: now,
    };
    if (triage.status !== undefined) data.status = oneOf("status", triage.status, FRICTION_STATUSES);
    if (triage.triageNote !== undefined) {
      data.triageNote = optional(triage.triageNote, FRICTION_LIMITS.triageNote, []);
    }
    if (triage.issueUrl !== undefined) data.issueUrl = triage.issueUrl === null ? null : issueUrlOf(triage.issueUrl);
    return tx.frictionReport.update({ where: { id }, data });
  });
}
