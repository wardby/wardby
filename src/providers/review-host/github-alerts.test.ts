import { describe, expect, it } from "vitest";
import { dependabotAlertChange, normalizeDependabotAlert } from "./github-alerts.js";
import { dependabotAlert } from "./github-alerts.test-support.js";

describe("normalizeDependabotAlert", () => {
  it("keeps ids, names, versions and times, never the advisory's text", () => {
    const alert = normalizeDependabotAlert(dependabotAlert());
    expect(alert).toEqual({
      number: 3,
      advisoryId: "GHSA-jf85-cpcp-j695",
      cveId: "CVE-2019-10744",
      severity: "critical",
      ecosystem: "npm",
      packageName: "lodash",
      vulnerableVersions: "< 4.17.12",
      patchedVersion: "4.17.12",
      state: "open",
      openedAt: "2026-12-01T10:00:00.000Z",
      fixedAt: null,
    });
    expect(JSON.stringify(alert)).not.toContain("SUMMARY-TEXT");
    expect(JSON.stringify(alert)).not.toContain("DESCRIPTION-TEXT");
  });

  it("refuses an alert without a valid advisory id, severity or package", () => {
    expect(normalizeDependabotAlert(dependabotAlert({ ghsa: "GHSA-<script>" }))).toBeNull();
    expect(normalizeDependabotAlert(dependabotAlert({ severity: "urgent" }))).toBeNull();
    expect(normalizeDependabotAlert(dependabotAlert({ packageName: "a b" }))).toBeNull();
    expect(normalizeDependabotAlert(dependabotAlert({ number: 0 }))).toBeNull();
    expect(normalizeDependabotAlert(null)).toBeNull();
  });

  it("drops a CVE id, range or version that does not fit its shape", () => {
    const alert = normalizeDependabotAlert(
      dependabotAlert({ cve: "CVE-<b>", range: "<script>alert(1)</script>", patched: "1.0 | x" }),
    );
    expect(alert).toMatchObject({ cveId: null, vulnerableVersions: null, patchedVersion: null });
  });

  it("dates a once-closed open alert from its last update", () => {
    const alert = normalizeDependabotAlert(dependabotAlert({ fixedAt: "2026-12-02T00:00:00Z" }));
    expect(alert?.openedAt).toBe("2026-12-05T00:00:00.000Z");
  });
});

describe("dependabotAlertChange", () => {
  it("reads created, reopened and reintroduced as found, fixed as fixed", () => {
    expect(dependabotAlertChange("created", dependabotAlert())).toMatchObject({
      change: "found",
      alert: { openedAt: "2026-12-01T10:00:00.000Z" },
    });
    for (const action of ["reopened", "auto_reopened", "reintroduced"]) {
      expect(dependabotAlertChange(action, dependabotAlert())).toMatchObject({
        change: "found",
        alert: { openedAt: "2026-12-05T00:00:00.000Z" },
      });
    }
    expect(
      dependabotAlertChange("fixed", dependabotAlert({ state: "fixed", fixedAt: "2026-12-06T00:00:00Z" })),
    ).toMatchObject({ change: "fixed", alert: { fixedAt: "2026-12-06T00:00:00.000Z" } });
  });

  it("ignores dismissals and a fix without its time", () => {
    expect(dependabotAlertChange("dismissed", dependabotAlert({ state: "dismissed" }))).toBeNull();
    expect(dependabotAlertChange("auto_dismissed", dependabotAlert({ state: "auto_dismissed" }))).toBeNull();
    expect(dependabotAlertChange("fixed", dependabotAlert({ state: "fixed" }))).toBeNull();
  });
});
