/**
 * Lockfile verification (`POST /registry/npm/-/plan`) and the approved
 * download path, through RegistryService with the real npm adapter against
 * a fake npm registry: per-version documents, full packuments (for publish
 * times) and tarballs.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { npmAdapter } from "../../../coding/registry/npm.js";
import { RegistryError, type UpstreamFetch } from "../../../coding/registry/types.js";
import { capabilityHash } from "../proxy.js";
import type { AuditedVersion, WithheldAdvisory, WithheldVersions } from "./audit.js";
import { fakeNpmRegistry, sriOf, tarballOf, tarballUrl, type FakeRegistry } from "./fake-registries.test-support.js";
import { RegistryService, type RegistryResponse } from "./service.js";
import { MemoryRegistryStore } from "./store.js";

const DAY = 86_400_000;
const NOW = new Date("2026-09-25T00:00:00Z");
const OLD = new Date(NOW.getTime() - 30 * DAY).toISOString();
const NEW = new Date(NOW.getTime() - DAY).toISOString();

const fakeNpm = (registry: FakeRegistry) => fakeNpmRegistry(registry, OLD);

/** A lockfile entry for `name@version` as npm writes it, integrity from
 *  the fake registry unless overridden. */
function locked(name: string, version: string, extra: Record<string, unknown> = {}) {
  return {
    version,
    resolved: tarballUrl(name, version),
    integrity: sriOf(tarballOf(name, version)),
    ...extra,
  };
}

function lockfileOf(rootDeps: Record<string, string>, packages: Record<string, unknown>) {
  return JSON.stringify({
    name: "app",
    lockfileVersion: 3,
    requires: true,
    packages: { "": { name: "app", dependencies: rootDeps }, ...packages },
  });
}

function setup(
  registry: FakeRegistry,
  options: {
    allowlist?: string[];
    withheld?: Record<string, string[]>;
    audit?: (versions: readonly AuditedVersion[]) => Promise<WithheldVersions>;
    store?: MemoryRegistryStore;
    upstream?: UpstreamFetch;
    planMaxEntries?: number;
    planTimeoutMs?: number;
    planParseTimeoutMs?: number;
    now?: () => Date;
    planConcurrency?: number;
    planMaxPerRun?: number;
    /** Blocking advisories per name@version, with malware flags and aliases. */
    advisories?: Record<string, WithheldAdvisory[]>;
    policy?: unknown;
    dependencyCache?: boolean;
    packageAudit?: "audit" | "full" | null;
  } = {},
) {
  const npm = fakeNpm(registry);
  const store = options.store ?? new MemoryRegistryStore();
  store.contexts.set(capabilityHash("rrg_token"), {
    runId: "run-1",
    deadlineAt: new Date(NOW.getTime() + 10 * DAY),
    allowlist: { npm: options.allowlist ?? ["a"] },
    policy: options.policy ?? {},
    repository: "owner/repo",
    cacheImage: null,
    dependencyCache: options.dependencyCache ?? false,
    packageAudit: options.packageAudit ?? null,
  });
  const audited: AuditedVersion[][] = [];
  const service = new RegistryService({
    adapters: new Map([["npm", npmAdapter]]),
    store,
    audit: {
      audit: async () => ({ withheld: () => [], waived: () => [], reported: () => [] }),
      auditVersions: async (_adapter, versions) => {
        audited.push([...versions]);
        if (options.audit) return options.audit(versions);
        return new Map([
          ...Object.entries(options.withheld ?? {}).map(([key, ids]): [string, WithheldAdvisory[]] => [
            key,
            ids.map((id) => ({ id, malware: false, aliases: [] })),
          ]),
          ...Object.entries(options.advisories ?? {}),
        ]);
      },
    },
    upstream: options.upstream ?? npm.upstream,
    proxyBase: "http://wardby-proxy:8787/registry/",
    limits: { maxFileBytes: 1_000_000, maxTotalBytes: 10_000_000, maxFiles: 100, idleTimeoutMs: 1_000 },
    now: options.now ?? (() => NOW),
    planMaxEntries: options.planMaxEntries,
    planTimeoutMs: options.planTimeoutMs,
    planParseTimeoutMs: options.planParseTimeoutMs,
    planConcurrency: options.planConcurrency,
    planMaxPerRun: options.planMaxPerRun,
  });
  const plan = async (body: string, host?: string) => {
    const response = await service.plan({
      ecosystem: "npm",
      token: "rrg_token",
      ...(host ? { host } : {}),
      readBody: async () => body,
      signal: new AbortController().signal,
    });
    return { status: response.status, json: JSON.parse((response as { body: string }).body) };
  };
  return { service, store, plan, calls: npm.calls, audited };
}

type PlanBody = { approved: number; refused: { name: string; version: string; code: string }[] };
const refusedOf = (json: PlanBody) =>
  Object.fromEntries(json.refused.map((refusal) => [`${refusal.name}@${refusal.version}`, refusal.code]));
/** The run's plan refusals that answer downloads (verdicts about the version itself). */
const answering = (store: MemoryRegistryStore) =>
  [...store.planRefusals.values()].filter((refusal) => refusal.answers !== false);
const approvedOf = (store: MemoryRegistryStore) =>
  [...store.approvals.values()].map((approval) => `${approval.name}@${approval.version}`).sort();

const chain: FakeRegistry = {
  a: { "1.0.0": { deps: { b: "^1.0.0" } } },
  b: { "1.1.0": { deps: { c: "~2.0.0" } } },
  c: { "2.0.3": {} },
};
const chainLock = lockfileOf(
  { a: "^1.0.0" },
  {
    "node_modules/a": locked("a", "1.0.0", { dependencies: { b: "^1.0.0" } }),
    "node_modules/b": locked("b", "1.1.0", { dependencies: { c: "~2.0.0" } }),
    "node_modules/c": locked("c", "2.0.3"),
  },
);

describe("lockfile plan verification", () => {
  it("approves a valid lockfile's exact versions and stores their facts", async () => {
    const { plan, store, audited } = setup(chain);
    const { status, json } = await plan(chainLock);
    expect(status).toBe(200);
    expect(json).toEqual({ approved: 3, refused: [] });
    expect(approvedOf(store)).toEqual(["a@1.0.0", "b@1.1.0", "c@2.0.3"]);
    expect(store.facts.size).toBe(3);
    expect(audited).toEqual([
      [
        { name: "a", version: "1.0.0" },
        { name: "b", version: "1.1.0" },
        { name: "c", version: "2.0.3" },
      ],
    ]);
    expect(store.fetches).toEqual([]);
  });

  it("reuses stored facts: a second plan reads nothing from the registry", async () => {
    const store = new MemoryRegistryStore();
    await setup(chain, { store }).plan(chainLock);
    const again = setup(chain, { store });
    expect((await again.plan(chainLock)).json.approved).toBe(3);
    expect(again.calls).toEqual([]);
  });

  it("refuses a forged integrity, and what is reachable only through it", async () => {
    const lock = JSON.parse(chainLock);
    lock.packages["node_modules/b"].integrity = sriOf(new TextEncoder().encode("evil bytes"));
    const { plan, store } = setup(chain);
    const { json } = await plan(JSON.stringify(lock));
    expect(refusedOf(json)).toEqual({
      "b@1.1.0": "wardby_lockfile_integrity_mismatch",
      "c@2.0.3": "wardby_package_not_allowed",
    });
    expect(approvedOf(store)).toEqual(["a@1.0.0"]);
    // Every refusal is recorded once, as a plan refusal.
    expect(store.fetches.map((fetch) => [fetch.name, fetch.version, fetch.reason, fetch.filename])).toEqual([
      ["b", "1.1.0", "wardby_lockfile_integrity_mismatch", "-/plan"],
      ["c", "2.0.3", "wardby_package_not_allowed", "-/plan"],
    ]);
    await plan(JSON.stringify(lock));
    expect(store.fetches).toHaveLength(2);
  });

  it("refuses an entry linked only by a forged edge (a dependency the registry's version does not declare)", async () => {
    const lock = JSON.parse(chainLock);
    lock.packages["node_modules/a"].dependencies.evil = "^1.0.0";
    lock.packages["node_modules/evil"] = locked("evil", "1.0.0");
    const { plan, store, calls } = setup({ ...chain, evil: { "1.0.0": {} } });
    const { json } = await plan(JSON.stringify(lock));
    expect(refusedOf(json)).toEqual({ "evil@1.0.0": "wardby_package_not_allowed" });
    expect(approvedOf(store)).toEqual(["a@1.0.0", "b@1.1.0", "c@2.0.3"]);
    // An unreachable entry costs nothing upstream.
    expect(calls.some((url) => url.includes("evil"))).toBe(false);
  });

  it("refuses an entry at a declared dependency's folder that is a different package", async () => {
    // b's folder holds a real, verifiable package that is not b.
    const registry: FakeRegistry = { ...chain, evil: { "1.1.0": {} } };
    const lock = JSON.parse(chainLock);
    lock.packages["node_modules/b"] = { name: "evil", ...locked("evil", "1.1.0") };
    const { json } = await setup(registry).plan(JSON.stringify(lock));
    expect(refusedOf(json)).toEqual({
      "evil@1.1.0": "wardby_package_not_allowed",
      "c@2.0.3": "wardby_package_not_allowed",
    });
  });

  it("starts from an allowlisted package whatever folder holds it; its integrity is still checked", async () => {
    // The project declares q, but q's folder holds the allowlisted a: a is a
    // start by name, verified against the registry's a@1.0.0.
    const lock = JSON.parse(chainLock);
    lock.packages[""].dependencies = { q: "^1.0.0" };
    lock.packages["node_modules/q"] = { name: "a", ...lock.packages["node_modules/a"] };
    delete lock.packages["node_modules/a"];
    const { json } = await setup(chain).plan(JSON.stringify(lock));
    expect(json.approved).toBe(3);

    lock.packages["node_modules/q"].integrity = sriOf(new TextEncoder().encode("evil bytes"));
    const forged = await setup(chain).plan(JSON.stringify(lock));
    expect(refusedOf(forged.json)).toEqual({
      "a@1.0.0": "wardby_lockfile_integrity_mismatch",
      "b@1.1.0": "wardby_package_not_allowed",
      "c@2.0.3": "wardby_package_not_allowed",
    });
  });

  it("refuses a version whose registry download is hosted outside npm", async () => {
    const registry: FakeRegistry = {
      ...chain,
      b: { "1.1.0": { deps: { c: "~2.0.0" }, tarball: "https://evil.example/b-1.1.0.tgz" } },
    };
    const { json, store } = await (async () => {
      const s = setup(registry);
      return { json: (await s.plan(chainLock)).json, store: s.store };
    })();
    expect(refusedOf(json)).toEqual({
      "b@1.1.0": "wardby_upstream_host_not_allowed",
      "c@2.0.3": "wardby_package_not_allowed",
    });
    expect(approvedOf(store)).toEqual(["a@1.0.0"]);
  });

  it("refuses a child outside its parent's declared range", async () => {
    const registry: FakeRegistry = { ...chain, c: { "2.0.3": {}, "2.1.0": {} } };
    const lock = JSON.parse(chainLock);
    lock.packages["node_modules/c"] = locked("c", "2.1.0");
    const { json } = await setup(registry).plan(JSON.stringify(lock));
    expect(refusedOf(json)).toEqual({ "c@2.1.0": "wardby_package_not_allowed" });
  });

  it("refuses an entry nothing reaches, and a root outside its allowlist range", async () => {
    const lock = JSON.parse(chainLock);
    lock.packages["node_modules/stray"] = locked("stray", "1.0.0");
    const unreachable = await setup({ ...chain, stray: { "1.0.0": {} } }).plan(JSON.stringify(lock));
    expect(refusedOf(unreachable.json)).toEqual({ "stray@1.0.0": "wardby_package_not_allowed" });

    const outOfRange = await setup(chain, { allowlist: ["a@^2"] }).plan(chainLock);
    expect(outOfRange.json.approved).toBe(0);
    expect(Object.values(refusedOf(outOfRange.json))).toEqual([
      "wardby_package_not_allowed",
      "wardby_package_not_allowed",
      "wardby_package_not_allowed",
    ]);
  });

  it("starts from scope wildcard roots and from aliased root dependencies", async () => {
    const registry: FakeRegistry = { "@s/ui": { "1.0.0": { deps: { dep: "^1" } } }, dep: { "1.0.0": {} } };
    const lock = lockfileOf(
      { ui: "npm:@s/ui@^1" },
      { "node_modules/ui": { name: "@s/ui", ...locked("@s/ui", "1.0.0") }, "node_modules/dep": locked("dep", "1.0.0") },
    );
    const { json } = await setup(registry, { allowlist: ["@s/*"] }).plan(lock);
    expect(json).toEqual({ approved: 2, refused: [] });
  });

  describe("allowlisted entries no project declares (npm overrides)", () => {
    // p asks for exactly m@1.0.0; an override installs m@1.5.0, which depends on x.
    const overrides: FakeRegistry = {
      p: { "1.0.0": { deps: { m: "1.0.0" } } },
      m: { "1.0.0": {}, "1.5.0": { deps: { x: "^1.0.0" } } },
      x: { "1.2.0": {}, "2.0.0": { deps: { y: "^1.0.0" } } },
      y: { "1.0.0": {} },
    };
    const overridesLock = (xVersion = "1.2.0", extra: Record<string, unknown> = {}) =>
      lockfileOf(
        { p: "^1.0.0" },
        {
          "node_modules/p": locked("p", "1.0.0"),
          "node_modules/m": locked("m", "1.5.0"),
          "node_modules/x": locked("x", xVersion),
          ...extra,
        },
      );

    it("starts from an allowlisted override version and walks its dependencies", async () => {
      const { plan, store } = setup(overrides, { allowlist: ["p", "m"] });
      const { json } = await plan(overridesLock());
      expect(json).toEqual({ approved: 3, refused: [] });
      expect(approvedOf(store)).toEqual(["m@1.5.0", "p@1.0.0", "x@1.2.0"]);
    });

    it("keeps refusing an override whose name is not allowlisted, and what hangs off it", async () => {
      const { json } = await setup(overrides, { allowlist: ["p"] }).plan(overridesLock());
      expect(refusedOf(json)).toEqual({
        "m@1.5.0": "wardby_package_not_allowed",
        "x@1.2.0": "wardby_package_not_allowed",
      });
    });

    it("follows a nested override when its name is allowlisted too", async () => {
      // m@1.5.0 asks for x ^1.0.0; a second override installs x@2.0.0, which depends on y.
      const lock = overridesLock("2.0.0", { "node_modules/y": locked("y", "1.0.0") });
      const allowed = setup(overrides, { allowlist: ["p", "m", "x"] });
      expect((await allowed.plan(lock)).json).toEqual({ approved: 4, refused: [] });
      expect(approvedOf(allowed.store)).toEqual(["m@1.5.0", "p@1.0.0", "x@2.0.0", "y@1.0.0"]);

      const notAllowed = await setup(overrides, { allowlist: ["p", "m"] }).plan(lock);
      expect(refusedOf(notAllowed.json)).toEqual({
        "x@2.0.0": "wardby_package_not_allowed",
        "y@1.0.0": "wardby_package_not_allowed",
      });
    });

    it("starts only from versions inside the allowlisted range", async () => {
      const { json } = await setup(overrides, { allowlist: ["p", "m@^2"] }).plan(overridesLock());
      expect(refusedOf(json)).toEqual({
        "m@1.5.0": "wardby_package_not_allowed",
        "x@1.2.0": "wardby_package_not_allowed",
      });
    });

    it("still refuses a start that is too new, or carries a blocking advisory or malware", async () => {
      const tooNew: FakeRegistry = {
        ...overrides,
        m: { ...overrides.m, "1.5.0": { deps: { x: "^1.0.0" }, published: NEW } },
      };
      const young = await setup(tooNew, { allowlist: ["p", "m", "x"] }).plan(overridesLock());
      expect(refusedOf(young.json)).toEqual({ "m@1.5.0": "wardby_version_filtered" });

      const advisory = await setup(overrides, { allowlist: ["p", "m"], withheld: { "m@1.5.0": ["GHSA-high"] } }).plan(
        overridesLock(),
      );
      expect(refusedOf(advisory.json)).toEqual({
        "m@1.5.0": "wardby_version_filtered",
        "x@1.2.0": "wardby_package_not_allowed",
      });

      const malware = await setup(overrides, {
        allowlist: ["p", "m"],
        // As in "never approves malware…": MAL- ids can't be listed in a policy at all.
        advisories: { "m@1.5.0": [{ id: "GHSA-mal", malware: true, aliases: ["MAL-2026-1"] }] },
        policy: { acceptedAdvisories: ["GHSA-mal"] },
      }).plan(overridesLock());
      expect(refusedOf(malware.json)).toEqual({
        "m@1.5.0": "wardby_version_filtered",
        "x@1.2.0": "wardby_package_not_allowed",
      });
    });

    it("still refuses a forged integrity on a start", async () => {
      const lock = JSON.parse(overridesLock());
      lock.packages["node_modules/m"].integrity = sriOf(new TextEncoder().encode("evil bytes"));
      const { json } = await setup(overrides, { allowlist: ["p", "m"] }).plan(JSON.stringify(lock));
      expect(refusedOf(json)).toEqual({
        "m@1.5.0": "wardby_lockfile_integrity_mismatch",
        "x@1.2.0": "wardby_package_not_allowed",
      });
    });
  });

  it("follows nesting, aliases and peer dependencies, and ignores declared dependencies not installed", async () => {
    const registry: FakeRegistry = {
      a: { "1.0.0": { deps: { dep: "^1", "b-cjs": "npm:b@^2" }, peer: { react: ">=18" }, optional: { opt: "^1" } } },
      dep: { "1.0.0": {}, "2.0.0": {} },
      b: { "2.0.0": {} },
      react: { "19.0.0": {} },
      top: { "1.0.0": { deps: { dep: "^2" } } },
    };
    const lock = lockfileOf(
      { a: "^1", top: "^1" },
      {
        "node_modules/a": locked("a", "1.0.0"),
        "node_modules/a/node_modules/dep": locked("dep", "1.0.0"),
        "node_modules/dep": locked("dep", "2.0.0"),
        "node_modules/b-cjs": { name: "b", ...locked("b", "2.0.0") },
        "node_modules/react": locked("react", "19.0.0", { peer: true }),
        "node_modules/top": locked("top", "1.0.0"),
      },
    );
    const { json, status } = await setup(registry, { allowlist: ["a", "top"] }).plan(lock);
    expect(status).toBe(200);
    expect(json).toEqual({ approved: 6, refused: [] });
  });

  it("refuses a version newer than the release-age limit", async () => {
    const registry: FakeRegistry = { ...chain, b: { "1.1.0": { deps: { c: "~2.0.0" }, published: NEW } } };
    const { json, store } = await (async () => {
      const s = setup(registry);
      return { json: (await s.plan(chainLock)).json, store: s.store };
    })();
    expect(refusedOf(json)).toEqual({ "b@1.1.0": "wardby_version_filtered", "c@2.0.3": "wardby_package_not_allowed" });
    expect(approvedOf(store)).toEqual(["a@1.0.0"]);
  });

  it("refuses a version with a HIGH advisory; a refusal only blocks what depends on it", async () => {
    // a -> b -> c and a -> d -> c: withholding b leaves c reachable through d.
    const registry: FakeRegistry = {
      a: { "1.0.0": { deps: { b: "^1", d: "^1" } } },
      b: { "1.0.0": { deps: { c: "^1", onlyb: "^1" } } },
      d: { "1.0.0": { deps: { c: "^1" } } },
      c: { "1.0.0": {} },
      onlyb: { "1.0.0": {} },
    };
    const lock = lockfileOf(
      { a: "^1" },
      Object.fromEntries(["a", "b", "c", "d", "onlyb"].map((name) => [`node_modules/${name}`, locked(name, "1.0.0")])),
    );
    const { plan, store } = setup(registry, { withheld: { "b@1.0.0": ["GHSA-high"] } });
    const { json } = await plan(lock);
    expect(refusedOf(json)).toEqual({
      "b@1.0.0": "wardby_version_filtered",
      "onlyb@1.0.0": "wardby_package_not_allowed",
    });
    expect(approvedOf(store)).toEqual(["a@1.0.0", "c@1.0.0", "d@1.0.0"]);
    expect(json.refused.find((refusal: { name: string }) => refusal.name === "b").reason).toContain("GHSA-high");
  });

  it("refuses non-registry entries, and never approves or refuses bundled ones", async () => {
    const lock = JSON.parse(chainLock);
    lock.packages["node_modules/gitdep"] = { version: "1.0.0", resolved: "git+https://github.com/x/y.git#abc" };
    lock.packages["node_modules/a/node_modules/inner"] = { version: "1.0.0", inBundle: true };
    const { json } = await setup(chain).plan(JSON.stringify(lock));
    expect(refusedOf(json)).toEqual({ "gitdep@1.0.0": "wardby_lockfile_entry_unsupported" });
    expect(json.approved).toBe(3);
  });

  it("refuses an entry the registry cannot be read for, and approves the rest", async () => {
    const npm = fakeNpm(chain);
    const upstream: UpstreamFetch = async (url, init) =>
      url === "https://registry.npmjs.org/c/2.0.3" ? new Response("", { status: 503 }) : npm.upstream(url, init);
    const { json, store } = await (async () => {
      const s = setup(chain, { upstream });
      return { json: (await s.plan(chainLock)).json, store: s.store };
    })();
    expect(refusedOf(json)).toEqual({ "c@2.0.3": "wardby_upstream_error" });
    expect(approvedOf(store)).toEqual(["a@1.0.0", "b@1.1.0"]);
  });

  it("fails the whole plan closed when OSV is unavailable", async () => {
    const { plan, store } = setup(chain, {
      audit: async () => {
        throw new RegistryError(503, "wardby_audit_unavailable", "OSV down");
      },
    });
    const { status, json } = await plan(chainLock);
    expect(status).toBe(503);
    expect(json.error).toContain("wardby_audit_unavailable");
    expect(store.approvals.size).toBe(0);
  });

  it("refuses lockfile v1, too many entries and a bad token", async () => {
    const v1 = await setup(chain).plan(JSON.stringify({ lockfileVersion: 1, dependencies: {} }));
    expect([v1.status, v1.json.error]).toEqual([400, expect.stringContaining("wardby_lockfile_unsupported")]);
    const tooMany = await setup(chain, { planMaxEntries: 2 }).plan(chainLock);
    expect([tooMany.status, tooMany.json.error]).toEqual([413, expect.stringContaining("wardby_lockfile_too_large")]);
    const { service } = setup(chain);
    const bad = await service.plan({
      ecosystem: "npm",
      token: "nope",
      readBody: async () => {
        throw new Error("the body must not be read for a bad token");
      },
      signal: new AbortController().signal,
    });
    expect(bad.status).toBe(401);
  });

  it("runs one plan per run at a time", async () => {
    const npm = fakeNpm(chain);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const upstream: UpstreamFetch = async (url, init) => {
      await gate;
      return npm.upstream(url, init);
    };
    const { plan } = setup(chain, { upstream });
    const first = plan(chainLock);
    const second = await plan(chainLock);
    expect([second.status, second.json.error]).toEqual([429, expect.stringContaining("wardby_plan_in_progress")]);
    release();
    expect((await first).json.approved).toBe(3);
    expect((await plan(chainLock)).status).toBe(200);
  });

  it("reads a queued plan's body only once a global slot frees", async () => {
    const npm = fakeNpm(chain);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const upstream: UpstreamFetch = async (url, init) => {
      await gate;
      return npm.upstream(url, init);
    };
    const { service, store } = setup(chain, { upstream, planConcurrency: 1 });
    store.contexts.set(capabilityHash("rrg_token2"), {
      runId: "run-2",
      deadlineAt: new Date(NOW.getTime() + DAY),
      allowlist: { npm: ["a"] },
      policy: {},
      repository: "owner/repo",
      cacheImage: null,
      dependencyCache: false,
      packageAudit: null,
    });
    const reads: string[] = [];
    const planFor = (token: string) =>
      service.plan({
        ecosystem: "npm",
        token,
        readBody: async () => {
          reads.push(token);
          return chainLock;
        },
        signal: new AbortController().signal,
      });
    const first = planFor("rrg_token");
    const second = planFor("rrg_token2");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads).toEqual(["rrg_token"]);
    release();
    expect([(await first).status, (await second).status]).toEqual([200, 200]);
    expect(reads).toEqual(["rrg_token", "rrg_token2"]);
  });

  it("caps the plans one run may make", async () => {
    const { plan } = setup(chain, { planMaxPerRun: 2 });
    expect((await plan(chainLock)).status).toBe(200);
    expect((await plan(chainLock)).status).toBe(200);
    const third = await plan(chainLock);
    expect([third.status, third.json.error]).toEqual([429, expect.stringContaining("wardby_plan_limit")]);
  });

  it("stops at its time bound with a retryable 503, keeping what it verified", async () => {
    const npm = fakeNpm(chain);
    const upstream: UpstreamFetch = async (url, init) =>
      url === "https://registry.npmjs.org/b/1.1.0"
        ? new Promise<Response>((_, reject) =>
            init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error), { once: true }),
          )
        : npm.upstream(url, init);
    const { plan, store } = setup(chain, { upstream, planTimeoutMs: 50 });
    const { status, json } = await plan(chainLock);
    expect(status).toBe(503);
    expect(json.error).toContain("wardby_plan_incomplete");
    expect(store.approvals.size).toBe(0);
    expect([...store.facts.values()].map((fact) => fact.name)).toEqual(["a"]);
  });
});

async function drain(response: RegistryResponse): Promise<string> {
  if ("body" in response) return response.body;
  return new Response(response.stream).text();
}

describe("downloads of approved versions", () => {
  const download = (name: string, version: string) => ({
    method: "GET",
    ecosystem: "npm",
    subpath: `${name}/-/${name}-${version}.tgz`,
    token: "rrg_token",
    signal: new AbortController().signal,
  });

  it("serves an approved version directly: no metadata, no graph walk", async () => {
    const { plan, service, store, calls } = setup(chain);
    await plan(chainLock);
    calls.length = 0;
    const response = await service.handle(download("c", "2.0.3"));
    expect(response.status).toBe(200);
    expect(await drain(response)).toBe("tarball c@2.0.3");
    expect(calls).toEqual([tarballUrl("c", "2.0.3")]);
    expect(store.fetches.at(-1)).toMatchObject({ name: "c", version: "2.0.3", outcome: "served" });
  });

  it("allows a metadata request for a name the plan approved, with no graph walk", async () => {
    // npm re-reads the metadata of packages already in the lockfile (e.g.
    // on `npm install <new package>`); c is reachable only through a and b.
    const { plan, service, store, calls } = setup(chain);
    await plan(chainLock);
    calls.length = 0;
    const response = await service.handle({ ...download("c", "2.0.3"), subpath: "c" });
    expect(response.status).toBe(200);
    expect(calls).toEqual(["https://registry.npmjs.org/c"]);
    expect(await store.isAllowedDependency("run-1", "npm", "c")).toBe(true);
  });

  it("checks the download against the approved integrity", async () => {
    const npm = fakeNpm(chain);
    let tamper = false;
    const upstream: UpstreamFetch = async (url, init) =>
      tamper && url.endsWith(".tgz") ? new Response("tampered") : npm.upstream(url, init);
    const { plan, service, store } = setup(chain, { upstream });
    await plan(chainLock);
    tamper = true;
    const response = await service.handle(download("c", "2.0.3"));
    await expect(drain(response)).rejects.toThrow();
    expect(store.fetches.at(-1)).toMatchObject({ name: "c", outcome: "refused", reason: "wardby_integrity_mismatch" });
  });

  it("answers a version the plan refused as too new straight from the plan: no upstream call, no walk", async () => {
    const registry: FakeRegistry = { ...chain, b: { "1.1.0": { deps: { c: "~2.0.0" }, published: NEW } } };
    const { plan, service, store, calls } = setup(registry);
    await plan(chainLock);
    calls.length = 0;
    const fetchesBefore = store.fetches.length;
    for (const attempt of [1, 2]) {
      const tooNew = await service.handle(download("b", "1.1.0"));
      expect([attempt, tooNew.status, await drain(tooNew)]).toEqual([
        attempt,
        403,
        expect.stringMatching(/wardby_version_filtered: .*newer than the release-age limit/),
      ]);
    }
    expect(calls).toEqual([]);
    // Only the approved name became an allowance; nothing walked.
    expect([...store.allowances].map((key) => key.split("\0")[2])).toEqual(["a"]);
    // Recorded as a download refusal, the retried one once.
    expect(store.fetches.slice(fetchesBefore).map((fetch) => [fetch.name, fetch.version, fetch.reason])).toEqual([
      ["b", "1.1.0", "wardby_version_filtered"],
    ]);
  });

  it("stores only verdicts about the version itself: an unreachable entry's download takes the usual path", async () => {
    const registry: FakeRegistry = { ...chain, b: { "1.1.0": { deps: { c: "~2.0.0" }, published: NEW } } };
    const { plan, service, store, calls } = setup(registry);
    const { json } = await plan(chainLock);
    expect(refusedOf(json)).toEqual({ "b@1.1.0": "wardby_version_filtered", "c@2.0.3": "wardby_package_not_allowed" });
    expect(answering(store).map((refusal) => `${refusal.name}@${refusal.version}`)).toEqual(["b@1.1.0"]);
    calls.length = 0;
    // c was refused only because the lockfile reaches it through b: the
    // walk decides it (and, b being too new, refuses it too).
    const response = await service.handle(download("c", "2.0.3"));
    expect(response.status).toBe(403);
    expect(calls).toContain("https://registry.npmjs.org/a");
  });

  it("a too-new refusal lapses once the version is old enough", async () => {
    const registry: FakeRegistry = { ...chain, b: { "1.1.0": { deps: { c: "~2.0.0" }, published: NEW } } };
    let now = NOW;
    const { plan, service } = setup(registry, { now: () => now });
    await plan(chainLock);
    expect((await service.handle(download("b", "1.1.0"))).status).toBe(403);
    now = new Date(NOW.getTime() + 3 * DAY);
    const aged = await service.handle(download("b", "1.1.0"));
    expect([aged.status, await drain(aged)]).toEqual([200, "tarball b@1.1.0"]);
  });

  it("scenario A: an overrides-forced version the lockfile doesn't reach is not stored, and the walk can allow it", async () => {
    // `overrides` forced c to 3.0.0 under b, whose registry range is ~2.0.0.
    const registry: FakeRegistry = { ...chain, c: { "2.0.3": {}, "3.0.0": {} } };
    const lock = JSON.parse(chainLock);
    lock.packages["node_modules/c"] = locked("c", "3.0.0");
    const { plan, service, store } = setup(registry);
    const { json } = await plan(JSON.stringify(lock));
    expect(refusedOf(json)).toEqual({ "c@3.0.0": "wardby_package_not_allowed" });
    expect(answering(store).length).toBe(0);
    const response = await service.handle(download("c", "3.0.0"));
    expect([response.status, await drain(response)]).toEqual([200, "tarball c@3.0.0"]);
  });

  it("scenario B: a hostile entry claiming another package's name@version does not block that package", async () => {
    const registry: FakeRegistry = { ...chain, react: { "18.3.1": {} } };
    const lock = JSON.parse(chainLock);
    lock.packages["node_modules/zzz"] = {
      name: "react",
      version: "18.3.1",
      resolved: tarballUrl("react", "18.3.1"),
      integrity: "sha512-bogus",
    };
    const { plan, service, store } = setup(registry, { allowlist: ["a", "react"] });
    const { json } = await plan(JSON.stringify(lock));
    // react is allowlisted, so the forged entry is a start and its forged integrity is caught.
    expect(refusedOf(json)["react@18.3.1"]).toBe("wardby_lockfile_integrity_mismatch");
    expect(answering(store).length).toBe(0);
    const response = await service.handle(download("react", "18.3.1"));
    expect([response.status, await drain(response)]).toEqual([200, "tarball react@18.3.1"]);
  });

  it("answers an advisory refusal naming the advisory, and sends a failed registry read down the usual path", async () => {
    const npm = fakeNpm(chain);
    const upstream: UpstreamFetch = async (url, init) =>
      url === "https://registry.npmjs.org/c/2.0.3" ? new Response("", { status: 503 }) : npm.upstream(url, init);
    const { plan, service, store } = setup(chain, { upstream, withheld: { "b@1.1.0": ["GHSA-high"] } });
    await plan(chainLock);
    const advisory = await service.handle(download("b", "1.1.0"));
    expect([advisory.status, await drain(advisory)]).toEqual([403, expect.stringContaining("GHSA-high")]);
    expect(answering(store).map((refusal) => `${refusal.name}:${refusal.code}`)).toEqual(["b:wardby_version_filtered"]);
  });

  it("never downloads an approved version from outside the adapter's hosts", async () => {
    const { service, store, calls } = setup(chain);
    await store.putVersionFacts("npm", [
      {
        name: "c",
        version: "2.0.3",
        publishedAt: new Date(OLD),
        integrity: sriOf(tarballOf("c", "2.0.3")),
        downloadUrl: "https://evil.example/c-2.0.3.tgz",
        dependencies: [],
      },
    ]);
    await store.approveVersions("run-1", "npm", [
      { name: "c", version: "2.0.3", integrity: sriOf(tarballOf("c", "2.0.3")) },
    ]);
    const response = await service.handle(download("c", "2.0.3"));
    expect([response.status, await drain(response)]).toEqual([
      502,
      expect.stringContaining("wardby_upstream_host_not_allowed"),
    ]);
    expect(calls).toEqual([]);
  });

  it("an approval of a version wins over a plan refusal of it", async () => {
    const { plan, service, store } = setup(chain, { withheld: { "c@2.0.3": ["GHSA-was-high"] } });
    await plan(chainLock);
    expect(answering(store).length).toBe(1);
    // A later plan approves it (the advisory was withdrawn).
    await setup(chain, { store }).plan(chainLock);
    const response = await service.handle(download("c", "2.0.3"));
    expect([response.status, await drain(response)]).toEqual([200, "tarball c@2.0.3"]);
  });

  it("sends an unapproved version of an approved name down the usual path", async () => {
    const registry: FakeRegistry = { ...chain, c: { "2.0.3": {}, "3.0.0": {} } };
    const { plan, service, calls } = setup(registry);
    await plan(chainLock);
    calls.length = 0;
    const response = await service.handle(download("c", "3.0.0"));
    // Not approved: the version filter decides it from metadata. The plan
    // approved the name c, which made it an allowance (as a walk would), so
    // c's other kept versions are served with no walk.
    expect(response.status).toBe(200);
    expect(calls).toEqual(["https://registry.npmjs.org/c", tarballUrl("c", "3.0.0")]);
  });
});

describe("lockfile plans and accepted advisories (packagePolicy.acceptedAdvisories)", () => {
  const download = (name: string, version: string) => ({
    method: "GET",
    ecosystem: "npm",
    subpath: `${name}/-/${name}-${version}.tgz`,
    token: "rrg_token",
    signal: new AbortController().signal,
  });
  const high = (id: string, aliases: string[] = []): WithheldAdvisory => ({ id, malware: false, aliases });
  const accepting = (...ids: string[]) => ({ acceptedAdvisories: ids });

  it("refuses a HIGH-only version without the policy: the plan refusal answers its download", async () => {
    const { plan, service, store } = setup(chain, { advisories: { "c@2.0.3": [high("GHSA-high")] } });
    const { json } = await plan(chainLock);
    expect(refusedOf(json)).toEqual({ "c@2.0.3": "wardby_version_filtered" });
    expect(approvedOf(store)).toEqual(["a@1.0.0", "b@1.1.0"]);
    const response = await service.handle(download("c", "2.0.3"));
    expect([response.status, await drain(response)]).toEqual([403, expect.stringContaining("GHSA-high")]);
    expect(store.fetches.some((fetch) => fetch.outcome === "served")).toBe(false);
  });

  it("approves it with the policy, keeps the waiver on the approval, and records it on the served row", async () => {
    const { plan, service, store } = setup(chain, {
      advisories: { "c@2.0.3": [high("GHSA-high", ["CVE-2026-1"])] },
      policy: accepting("CVE-2026-1"),
    });
    const { json } = await plan(chainLock);
    expect(json).toEqual({ approved: 3, refused: [] });
    expect(answering(store).length).toBe(0);
    expect([...store.approvals.values()].find((approval) => approval.name === "c")).toMatchObject({
      acceptedAdvisories: ["GHSA-high"],
    });
    // A version that needed no waiver carries none.
    expect([...store.approvals.values()].find((approval) => approval.name === "b")).not.toHaveProperty(
      "acceptedAdvisories",
    );
    const response = await service.handle(download("c", "2.0.3"));
    expect([response.status, await drain(response)]).toEqual([200, "tarball c@2.0.3"]);
    expect(store.fetches.at(-1)).toMatchObject({
      name: "c",
      version: "2.0.3",
      outcome: "served",
      reason: "accepted advisories: GHSA-high",
    });
    const plain = await service.handle(download("b", "1.1.0"));
    expect(plain.status).toBe(200);
    await drain(plain);
    expect(store.fetches.at(-1)).toMatchObject({ name: "b", outcome: "served" });
    expect(store.fetches.at(-1)).not.toHaveProperty("reason");
  });

  it("never approves malware, even when the policy lists its id or alias", async () => {
    const { plan, service, store } = setup(chain, {
      advisories: { "c@2.0.3": [{ id: "GHSA-mal", malware: true, aliases: ["MAL-2026-1"] }] },
      policy: accepting("GHSA-mal"),
    });
    const { json } = await plan(chainLock);
    expect(refusedOf(json)).toEqual({ "c@2.0.3": "wardby_version_filtered" });
    expect(approvedOf(store)).toEqual(["a@1.0.0", "b@1.1.0"]);
    const response = await service.handle(download("c", "2.0.3"));
    expect([response.status, await drain(response)]).toEqual([403, expect.stringContaining("GHSA-mal")]);
  });

  it("still refuses a version with two advisories when only one is accepted, naming the one left", async () => {
    const { plan, store } = setup(chain, {
      advisories: { "c@2.0.3": [high("GHSA-one"), high("GHSA-two")] },
      policy: accepting("GHSA-one"),
    });
    const { json } = await plan(chainLock);
    expect(refusedOf(json)).toEqual({ "c@2.0.3": "wardby_version_filtered" });
    const reason = json.refused[0].reason as string;
    expect(reason).toContain("GHSA-two");
    expect(reason).not.toContain("GHSA-one");
    expect(approvedOf(store)).toEqual(["a@1.0.0", "b@1.1.0"]);
  });

  it("a waived parent keeps what is reachable only through it", async () => {
    const { plan, store } = setup(chain, {
      advisories: { "b@1.1.0": [high("GHSA-high")] },
      policy: accepting("GHSA-high"),
    });
    const { json } = await plan(chainLock);
    expect(json).toEqual({ approved: 3, refused: [] });
    expect(approvedOf(store)).toEqual(["a@1.0.0", "b@1.1.0", "c@2.0.3"]);
  });
});

describe("lockfile plans and the dependency cache", () => {
  const lockHashOf = (body: string) => createHash("sha256").update(body).digest("hex");
  const hashesOf = (store: MemoryRegistryStore) => store.cacheSessions.get("run-1")?.lockHashes ?? [];

  it("records the planned lockfile's sha256 when the plan approves it with no refusals", async () => {
    const { plan, store } = setup(chain, { dependencyCache: true });
    expect((await plan(chainLock)).json).toEqual({ approved: 3, refused: [] });
    expect(hashesOf(store)).toEqual([lockHashOf(chainLock)]);
    // Planned again: recorded once.
    await plan(chainLock);
    expect(hashesOf(store)).toEqual([lockHashOf(chainLock)]);
  });

  it("records nothing for a plan with any refusal", async () => {
    const lock = JSON.parse(chainLock);
    lock.packages["node_modules/b"].integrity = sriOf(new TextEncoder().encode("evil bytes"));
    const { plan, store } = setup(chain, { dependencyCache: true });
    expect((await plan(JSON.stringify(lock))).json.refused).not.toEqual([]);
    expect(hashesOf(store)).toEqual([]);
  });

  it("records nothing when the run's agent has not enabled the cache", async () => {
    const { plan, store } = setup(chain);
    await plan(chainLock);
    expect(hashesOf(store)).toEqual([]);
  });

  it("records nothing once the session is sealed, or past the cap", async () => {
    const sealed = new MemoryRegistryStore();
    sealed.cacheSessions.set("run-1", { lockHashes: [], sealedAt: NOW, createdAt: NOW });
    await setup(chain, { dependencyCache: true, store: sealed }).plan(chainLock);
    expect(hashesOf(sealed)).toEqual([]);

    const full = new MemoryRegistryStore();
    const eight = Array.from({ length: 8 }, (_, index) => lockHashOf(`lock ${index}`));
    full.cacheSessions.set("run-1", { lockHashes: [...eight], sealedAt: null, createdAt: NOW });
    await setup(chain, { dependencyCache: true, store: full }).plan(chainLock);
    expect(hashesOf(full)).toEqual(eight);
  });
});

describe("metadata misses and the run's lockfile plans", () => {
  // a also declares d, which no lockfile below installs: d is reachable in
  // the approved graph but never approved by a plan.
  const withD: FakeRegistry = { ...chain, a: { "1.0.0": { deps: { b: "^1.0.0", d: "^1.0.0" } } }, d: { "1.0.0": {} } };
  const metadata = (name: string) => ({
    method: "GET",
    ecosystem: "npm",
    subpath: name,
    token: "rrg_token",
    signal: new AbortController().signal,
  });
  const v1Lock = JSON.stringify({ lockfileVersion: 1, dependencies: {} });

  it("with no plan, refuses a reachable name at once, with no walk", async () => {
    const { service, store, calls } = setup(withD);
    const response = await service.handle(metadata("d"));
    expect([response.status, await drain(response)]).toEqual([
      403,
      expect.stringContaining("wardby_package_not_allowed:"),
    ]);
    expect(calls).toEqual([]);
    expect(store.fetches).toMatchObject([{ name: "d", outcome: "refused", reason: "wardby_package_not_allowed" }]);
  });

  it("after a clean plan, refuses a reachable name the plan did not approve at once, with no walk", async () => {
    const { plan, service, calls } = setup(withD);
    expect((await plan(chainLock)).json).toEqual({ approved: 3, refused: [] });
    calls.length = 0;
    const response = await service.handle(metadata("d"));
    expect(response.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("after a plan with a refusal, walks for a metadata miss and finds a reachable name", async () => {
    // overrides forced c to 3.0.0 under b's ~2.0.0: the plan refuses it.
    const registry: FakeRegistry = { ...withD, c: { "2.0.3": {}, "3.0.0": {} } };
    const lock = JSON.parse(chainLock);
    lock.packages["node_modules/c"] = locked("c", "3.0.0");
    const { plan, service, calls } = setup(registry);
    expect(refusedOf((await plan(JSON.stringify(lock))).json)).toEqual({ "c@3.0.0": "wardby_package_not_allowed" });
    calls.length = 0;
    const response = await service.handle(metadata("d"));
    expect(response.status).toBe(200);
    // The walk read a (its trimmed packument) to find d.
    expect(calls).toContain("https://registry.npmjs.org/a");
  });

  it("after a plan refused as an unsupported lockfile (400), walks for a metadata miss", async () => {
    const { plan, service, calls } = setup(withD);
    expect((await plan(v1Lock)).status).toBe(400);
    const response = await service.handle(metadata("c"));
    expect(response.status).toBe(200);
    expect(calls).toContain("https://registry.npmjs.org/b");
  });

  it("after a plan that timed out, walks for a metadata miss", async () => {
    const npm = fakeNpm(withD);
    let hang = true;
    const upstream: UpstreamFetch = async (url, init) =>
      hang && url === "https://registry.npmjs.org/b/1.1.0"
        ? new Promise<Response>((_, reject) =>
            init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error), { once: true }),
          )
        : npm.upstream(url, init);
    const { plan, service } = setup(withD, { upstream, planTimeoutMs: 50 });
    expect((await plan(chainLock)).status).toBe(503);
    hang = false;
    await expect(service.handle(metadata("d"))).resolves.toMatchObject({ status: 200 });
  });

  it("keeps the fallback for the run: a clean plan after a failed one does not reset it", async () => {
    const { plan, service } = setup(withD);
    expect((await plan(v1Lock)).status).toBe(400);
    expect((await plan(chainLock)).json).toEqual({ approved: 3, refused: [] });
    await expect(service.handle(metadata("d"))).resolves.toMatchObject({ status: 200 });
  });
});

const sri = (name: string, version: string) => sriOf(tarballOf(name, version));

describe("pnpm and yarn lockfiles", () => {
  // The chain (a -> b -> c) as each client writes it; `integrity` overrides
  // one entry's lockfile integrity, `extraEdge` adds a dependency the
  // registry's b@1.1.0 does not declare.
  const pnpmV9 = (integrity: Record<string, string> = {}) => `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      a:
        specifier: ^1.0.0
        version: 1.0.0

packages:

  a@1.0.0:
    resolution: {integrity: ${integrity.a ?? sri("a", "1.0.0")}}

  b@1.1.0:
    resolution: {integrity: ${integrity.b ?? sri("b", "1.1.0")}}

  c@2.0.3:
    resolution: {integrity: ${integrity.c ?? sri("c", "2.0.3")}}

snapshots:

  a@1.0.0:
    dependencies:
      b: 1.1.0

  b@1.1.0:
    dependencies:
      c: 2.0.3

  c@2.0.3: {}
`;
  const pnpmV6 = () => `lockfileVersion: '6.0'

dependencies:
  a:
    specifier: ^1.0.0
    version: 1.0.0

packages:

  /a@1.0.0:
    resolution: {integrity: ${sri("a", "1.0.0")}}
    dependencies:
      b: 1.1.0
    dev: false

  /b@1.1.0:
    resolution: {integrity: ${sri("b", "1.1.0")}}
    dependencies:
      c: 2.0.3
    dev: false

  /c@2.0.3:
    resolution: {integrity: ${sri("c", "2.0.3")}}
    dev: false
`;
  const yarnClassic = (
    integrity: Record<string, string> = {},
  ) => `# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.
# yarn lockfile v1


a@^1.0.0:
  version "1.0.0"
  resolved "https://registry.yarnpkg.com/a/-/a-1.0.0.tgz"
  integrity ${integrity.a ?? sri("a", "1.0.0")}
  dependencies:
    b "^1.0.0"

b@^1.0.0:
  version "1.1.0"
  resolved "https://registry.yarnpkg.com/b/-/b-1.1.0.tgz"
  integrity ${integrity.b ?? sri("b", "1.1.0")}
  dependencies:
    c "~2.0.0"

c@~2.0.0:
  version "2.0.3"
  resolved "http://wardby-proxy:8787/registry/npm/c/-/c-2.0.3.tgz"
  integrity ${integrity.c ?? sri("c", "2.0.3")}
`;
  const yarnBerry = (extraEdge = false) => `# This file is generated by running "yarn install" inside your project.
# Manual changes might be lost - proceed with caution!

__metadata:
  version: 8
  cacheKey: 10c0

"a@npm:^1.0.0":
  version: 1.0.0
  resolution: "a@npm:1.0.0"
  dependencies:
    b: "npm:^1.0.0"
  checksum: 10c0/0000
  languageName: node
  linkType: hard

"app@workspace:.":
  version: 0.0.0-use.local
  resolution: "app@workspace:."
  dependencies:
    a: "npm:^1.0.0"
  languageName: unknown
  linkType: soft

"b@npm:^1.0.0":
  version: 1.1.0
  resolution: "b@npm:1.1.0"
  dependencies:
    c: "npm:~2.0.0"${extraEdge ? '\n    evil: "npm:^1.0.0"' : ""}
  checksum: 10c0/1111
  languageName: node
  linkType: hard

"c@npm:~2.0.0":
  version: 2.0.3
  resolution: "c@npm:2.0.3"
  checksum: 10c0/2222
  languageName: node
  linkType: hard
${extraEdge ? '\n"evil@npm:^1.0.0":\n  version: 1.0.0\n  resolution: "evil@npm:1.0.0"\n  checksum: 10c0/3333\n  languageName: node\n  linkType: hard\n' : ""}`;

  for (const [format, body] of [
    ["pnpm-lock.yaml v9", pnpmV9()],
    ["pnpm-lock.yaml v6", pnpmV6()],
    ["yarn.lock (classic)", yarnClassic()],
    ["yarn.lock (Berry)", yarnBerry()],
  ] as const) {
    it(`approves a ${format}'s exact versions through the same route, with the registry's integrity`, async () => {
      const { plan, store } = setup(chain);
      const { status, json } = await plan(body);
      expect(status).toBe(200);
      expect(json).toEqual({ approved: 3, refused: [] });
      expect(approvedOf(store)).toEqual(["a@1.0.0", "b@1.1.0", "c@2.0.3"]);
      for (const approval of store.approvals.values())
        expect(approval.integrity).toBe(sri(approval.name, approval.version));
    });
  }

  it("reads a yarn.lock resolved on the request's validated host as the registry's, not elsewhere", async () => {
    const host = "coding-proxy.example.svc.cluster.local:8787";
    const body = yarnClassic().replace("http://wardby-proxy:8787/registry/npm/", `http://${host}/registry/npm/`);
    const onHost = setup(chain);
    expect((await onHost.plan(body, host)).json).toEqual({ approved: 3, refused: [] });
    // Without that host, the same URL is not the proxy's own registry.
    const onAlias = setup(chain);
    expect(refusedOf((await onAlias.plan(body)).json)["c@2.0.3"]).toBeDefined();
  });

  for (const [format, body] of [
    ["pnpm-lock.yaml v9", pnpmV9()],
    ["pnpm-lock.yaml v6", pnpmV6()],
    ["yarn.lock (classic)", yarnClassic()],
    ["yarn.lock (Berry)", yarnBerry()],
  ] as const) {
    it(`labels a ${format}'s direct dependency top-level in package audit mode`, async () => {
      const { plan, store } = setup(chain, { allowlist: ["unrelated"], packageAudit: "audit" });
      const { json } = await plan(body);
      expect(json).toEqual({ approved: 3, refused: [], audited: 3 });
      const auditOf = (name: string) => [...store.approvals.values()].find((approval) => approval.name === name)?.audit;
      expect(auditOf("a")).toEqual({ relation: "top-level" });
      expect(auditOf("b")).toEqual({ relation: "transitive", via: "a" });
      expect(auditOf("c")).toEqual({ relation: "transitive", via: "a" });
    });
  }

  for (const [format, forged] of [
    ["pnpm-lock.yaml", pnpmV9({ b: sriOf(new TextEncoder().encode("evil bytes")) })],
    ["classic yarn.lock", yarnClassic({ b: sriOf(new TextEncoder().encode("evil bytes")) })],
  ] as const) {
    it(`refuses a forged integrity in a ${format}, and what is reachable only through it`, async () => {
      const { plan, store } = setup(chain);
      const { json } = await plan(forged);
      expect(refusedOf(json)).toEqual({
        "b@1.1.0": "wardby_lockfile_integrity_mismatch",
        "c@2.0.3": "wardby_package_not_allowed",
      });
      expect(approvedOf(store)).toEqual(["a@1.0.0"]);
      expect(store.fetches.map((fetch) => [fetch.name, fetch.reason, fetch.filename])).toEqual([
        ["b", "wardby_lockfile_integrity_mismatch", "-/plan"],
        ["c", "wardby_package_not_allowed", "-/plan"],
      ]);
    });
  }

  it("refuses an entry a Berry lockfile links only by a dependency the registry does not declare", async () => {
    const { plan, store } = setup({ ...chain, evil: { "1.0.0": {} } });
    const { json } = await plan(yarnBerry(true));
    expect(refusedOf(json)).toEqual({ "evil@1.0.0": "wardby_package_not_allowed" });
    expect(approvedOf(store)).toEqual(["a@1.0.0", "b@1.1.0", "c@2.0.3"]);
  });

  it("checks a Berry-approved download against the registry's integrity", async () => {
    const npm = fakeNpm(chain);
    let tamper = false;
    const upstream: UpstreamFetch = async (url, init) =>
      tamper && url.endsWith(".tgz") ? new Response("tampered") : npm.upstream(url, init);
    const { plan, service, store } = setup(chain, { upstream });
    await plan(yarnBerry());
    tamper = true;
    const response = await service.handle({
      method: "GET",
      ecosystem: "npm",
      subpath: "c/-/c-2.0.3.tgz",
      token: "rrg_token",
      signal: new AbortController().signal,
    });
    await expect(drain(response)).rejects.toThrow();
    expect(store.fetches.at(-1)).toMatchObject({ name: "c", outcome: "refused", reason: "wardby_integrity_mismatch" });
  });

  it("reads a pnpm or yarn lockfile off the event loop, answering a slow read as incomplete and falling back", async () => {
    const { plan, service } = setup(
      { ...chain, a: { "1.0.0": { deps: { b: "^1.0.0", d: "^1.0.0" } } }, d: { "1.0.0": {} } },
      { planParseTimeoutMs: 1 },
    );
    const { status, json } = await plan(pnpmV9());
    expect(status).toBe(503);
    expect(json).toMatchObject({ error: expect.stringContaining("wardby_plan_incomplete") as unknown });
    const response = await service.handle({
      method: "GET",
      ecosystem: "npm",
      subpath: "d",
      token: "rrg_token",
      signal: new AbortController().signal,
    });
    expect(response.status).toBe(200);
  });

  it("refuses text that is no supported lockfile as unsupported, and falls back for the run", async () => {
    const { plan, service } = setup({
      ...chain,
      a: { "1.0.0": { deps: { b: "^1.0.0", d: "^1.0.0" } } },
      d: { "1.0.0": {} },
    });
    const { status, json } = await plan("some: yaml\n");
    expect(status).toBe(400);
    expect(json).toMatchObject({ error: expect.stringContaining("wardby_lockfile_unsupported") as unknown });
    const response = await service.handle({
      method: "GET",
      ecosystem: "npm",
      subpath: "d",
      token: "rrg_token",
      signal: new AbortController().signal,
    });
    expect(response.status).toBe(200);
  });
});

describe("version documents (corepack's /<name>/<version>)", () => {
  const get = (subpath: string) => ({
    method: "GET",
    ecosystem: "npm",
    subpath,
    token: "rrg_token",
    signal: new AbortController().signal,
  });

  it("serves an allowlisted version's manifest with a proxy download, and only a kept version", async () => {
    const { service } = setup({ ...chain, a: { "1.0.0": { deps: { b: "^1.0.0" } }, "1.1.0": { published: NEW } } });
    const response = await service.handle(get("a/1.0.0"));
    expect(response.status).toBe(200);
    const manifest = JSON.parse((response as { body: string }).body) as Record<string, unknown>;
    expect(manifest).toMatchObject({
      name: "a",
      version: "1.0.0",
      dependencies: { b: "^1.0.0" },
      dist: { tarball: "http://wardby-proxy:8787/registry/npm/a/-/a-1.0.0.tgz", integrity: sri("a", "1.0.0") },
    });
    // Too new for the release age, and not published at all.
    for (const subpath of ["a/1.1.0", "a/9.9.9"]) {
      const refused = await service.handle(get(subpath));
      expect(refused.status).toBe(404);
      expect((refused as { body: string }).body).toContain("wardby_version_filtered");
    }
  });

  it("refuses a name that is not allowed, as a metadata request would be", async () => {
    const { service } = setup({ ...chain, stranger: { "1.0.0": {} } });
    const response = await service.handle(get("stranger/1.0.0"));
    expect(response.status).toBe(403);
    expect((response as { body: string }).body).toContain("wardby_package_not_allowed");
  });
});

describe("lockfile plans in package audit mode", () => {
  // a is allowlisted; b is not, and declares c.
  const registry: FakeRegistry = {
    a: { "1.0.0": {}, "2.0.0": {} },
    b: { "1.0.0": { deps: { c: "^1" } } },
    c: { "1.0.0": {} },
  };
  const lock = lockfileOf(
    { a: "^1", b: "^1" },
    {
      "node_modules/a": locked("a", "1.0.0"),
      "node_modules/b": locked("b", "1.0.0", { dependencies: { c: "^1" } }),
      "node_modules/c": locked("c", "1.0.0"),
    },
  );
  const approvalOf = (store: MemoryRegistryStore, name: string) =>
    [...store.approvals.values()].find((approval) => approval.name === name);
  const high: WithheldAdvisory = { id: "GHSA-high", malware: false, aliases: [], severity: "HIGH", summary: "bad" };
  const download = (name: string, version: string) => ({
    method: "GET",
    ecosystem: "npm",
    subpath: `${name}/-/${name}-${version}.tgz`,
    token: "rrg_token",
    signal: new AbortController().signal,
  });

  it("off: refuses what the allowlist does not reach", async () => {
    const { plan } = setup(registry);
    const { json } = await plan(lock);
    expect(refusedOf(json)).toEqual({
      "b@1.0.0": "wardby_package_not_allowed",
      "c@1.0.0": "wardby_package_not_allowed",
    });
    expect(json).not.toHaveProperty("audited");
  });

  it("audit: approves unreachable entries that pass every check, marking each with its relation", async () => {
    const { plan, store } = setup(registry, { packageAudit: "audit" });
    const { json } = await plan(lock);
    expect(json).toEqual({ approved: 3, refused: [], audited: 2 });
    expect(approvalOf(store, "a")).not.toHaveProperty("audit");
    expect(approvalOf(store, "b")?.audit).toEqual({ relation: "top-level" });
    expect(approvalOf(store, "c")?.audit).toEqual({ relation: "transitive", via: "b" });
    // Their names are allowances tagged with the audited package that brought them.
    expect(await store.findAllowance("run-1", "npm", "b")).toEqual({ auditedVia: "b" });
    expect(await store.findAllowance("run-1", "npm", "c")).toEqual({ auditedVia: "b" });
    expect(await store.findAllowance("run-1", "npm", "a")).toEqual({ auditedVia: null });
  });

  it("audit: an entry no project declares and no audited package reaches is unknown", async () => {
    const stray = lockfileOf(
      { a: "^1" },
      { "node_modules/a": locked("a", "1.0.0"), "node_modules/c": locked("c", "1.0.0") },
    );
    const { plan, store } = setup(registry, { packageAudit: "audit" });
    expect((await plan(stray)).json).toEqual({ approved: 2, refused: [], audited: 1 });
    expect(approvalOf(store, "c")?.audit).toEqual({ relation: "unknown" });
  });

  it("never approves malware, in audit or full mode", async () => {
    for (const packageAudit of ["audit", "full"] as const) {
      const { plan, store } = setup(registry, {
        packageAudit,
        advisories: { "b@1.0.0": [{ id: "GHSA-mal", malware: true, aliases: ["MAL-2026-1"] }] },
      });
      const { json } = await plan(lock);
      expect(refusedOf(json)["b@1.0.0"]).toBe("wardby_version_filtered");
      expect(approvalOf(store, "b")).toBeUndefined();
    }
  });

  it("refuses a version newer than the release age in every mode", async () => {
    const fresh: FakeRegistry = { ...registry, b: { "1.0.0": { deps: { c: "^1" }, published: NEW } } };
    for (const packageAudit of [null, "audit", "full"] as const) {
      const { plan, store } = setup(fresh, { packageAudit });
      const { json } = await plan(lock);
      // Off, the allowlist never reaches b at all.
      expect(refusedOf(json)["b@1.0.0"]).toBe(packageAudit ? "wardby_version_filtered" : "wardby_package_not_allowed");
      expect(approvalOf(store, "b")).toBeUndefined();
    }
  });

  it("audit refuses a HIGH advisory; full approves it and records the advisory, even on the allowlist", async () => {
    const withheld = setup(registry, { packageAudit: "audit", advisories: { "a@1.0.0": [high] } });
    expect(refusedOf((await withheld.plan(lock)).json)["a@1.0.0"]).toBe("wardby_version_filtered");

    const full = setup(registry, { packageAudit: "full", advisories: { "a@1.0.0": [high], "b@1.0.0": [high] } });
    const { json } = await full.plan(lock);
    expect(json).toEqual({ approved: 3, refused: [], audited: 3 });
    expect(approvalOf(full.store, "a")?.audit).toEqual({
      relation: "allowed",
      advisories: [{ id: "GHSA-high", severity: "HIGH", summary: "bad" }],
    });
    expect(approvalOf(full.store, "b")?.audit).toEqual({
      relation: "top-level",
      advisories: [{ id: "GHSA-high", severity: "HIGH", summary: "bad" }],
    });
  });

  it("never approves an allowlisted name outside its entry's range, in any mode", async () => {
    const pinned = lockfileOf({ a: "^2" }, { "node_modules/a": locked("a", "2.0.0") });
    for (const packageAudit of [null, "audit", "full"] as const) {
      const { plan, store } = setup(registry, { packageAudit, allowlist: ["a@^1"] });
      const { json } = await plan(pinned);
      expect(Object.keys(refusedOf(json))).toEqual(["a@2.0.0"]);
      expect(approvalOf(store, "a")).toBeUndefined();
    }
  });

  it("never audits in an allowlisted name outside its range, even as an audited package's dependency", async () => {
    const nested: FakeRegistry = { ...registry, b: { "1.0.0": { deps: { a: "^2" } } } };
    const viaB = lockfileOf(
      { a: "^1", b: "^1" },
      {
        "node_modules/a": locked("a", "1.0.0"),
        "node_modules/b": locked("b", "1.0.0", { dependencies: { a: "^2" } }),
        "node_modules/b/node_modules/a": locked("a", "2.0.0"),
      },
    );
    const { plan, store } = setup(nested, { packageAudit: "audit", allowlist: ["a@^1"] });
    const { json } = await plan(viaB);
    expect(refusedOf(json)).toEqual({ "a@2.0.0": "wardby_package_not_allowed" });
    expect(approvedOf(store)).toEqual(["a@1.0.0", "b@1.0.0"]);
  });

  it("records no dependency-cache lock hash for a plan that audited anything, and its downloads record the verdict", async () => {
    const { plan, service, store } = setup(registry, { packageAudit: "audit", dependencyCache: true });
    expect((await plan(lock)).json.audited).toBe(2);
    expect(store.cacheSessions.get("run-1")?.lockHashes ?? []).toEqual([]);
    const response = await service.handle(download("c", "1.0.0"));
    expect([response.status, await drain(response)]).toEqual([200, "tarball c@1.0.0"]);
    expect(store.audits).toMatchObject([
      { ecosystem: "npm", name: "c", version: "1.0.0", relation: "transitive", via: "b" },
    ]);
  });

  it("records the lock hash for an audit-mode plan that audited nothing", async () => {
    const allowed = lockfileOf({ a: "^1" }, { "node_modules/a": locked("a", "1.0.0") });
    const { plan, store } = setup(registry, { packageAudit: "audit", dependencyCache: true });
    expect((await plan(allowed)).json).toEqual({ approved: 1, refused: [], audited: 0 });
    expect(store.cacheSessions.get("run-1")?.lockHashes).toHaveLength(1);
  });
});

describe("lockfile plans: npm security placeholders, and why a version was refused", () => {
  const NPM = "https://registry.npmjs.org";
  const placeholderRegistry: FakeRegistry = {
    a: { "1.0.0": { deps: { fs: "0.0.1-security" } } },
    fs: { "0.0.1-security": {} },
  };
  const placeholderLock = lockfileOf(
    { a: "^1.0.0" },
    {
      "node_modules/a": locked("a", "1.0.0", { dependencies: { fs: "0.0.1-security" } }),
      "node_modules/fs": locked("fs", "0.0.1-security"),
    },
  );
  // npm's real holding package fields (fs@0.0.1-security), added to the fake packument.
  const holderFields = {
    repository: { type: "git", url: "git+https://github.com/npm/security-holder.git" },
    _npmUser: { name: "npm-staff", email: "staff@npmjs.com" },
  };
  const withHolderFields = (fields: Record<string, unknown>): UpstreamFetch => {
    const base = fakeNpm(placeholderRegistry).upstream;
    return async (url, init) => {
      const response = await base(url, init);
      if (url !== `${NPM}/fs` || !response.ok) return response;
      const doc = (await response.json()) as { versions: Record<string, Record<string, unknown>> };
      Object.assign(doc.versions["0.0.1-security"], fields);
      return Response.json(doc);
    };
  };
  const malware = { "fs@0.0.1-security": [{ id: "MAL-2025-21003", malware: true, aliases: [] }] };
  const download = (name: string, version: string) => ({
    method: "GET",
    ecosystem: "npm",
    subpath: `${name}/-/${name}-${version}.tgz`,
    token: "rrg_token",
    signal: new AbortController().signal,
  });

  it("approves npm's placeholder past an accepted MAL- id, and serves it", async () => {
    const { plan, service, store } = setup(placeholderRegistry, {
      upstream: withHolderFields(holderFields),
      advisories: malware,
      policy: { acceptedAdvisories: ["MAL-2025-21003"] },
    });
    const { json } = await plan(placeholderLock);
    expect(json).toEqual({ approved: 2, refused: [] });
    expect([...store.approvals.values()].find((approval) => approval.name === "fs")).toMatchObject({
      acceptedAdvisories: ["MAL-2025-21003"],
    });
    const response = await service.handle(download("fs", "0.0.1-security"));
    expect([response.status, await drain(response)]).toEqual([200, "tarball fs@0.0.1-security"]);
  });

  it("still refuses it without the accepted id, and refuses a non-placeholder even with it", async () => {
    const unaccepted = await setup(placeholderRegistry, {
      upstream: withHolderFields(holderFields),
      advisories: malware,
    }).plan(placeholderLock);
    expect(refusedOf(unaccepted.json)).toEqual({ "fs@0.0.1-security": "wardby_version_filtered" });

    const impostor = await setup(placeholderRegistry, {
      upstream: withHolderFields({ ...holderFields, _npmUser: { name: "x", email: "x@example.com" } }),
      advisories: malware,
      policy: { acceptedAdvisories: ["MAL-2025-21003"] },
    }).plan(placeholderLock);
    expect(refusedOf(impostor.json)).toEqual({ "fs@0.0.1-security": "wardby_version_filtered" });
  });

  it("names the refused parent of an entry unreachable only through it", async () => {
    const registry: FakeRegistry = {
      a: { "1.0.0": { deps: { b: "^1", d: "^1" } } },
      b: { "1.0.0": { deps: { onlyb: "^1" } } },
      d: { "1.0.0": {} },
      onlyb: { "1.0.0": { deps: { deep: "^1" } } },
      deep: { "1.0.0": {} },
      stray: { "1.0.0": {} },
    };
    const names = ["a", "b", "d", "onlyb", "deep", "stray"];
    const lock = lockfileOf(
      { a: "^1" },
      Object.fromEntries(names.map((name) => [`node_modules/${name}`, locked(name, "1.0.0")])),
    );
    const { json } = await setup(registry, { withheld: { "b@1.0.0": ["GHSA-high"] } }).plan(lock);
    const reasonOf = (name: string) =>
      (json.refused as { name: string; reason: string }[]).find((refusal) => refusal.name === name)?.reason;
    const parent = "unreachable: its parent b@1.0.0 was refused (withheld by advisory GHSA-high";
    expect(reasonOf("onlyb")).toContain(parent);
    // Nearest refused ancestor, at any depth.
    expect(reasonOf("deep")).toContain(parent);
    // Nothing refused pulls it in: the plain reason.
    expect(reasonOf("stray")).toBe(
      "not reachable from this agent's allowlist through dependencies the registry confirms",
    );
  });

  it("lists a refused download with the plan's reason as its hint", async () => {
    const { plan, service } = setup(chain, { withheld: { "b@1.1.0": ["GHSA-high"] } });
    await plan(chainLock);
    for (const [name, version] of [
      ["b", "1.1.0"],
      ["c", "2.0.3"],
    ]) {
      const response = await service.handle(download(name, version));
      await drain(response);
    }
    const listed = JSON.parse(((await service.refusals({ token: "rrg_token" })) as { body: string }).body) as {
      refusals: { name: string; code: string; hint?: string }[];
    };
    const hintOf = (name: string) => listed.refusals.find((refusal) => refusal.name === name)?.hint ?? "";
    expect(hintOf("b")).toMatch(/^Withheld by advisory GHSA-high/);
    expect(hintOf("c")).toMatch(/^Unreachable: its parent b@1\.1\.0 was refused \(withheld by advisory GHSA-high/);
    expect(hintOf("c")).toContain("Allowlisting this package will not help");
    for (const refusal of listed.refusals) expect((refusal.hint ?? "").length).toBeLessThanOrEqual(400);
  });
});
