/** A Dependabot alert as GitHub sends it (webhook `alert`, or one item of the alerts list). Placeholder values. */

export function dependabotAlert(
  o: {
    number?: number;
    ghsa?: string;
    cve?: string;
    severity?: string;
    packageName?: string;
    range?: string;
    patched?: string;
    state?: string;
    fixedAt?: string;
  } = {},
): Record<string, unknown> {
  return {
    number: o.number ?? 3,
    state: o.state ?? "open",
    dependency: { package: { ecosystem: "npm", name: o.packageName ?? "lodash" }, manifest_path: "package-lock.json" },
    security_advisory: {
      ghsa_id: o.ghsa ?? "GHSA-jf85-cpcp-j695",
      cve_id: o.cve ?? "CVE-2019-10744",
      summary: "SUMMARY-TEXT",
      description: "DESCRIPTION-TEXT",
      severity: o.severity ?? "critical",
    },
    security_vulnerability: {
      package: { ecosystem: "npm", name: o.packageName ?? "lodash" },
      severity: o.severity ?? "critical",
      vulnerable_version_range: o.range ?? "< 4.17.12",
      first_patched_version: { identifier: o.patched ?? "4.17.12" },
    },
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-05T00:00:00Z",
    fixed_at: o.fixedAt ?? null,
    dismissed_at: null,
  };
}
