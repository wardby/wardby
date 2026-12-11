/**
 * A GitHub Dependabot alert (webhook `alert` object, or one item of the alerts list) → host-neutral
 * VulnerabilityAlert. Pure. Every field is validated against its own shape and dropped (or the alert refused) when
 * it does not fit; the advisory's summary and description are never read.
 */
import type { VulnerabilityAlert } from "./types.js";

type Json = Record<string, unknown>;
const obj = (value: unknown): Json | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;

const GHSA = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/;
const CVE = /^CVE-\d{4}-\d{4,7}$/;
const ECOSYSTEM = /^[a-z0-9_.-]{1,32}$/;
const PACKAGE = /^[A-Za-z0-9@/._:+-]{1,214}$/;
const RANGE = /^[A-Za-z0-9 .,<>=~^*!+_-]{1,100}$/;
const VERSION = /^[A-Za-z0-9.+_~-]{1,64}$/;
const SEVERITIES = new Set(["low", "medium", "high", "critical"]);
const STATES: Record<string, VulnerabilityAlert["state"]> = {
  open: "open",
  fixed: "fixed",
  dismissed: "dismissed",
  auto_dismissed: "dismissed",
};

const fit = (value: unknown, shape: RegExp): string | null =>
  typeof value === "string" && shape.test(value) ? value : null;

function isoTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/**
 * The alert, or null when it lacks a valid number, advisory id, severity, package or time. `openedAt` overrides when
 * the alert last became open (a webhook's reopen); otherwise it is the creation time for an alert never closed, and
 * its last update for one that was (the closest the list gives).
 */
export function normalizeDependabotAlert(raw: unknown, openedAt?: string): VulnerabilityAlert | null {
  const a = obj(raw);
  if (!a) return null;
  const number = Number.isSafeInteger(a.number) && (a.number as number) > 0 ? (a.number as number) : null;
  const advisory = obj(a.security_advisory);
  const vulnerability = obj(a.security_vulnerability);
  const pkg = obj(obj(a.dependency)?.package) ?? obj(vulnerability?.package);
  const advisoryId = fit(advisory?.ghsa_id, GHSA);
  const severity = typeof advisory?.severity === "string" ? advisory.severity.toLowerCase() : "";
  const ecosystem = typeof pkg?.ecosystem === "string" ? fit(pkg.ecosystem.toLowerCase(), ECOSYSTEM) : null;
  const packageName = fit(pkg?.name, PACKAGE);
  const state = typeof a.state === "string" ? STATES[a.state] : undefined;
  const createdAt = isoTime(a.created_at);
  if (!number || !advisoryId || !SEVERITIES.has(severity) || !ecosystem || !packageName || !state || !createdAt)
    return null;
  const fixedAt = isoTime(a.fixed_at);
  const closedBefore = fixedAt !== null || isoTime(a.dismissed_at) !== null;
  return {
    number,
    advisoryId,
    cveId: fit(advisory?.cve_id, CVE),
    severity: severity as VulnerabilityAlert["severity"],
    ecosystem,
    packageName,
    vulnerableVersions: fit(vulnerability?.vulnerable_version_range, RANGE),
    patchedVersion: fit(obj(vulnerability?.first_patched_version)?.identifier, VERSION),
    state,
    openedAt: openedAt ?? (closedBefore ? (isoTime(a.updated_at) ?? createdAt) : createdAt),
    fixedAt,
  };
}

/** Webhook actions: these open an alert (found), `fixed` closes it; dismissals notify nobody. */
const FOUND_ACTIONS = new Set(["created", "reopened", "auto_reopened", "reintroduced"]);

/** A `dependabot_alert` webhook → the change it reports, or null for one wardby does not act on. */
export function dependabotAlertChange(
  action: unknown,
  rawAlert: unknown,
): { change: "found" | "fixed"; alert: VulnerabilityAlert } | null {
  if (action === "fixed") {
    const alert = normalizeDependabotAlert(rawAlert);
    return alert && alert.fixedAt ? { change: "fixed", alert } : null;
  }
  if (typeof action !== "string" || !FOUND_ACTIONS.has(action)) return null;
  const raw = obj(rawAlert);
  // A reopen's moment is the alert's last update; a new alert's is its creation.
  const openedAt = isoTime(action === "created" ? raw?.created_at : raw?.updated_at) ?? undefined;
  const alert = normalizeDependabotAlert(raw, openedAt);
  return alert ? { change: "found", alert } : null;
}
