/**
 * OSV vulnerability audit for the coding package registry. One query per
 * package (cached), evaluated against every candidate version with the
 * ecosystem's own version comparator:
 *
 * - only `affected[]` entries for the queried package count: same OSV
 *   ecosystem, and the same name under the adapter's normalization (PEP 503
 *   for PyPI, exact for npm). A GHSA advisory lists every package it touches
 *   (e.g. `lodash-es`, or RubyGems `lodash-rails`), and none of those may
 *   leak onto the one being installed;
 * - a version is affected when it is listed in `versions`, or falls inside a
 *   SEMVER/ECOSYSTEM range (npm GHSA entries carry ranges only). Ranges are
 *   evaluated per the OSV schema: events sorted by version, `introduced`
 *   (including "0") opens, `fixed` closes (exclusive), `last_affected`
 *   closes (inclusive), `limit` bounds;
 * - a version or event the comparator cannot parse counts as affected
 *   (fail closed).
 */
import { sanitizeAuditSummary, type AuditAdvisory } from "../../../coding/registry/audit-mode.js";
import { RegistryError, type RegistryAdapter, type UpstreamFetch } from "../../../coding/registry/types.js";
import { boundedMetadataFetch, DEFAULT_MAX_METADATA_BYTES, DEFAULT_METADATA_TIMEOUT_MS } from "./bounded-fetch.js";

const OSV_QUERY = "https://api.osv.dev/v1/query";
const OSV_QUERY_BATCH = "https://api.osv.dev/v1/querybatch";
const OSV_VULN = "https://api.osv.dev/v1/vulns/";
/** OSV's own limit on queries per querybatch request. */
const OSV_BATCH_SIZE = 1000;
/** Rounds of per-query pagination one batch follows before giving up
 *  (fail closed): a package with that many pages of advisories is not a
 *  real case. */
const OSV_BATCH_MAX_PAGES = 20;
/** Advisory details fetched at once. */
const OSV_VULN_CONCURRENCY = 8;
/** OSV requests in flight at once from one proxy, whatever asks for them (a large install asks for
 *  many packages together); the rest wait their turn. */
const OSV_MAX_CONCURRENT = 16;
/** The waits before each retry of an OSV request that failed, timed out, or answered 429 or 5xx:
 *  a burst OSV turned away is retried instead of failing the audit at once. */
const OSV_RETRY_DELAYS_MS: readonly number[] = [250, 1_000];

/**
 * OSV requests through one gate: at most `maxConcurrent` at once, and a request that failed, timed
 * out or got 429 or 5xx is tried again after each of `retryDelaysMs` (with up to 50% jitter, so a
 * turned-away burst does not come back together). An abort from the caller is never retried.
 */
export function gatedOsvFetch(
  fetch: UpstreamFetch,
  { maxConcurrent = OSV_MAX_CONCURRENT, retryDelaysMs = OSV_RETRY_DELAYS_MS } = {},
): UpstreamFetch {
  let active = 0;
  const waiting: (() => void)[] = [];
  const acquire = async () => {
    if (active >= maxConcurrent) await new Promise<void>((resolve) => waiting.push(resolve));
    else active += 1;
  };
  // A released slot passes straight to the next waiter, so `active` only counts what holds one.
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else active -= 1;
  };
  const pause = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason as Error);
      const timer = setTimeout(resolve, ms * (1 + Math.random() * 0.5));
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(signal.reason as Error);
        },
        { once: true },
      );
    });
  return async (url, init = {}) => {
    for (let attempt = 0; ; attempt += 1) {
      const last = attempt >= retryDelaysMs.length;
      await acquire();
      // The slot is held for the request alone, never through a retry's wait.
      const outcome = await fetch(url, init).then(
        (response) => ({ response }),
        (error: unknown) => ({ error }),
      );
      release();
      if ("error" in outcome) {
        if (last || init.signal?.aborted) throw outcome.error;
      } else {
        const { response } = outcome;
        if (last || (response.status !== 429 && response.status < 500)) return response;
        await response.body?.cancel().catch(() => undefined);
      }
      await pause(retryDelaysMs[attempt], init.signal ?? undefined);
    }
  };
}
export const DEFAULT_VULN_CACHE_ENTRIES = 10_000;
/** Exact versions whose querybatch results are cached. */
export const DEFAULT_BATCH_CACHE_ENTRIES = 20_000;
const BLOCKING = new Set(["HIGH", "CRITICAL"]);
const RANGE_TYPES = new Set(["SEMVER", "ECOSYSTEM"]);

interface OsvEvent {
  introduced?: string;
  fixed?: string;
  last_affected?: string;
  limit?: string;
}
interface OsvAffected {
  package?: { name?: string; ecosystem?: string };
  ranges?: { type?: string; events?: OsvEvent[] }[];
  versions?: string[];
}
interface OsvVuln {
  id: string;
  summary?: unknown;
  aliases?: string[];
  affected?: (OsvAffected & { database_specific?: Record<string, unknown> })[];
  database_specific?: { severity?: string; cwe_ids?: unknown; [key: string]: unknown };
}

/** Whether an advisory reports malicious code: an OSV malicious-packages
 *  entry (`MAL-…`, which carries no severity at all), one that aliases or
 *  imports one, or a CWE-506 (embedded malicious code) advisory. Withheld
 *  whatever its severity says. */
export function isMalware(vuln: OsvVuln): boolean {
  if (vuln.id.startsWith("MAL-") || (vuln.aliases ?? []).some((alias) => alias.startsWith("MAL-"))) return true;
  const specific = vuln.database_specific ?? {};
  if (specific["malicious-packages-origins"] !== undefined) return true;
  if (Array.isArray(specific.cwe_ids) && specific.cwe_ids.includes("CWE-506")) return true;
  return (vuln.affected ?? []).some((affected) => {
    const detail = affected.database_specific ?? {};
    return (
      detail["malicious-packages-origins"] !== undefined ||
      (typeof detail.source === "string" && detail.source.includes("/malicious-packages/"))
    );
  });
}

/** An advisory's OSV severity (database_specific.severity), upper-cased; "" when it has none. */
function severityOf(vuln: OsvVuln): string {
  const severity = vuln.database_specific?.severity;
  return typeof severity === "string" ? severity.toUpperCase() : "";
}

/** Whether an advisory withholds the versions it affects. */
function blocks(vuln: OsvVuln): boolean {
  return BLOCKING.has(severityOf(vuln)) || isMalware(vuln);
}

/** What package audit mode records of an advisory: its severity, and its summary bounded at the source. */
function auditDetail(vuln: OsvVuln): { severity?: string; summary?: string } {
  const severity = severityOf(vuln);
  const summary = sanitizeAuditSummary(vuln.summary);
  return { ...(severity ? { severity } : {}), ...(summary ? { summary } : {}) };
}

/** What the audit needs from an adapter: which OSV ecosystem to query, how
 *  names compare, how versions order, and which names are private (OSV
 *  being unreachable never fails an install for those). */
export type AuditAdapter = Pick<RegistryAdapter, "osvEcosystem" | "normalizeName" | "compareVersions"> &
  Partial<Pick<RegistryAdapter, "isPrivateName">>;

export interface AdvisoryIndex {
  /** Ids of the blocking advisories (HIGH, CRITICAL or malware) that affect
   *  `version`, minus those waived by `accepted` (see `isWaived`). Without
   *  `accepted`, or with an empty set, every blocking advisory. With
   *  `auditAll` (package audit mode `full`), only those that can never be
   *  served past: malware. */
  withheld(
    version: string,
    accepted?: ReadonlySet<string>,
    auditAll?: boolean,
    placeholder?: boolean,
  ): readonly string[];
  /** Ids of the blocking advisories affecting `version` that `accepted`
   *  waives: exactly those `withheld` subtracts. For reporting. */
  waived(version: string, accepted: ReadonlySet<string>, placeholder?: boolean): readonly string[];
  /** Advisory ids of any other severity that affect `version`. */
  reported(version: string): readonly string[];
  /** Blocking, non-malware, non-accepted advisories that `auditAll` lets
   *  through, with detail: what a full-mode run records when it serves `version`. */
  audited?(version: string, accepted: ReadonlySet<string>): readonly AuditAdvisory[];
}

/** A blocking advisory, with what deciding a waiver needs. */
export interface WithheldAdvisory {
  id: string;
  /** Reports malicious code (`isMalware`): never waived. */
  malware: boolean;
  /** The advisory's OSV aliases (CVE ids, other GHSA ids, …). */
  aliases: readonly string[];
  /** OSV severity, upper-cased (HIGH, CRITICAL, …); absent when OSV gives none (malware). */
  severity?: string;
  /** OSV summary as plain bounded text; absent when OSV gives none. */
  summary?: string;
}

/** Whether `accepted` waives a blocking advisory: its id or one of its
 *  aliases is accepted, and it is not malware. A malware advisory is waived
 *  only on a version the registry adapter verified as the registry's own
 *  empty security placeholder (`placeholder`, VersionInfo.securityPlaceholder):
 *  there is no code in it to run. Every other malware match is never waived,
 *  whatever the accepted set lists. */
export function isWaived(advisory: WithheldAdvisory, accepted?: ReadonlySet<string>, placeholder = false): boolean {
  if (!accepted || accepted.size === 0) return false;
  // isMalwareAdvisory checks the ids too: belt and braces for entries not built from an OSV record here.
  if (isMalwareAdvisory(advisory) && !placeholder) return false;
  return accepted.has(advisory.id) || advisory.aliases.some((alias) => accepted.has(alias));
}

/** Whether a blocking advisory reports, or may report, malicious code: never served in any mode. */
function isMalwareAdvisory(advisory: WithheldAdvisory): boolean {
  return advisory.malware || [advisory.id, ...advisory.aliases].some((id) => id.startsWith("MAL-"));
}

/** Splits the blocking advisories affecting one version into those still
 *  withholding it, those `accepted` waives, and (package audit mode `full`,
 *  `auditAll`) those served past and recorded. Malware is always withheld,
 *  except an accepted id on a verified `placeholder` (see isWaived).
 *  The version is withheld while `withheld` is non-empty. */
export function splitWaived<T extends WithheldAdvisory>(
  advisories: readonly T[],
  accepted?: ReadonlySet<string>,
  options: { auditAll?: boolean; placeholder?: boolean } = {},
): { withheld: T[]; waived: T[]; audited: T[] } {
  const withheld: T[] = [];
  const waived: T[] = [];
  const audited: T[] = [];
  for (const advisory of advisories) {
    if (isWaived(advisory, accepted, options.placeholder)) waived.push(advisory);
    else if (options.auditAll && !isMalwareAdvisory(advisory)) audited.push(advisory);
    else withheld.push(advisory);
  }
  return { withheld, waived, audited };
}

/** A blocking advisory as package audit mode records it. */
export function auditAdvisoryOf(advisory: WithheldAdvisory): AuditAdvisory {
  return { id: advisory.id, severity: advisory.severity ?? "UNKNOWN", summary: advisory.summary ?? "" };
}

interface Advisory extends WithheldAdvisory {
  /** HIGH, CRITICAL or malware. */
  blocking: boolean;
  affected: OsvAffected[];
}

const aliasesOf = (vuln: OsvVuln): string[] =>
  Array.isArray(vuln.aliases) ? vuln.aliases.filter((alias): alias is string => typeof alias === "string") : [];

type Compare = (a: string, b: string) => number;

function eventVersion(event: OsvEvent): string | undefined {
  return event.introduced ?? event.fixed ?? event.last_affected ?? event.limit;
}

/** OSV range evaluation: sort events by version, then sweep. A version or
 *  event the comparator cannot parse makes the version count as affected. */
export function inOsvRange(version: string, events: readonly OsvEvent[], compare: Compare): boolean {
  try {
    const sorted = events
      .filter((event) => eventVersion(event) !== undefined)
      .sort((a, b) => {
        if (a.introduced === "0") return b.introduced === "0" ? 0 : -1;
        if (b.introduced === "0") return 1;
        const order = compare(eventVersion(a)!, eventVersion(b)!);
        if (order !== 0) return order;
        // Ties are resolved independent of array order: an `introduced` at
        // the same version as a closing event is processed last, so that
        // version counts as affected (fail closed).
        return Number(a.introduced !== undefined) - Number(b.introduced !== undefined);
      });
    let affected = false;
    for (const event of sorted) {
      if (event.introduced !== undefined) {
        if (event.introduced === "0" || compare(version, event.introduced) >= 0) affected = true;
      } else if (event.fixed !== undefined) {
        if (compare(version, event.fixed) >= 0) affected = false;
      } else if (event.last_affected !== undefined) {
        if (compare(version, event.last_affected) > 0) affected = false;
      } else if (event.limit !== undefined && event.limit !== "*") {
        if (compare(version, event.limit) >= 0) affected = false;
      }
    }
    return affected;
  } catch {
    return true;
  }
}

function sameVersion(a: string, b: string, compare: Compare): boolean {
  if (a === b) return true;
  try {
    return compare(a, b) === 0;
  } catch {
    return false;
  }
}

function affects(version: string, affected: OsvAffected, compare: Compare): boolean {
  if ((affected.versions ?? []).some((listed) => sameVersion(version, listed, compare))) return true;
  return (affected.ranges ?? []).some(
    (range) => RANGE_TYPES.has(range.type ?? "") && inOsvRange(version, range.events ?? [], compare),
  );
}

function indexOf(advisories: readonly Advisory[], adapter: AuditAdapter): AdvisoryIndex {
  const compare: Compare = (a, b) => adapter.compareVersions(a, b);
  const matching = (version: string, blocking: boolean) =>
    advisories
      .filter((advisory) => advisory.blocking === blocking)
      .filter((advisory) => advisory.affected.some((affected) => affects(version, affected, compare)));
  const ids = (list: readonly Advisory[]) => list.map((advisory) => advisory.id);
  return {
    withheld: (version, accepted, auditAll, placeholder) =>
      ids(splitWaived(matching(version, true), accepted, { auditAll, placeholder }).withheld),
    waived: (version, accepted, placeholder) =>
      ids(splitWaived(matching(version, true), accepted, { placeholder }).waived),
    reported: (version) => ids(matching(version, false)),
    audited: (version, accepted) =>
      splitWaived(matching(version, true), accepted, { auditAll: true }).audited.map(auditAdvisoryOf),
  };
}

const EMPTY_INDEX: AdvisoryIndex = { withheld: () => [], waived: () => [], reported: () => [], audited: () => [] };

export const DEFAULT_AUDIT_CACHE_ENTRIES = 5000;

/** One exact package version to audit. */
export interface AuditedVersion {
  name: string;
  version: string;
}

/** `name@version` -> the blocking (HIGH/CRITICAL or malware) advisories
 *  affecting it; a version with none is absent. Independent of any
 *  accepted set: callers subtract waivers with `splitWaived`. */
export type WithheldVersions = Map<string, WithheldAdvisory[]>;

interface VulnDetail {
  modified: string;
  blocking: boolean;
  malware: boolean;
  aliases: readonly string[];
  severity?: string;
  summary?: string;
}

export const versionKey = (name: string, version: string) => `${name}@${version}`;

export class OsvAudit {
  /** Advisories per package, least recently used first. Bounded to
   *  `maxEntries`; expired entries are dropped on access and before any
   *  live entry is evicted. A failed query is never cached. */
  private readonly cache = new Map<string, { expires: number; advisories: Advisory[] }>();
  /** Single-flight: concurrent audits of one package share one OSV query. */
  private readonly loads = new Map<string, Promise<Advisory[]>>();
  /** Advisory severities (and malware flag and aliases) by id, with the
   *  OSV `modified` time they were read at, least recently used first. */
  private readonly vulns = new Map<string, VulnDetail>();
  /** Advisory ids (and their `modified` time) per exact version from
   *  querybatch, for the audit TTL, least recently used first, so repeated
   *  plans don't re-query. */
  private readonly batchCache = new Map<string, { expires: number; vulns: { id: string; modified: string }[] }>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly fetch: UpstreamFetch;

  constructor(
    private readonly options: {
      fetch: UpstreamFetch;
      failOpen: boolean;
      now?: () => number;
      ttlMs?: number;
      /** Packages kept in the advisory cache (default 5000). */
      maxEntries?: number;
      /** Advisory severities kept for exact-version audits (default 10000). */
      maxVulnEntries?: number;
      /** Exact versions whose querybatch results are kept (default 20000). */
      maxBatchEntries?: number;
      /** Timeout for one OSV request, body included (default 30 s). */
      timeoutMs?: number;
      /** Largest OSV response read (default 64 MiB). */
      maxBytes?: number;
      /** OSV requests at once (default 16). */
      maxConcurrent?: number;
      /** Waits before each retry of a failed OSV request (default 250 ms, then 1 s). */
      retryDelaysMs?: readonly number[];
    },
  ) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? 3_600_000;
    this.maxEntries = options.maxEntries ?? DEFAULT_AUDIT_CACHE_ENTRIES;
    // Every OSV request is bounded in time and size; any failure, including
    // these, makes the audit unavailable (fail closed unless configured open).
    // Each attempt is bounded on its own, then gated and retried (gatedOsvFetch).
    this.fetch = gatedOsvFetch(
      boundedMetadataFetch(options.fetch, {
        timeoutMs: options.timeoutMs ?? DEFAULT_METADATA_TIMEOUT_MS,
        maxBytes: options.maxBytes ?? DEFAULT_MAX_METADATA_BYTES,
      }),
      {
        ...(options.maxConcurrent !== undefined ? { maxConcurrent: options.maxConcurrent } : {}),
        ...(options.retryDelaysMs !== undefined ? { retryDelaysMs: options.retryDelaysMs } : {}),
      },
    );
  }

  async audit(adapter: AuditAdapter, name: string): Promise<AdvisoryIndex> {
    const wanted = adapter.normalizeName(name);
    const key = `${adapter.osvEcosystem}:${wanted}`;
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      if (cached.expires > this.now()) {
        this.cache.set(key, cached); // most recently used
        return indexOf(cached.advisories, adapter);
      }
    }
    let load = this.loads.get(key);
    if (!load) {
      load = this.load(adapter, name, wanted)
        .then((advisories) => {
          this.remember(key, advisories);
          return advisories;
        })
        .finally(() => this.loads.delete(key));
      this.loads.set(key, load);
    }
    try {
      return indexOf(await load, adapter);
    } catch {
      // A private name is still audited, but no answer from OSV never blocks it.
      if (this.options.failOpen || adapter.isPrivateName?.(name)) return EMPTY_INDEX;
      throw new RegistryError(
        503,
        "wardby_audit_unavailable",
        `the vulnerability audit for "${name}" could not reach OSV; try again later`,
      );
    }
  }

  /** Advisories for exact versions, in as few OSV requests as possible:
   *  one querybatch per 1000 versions (OSV matches each version itself),
   *  then each affecting advisory's severity from /v1/vulns/{id}, cached by
   *  id and OSV's `modified` time. Fails closed like `audit`: any failure
   *  is a 503 wardby_audit_unavailable, unless configured to fail open. */
  async auditVersions(
    adapter: AuditAdapter,
    versions: readonly AuditedVersion[],
    signal?: AbortSignal,
  ): Promise<WithheldVersions> {
    const isPrivate = adapter.isPrivateName;
    const privateVersions = isPrivate ? versions.filter((entry) => isPrivate(entry.name)) : [];
    if (privateVersions.length === 0) return this.auditExact(adapter, versions, signal, this.options.failOpen);
    // Public and private names are audited apart, so OSV being unreachable
    // spares only the private ones: public names keep the configured policy.
    const publicVersions = versions.filter((entry) => !isPrivate!(entry.name));
    const [publicResult, privateResult] = await Promise.all([
      publicVersions.length > 0
        ? this.auditExact(adapter, publicVersions, signal, this.options.failOpen)
        : new Map<string, WithheldAdvisory[]>(),
      this.auditExact(adapter, privateVersions, signal, true),
    ]);
    return new Map([...publicResult, ...privateResult]);
  }

  private async auditExact(
    adapter: AuditAdapter,
    versions: readonly AuditedVersion[],
    signal: AbortSignal | undefined,
    failOpen: boolean,
  ): Promise<WithheldVersions> {
    try {
      return await this.loadVersions(adapter, versions, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (failOpen) return new Map();
      throw new RegistryError(
        503,
        "wardby_audit_unavailable",
        "the vulnerability audit of the lockfile's versions could not reach OSV; try again later",
      );
    }
  }

  private async loadVersions(
    adapter: AuditAdapter,
    versions: readonly AuditedVersion[],
    signal?: AbortSignal,
  ): Promise<WithheldVersions> {
    const unique = [...new Map(versions.map((entry) => [versionKey(entry.name, entry.version), entry])).values()];
    /** Advisory id -> its `modified` time, and the versions it affects. */
    const found = new Map<string, { modified: string; versions: Set<string> }>();
    const note = (key: string, vuln: { id: string; modified: string }) => {
      const advisory = found.get(vuln.id) ?? { modified: vuln.modified, versions: new Set<string>() };
      advisory.versions.add(key);
      found.set(vuln.id, advisory);
    };
    const now = this.now();
    const missing: AuditedVersion[] = [];
    for (const entry of unique) {
      const key = versionKey(entry.name, entry.version);
      const cacheKey = `${adapter.osvEcosystem}:${key}`;
      const cached = this.batchCache.get(cacheKey);
      if (cached && cached.expires > now) {
        this.batchCache.delete(cacheKey);
        this.batchCache.set(cacheKey, cached); // most recently used
        for (const vuln of cached.vulns) note(key, vuln);
      } else missing.push(entry);
    }
    const fresh = new Map<string, { id: string; modified: string }[]>();
    for (let start = 0; start < missing.length; start += OSV_BATCH_SIZE) {
      const chunk = missing.slice(start, start + OSV_BATCH_SIZE);
      let pending = chunk.map((entry) => ({ entry, pageToken: undefined as string | undefined }));
      for (let page = 0; pending.length > 0; page += 1) {
        if (page >= OSV_BATCH_MAX_PAGES) throw new Error("osv_batch_pages");
        const response = await this.fetch(OSV_QUERY_BATCH, {
          method: "POST",
          accept: "application/json",
          signal,
          body: JSON.stringify({
            queries: pending.map(({ entry, pageToken }) => ({
              package: { name: entry.name, ecosystem: adapter.osvEcosystem },
              version: entry.version,
              ...(pageToken ? { page_token: pageToken } : {}),
            })),
          }),
        });
        if (!response.ok) throw new Error(`osv_status_${response.status}`);
        const body = (await response.json()) as {
          results?: { vulns?: { id?: unknown; modified?: unknown }[]; next_page_token?: unknown }[];
        };
        const results = body.results ?? [];
        // One result per query, in order: anything else cannot be matched
        // to the versions it answers (fail closed).
        if (results.length !== pending.length) throw new Error("osv_batch_mismatch");
        const next: typeof pending = [];
        results.forEach((result, index) => {
          const key = versionKey(pending[index].entry.name, pending[index].entry.version);
          const list = fresh.get(key) ?? [];
          fresh.set(key, list);
          for (const vuln of result.vulns ?? []) {
            if (typeof vuln.id !== "string" || vuln.id === "") throw new Error("osv_batch_vuln_id");
            const entry = { id: vuln.id, modified: typeof vuln.modified === "string" ? vuln.modified : "" };
            list.push(entry);
            note(key, entry);
          }
          if (typeof result.next_page_token === "string" && result.next_page_token !== "")
            next.push({ entry: pending[index].entry, pageToken: result.next_page_token });
        });
        pending = next;
      }
    }
    // Cached only once every page of every version was read.
    for (const [key, vulns] of fresh) this.rememberBatch(`${adapter.osvEcosystem}:${key}`, vulns);
    const withheld: WithheldVersions = new Map();
    const ids = [...found.keys()];
    let cursor = 0;
    const worker = async () => {
      while (cursor < ids.length) {
        const id = ids[cursor++];
        const advisory = found.get(id)!;
        const detail = await this.detail(id, advisory.modified, signal);
        if (!detail.blocking) continue;
        const entry: WithheldAdvisory = {
          id,
          malware: detail.malware,
          aliases: detail.aliases,
          ...(detail.severity ? { severity: detail.severity } : {}),
          ...(detail.summary ? { summary: detail.summary } : {}),
        };
        for (const key of advisory.versions) withheld.set(key, [...(withheld.get(key) ?? []), entry]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(OSV_VULN_CONCURRENCY, ids.length) }, worker));
    return withheld;
  }

  private rememberBatch(key: string, vulns: { id: string; modified: string }[]): void {
    const now = this.now();
    this.batchCache.delete(key);
    const limit = this.options.maxBatchEntries ?? DEFAULT_BATCH_CACHE_ENTRIES;
    while (this.batchCache.size >= limit) {
      const oldest = this.batchCache.keys().next();
      if (oldest.done) break;
      this.batchCache.delete(oldest.value);
    }
    this.batchCache.set(key, { expires: now + this.ttlMs, vulns });
  }

  /** Whether an advisory blocks (HIGH, CRITICAL or malware), whether it is
   *  malware, and its aliases, cached by id while OSV's `modified` time for
   *  it is unchanged. */
  private async detail(id: string, modified: string, signal?: AbortSignal): Promise<VulnDetail> {
    const cached = this.vulns.get(id);
    if (cached && modified !== "" && cached.modified === modified) {
      this.vulns.delete(id);
      this.vulns.set(id, cached); // most recently used
      return cached;
    }
    const response = await this.fetch(`${OSV_VULN}${encodeURIComponent(id)}`, { accept: "application/json", signal });
    if (!response.ok) throw new Error(`osv_status_${response.status}`);
    const vuln = (await response.json()) as OsvVuln & { modified?: unknown };
    if (typeof vuln.id !== "string") throw new Error("osv_vuln_invalid");
    const detail: VulnDetail = {
      modified: typeof vuln.modified === "string" ? vuln.modified : modified,
      blocking: blocks(vuln),
      malware: isMalware(vuln),
      aliases: aliasesOf(vuln),
      ...auditDetail(vuln),
    };
    this.vulns.delete(id);
    while (this.vulns.size >= (this.options.maxVulnEntries ?? DEFAULT_VULN_CACHE_ENTRIES)) {
      const oldest = this.vulns.keys().next();
      if (oldest.done) break;
      this.vulns.delete(oldest.value);
    }
    this.vulns.set(id, detail);
    return detail;
  }

  private remember(key: string, advisories: Advisory[]): void {
    const now = this.now();
    for (const [cachedKey, entry] of this.cache) if (entry.expires <= now) this.cache.delete(cachedKey);
    this.cache.delete(key);
    while (this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next();
      if (oldest.done) break;
      this.cache.delete(oldest.value);
    }
    this.cache.set(key, { expires: now + this.ttlMs, advisories });
  }

  private async load(adapter: AuditAdapter, name: string, wanted: string): Promise<Advisory[]> {
    const vulns = await this.query(adapter.osvEcosystem, name);
    const advisories: Advisory[] = [];
    for (const vuln of vulns) {
      const affected = (vuln.affected ?? []).filter(
        (entry) =>
          entry.package?.ecosystem === adapter.osvEcosystem &&
          typeof entry.package.name === "string" &&
          adapter.normalizeName(entry.package.name) === wanted,
      );
      if (affected.length === 0) continue;
      advisories.push({
        id: vuln.id,
        blocking: blocks(vuln),
        malware: isMalware(vuln),
        aliases: aliasesOf(vuln),
        ...auditDetail(vuln),
        affected,
      });
    }
    return advisories;
  }

  private async query(ecosystem: string, name: string): Promise<OsvVuln[]> {
    const vulns: OsvVuln[] = [];
    let pageToken: string | undefined;
    do {
      const response = await this.fetch(OSV_QUERY, {
        method: "POST",
        accept: "application/json",
        body: JSON.stringify({ package: { name, ecosystem }, ...(pageToken ? { page_token: pageToken } : {}) }),
      });
      if (!response.ok) throw new Error(`osv_status_${response.status}`);
      const page = (await response.json()) as { vulns?: OsvVuln[]; next_page_token?: string };
      vulns.push(...(page.vulns ?? []));
      pageToken = page.next_page_token;
    } while (pageToken);
    return vulns;
  }
}
