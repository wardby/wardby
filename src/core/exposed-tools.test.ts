import { describe, expect, it } from "vitest";
import {
  acquireExposedCallSlot,
  consentedExposureGrants,
  effectiveExposureGrants,
  EXPOSED_TOOL_MAX_CONCURRENT_PER_CALLER,
} from "./exposed-tools.js";

describe("acquireExposedCallSlot", () => {
  it("caps each caller's concurrent calls and frees a slot on release", () => {
    const releases = Array.from({ length: EXPOSED_TOOL_MAX_CONCURRENT_PER_CALLER }, () =>
      acquireExposedCallSlot("caller-a"),
    );
    expect(releases.every((r) => r !== null)).toBe(true);
    expect(acquireExposedCallSlot("caller-a")).toBeNull();
    // Another caller is not affected.
    const other = acquireExposedCallSlot("caller-b");
    expect(other).not.toBeNull();
    other!();
    releases[0]!();
    releases[0]!(); // a second release gives back nothing more
    const again = acquireExposedCallSlot("caller-a");
    expect(again).not.toBeNull();
    expect(acquireExposedCallSlot("caller-a")).toBeNull();
    again!();
    releases.slice(1).forEach((r) => r!());
  });
});

describe("consentedExposureGrants", () => {
  const exposure = { grantedById: "owner", allowedSecrets: ["A"], allowedHosts: ["h.example.com"] };
  it("honours the grants only while the tool's current owner made them", () => {
    expect(consentedExposureGrants({ ownerId: "owner" }, exposure)).toEqual({
      allowedSecrets: ["A"],
      allowedHosts: ["h.example.com"],
      allowedDatastorePrefixes: [],
      allowedSharedDatastorePrefixes: {},
    });
    expect(consentedExposureGrants({ ownerId: "someone-else" }, exposure).allowedSecrets).toEqual([]);
    expect(consentedExposureGrants({ ownerId: null }, exposure).allowedHosts).toEqual([]);
  });
});

describe("effectiveExposureGrants", () => {
  const base = { grantedById: "owner", allowedSecrets: ["A"], allowedHosts: [] as string[] };
  const accepted = {
    acceptedRequirements: { secrets: ["B"], hosts: ["x.example.com"], datastorePrefixes: [] },
    requirementsAcceptedById: "owner",
  };
  const requires = { secrets: ["B"], hosts: ["x.example.com"], datastorePrefixes: ["kb/"] };

  it("adds what the current owner accepted and the tool still declares, never datastore prefixes", () => {
    expect(effectiveExposureGrants({ ownerId: "owner", requires }, { ...base, ...accepted })).toEqual({
      allowedSecrets: ["A", "B"],
      allowedHosts: ["x.example.com"],
      allowedDatastorePrefixes: [],
      allowedSharedDatastorePrefixes: {},
    });
  });
  it("ignores an acceptance by someone other than the current owner, or of what is no longer declared", () => {
    expect(
      effectiveExposureGrants({ ownerId: "new-owner", requires }, { ...base, ...accepted }).allowedSecrets,
    ).toEqual([]);
    expect(
      effectiveExposureGrants({ ownerId: "owner", requires: { secrets: [] } }, { ...base, ...accepted }).allowedSecrets,
    ).toEqual(["A"]);
  });
});
