import { describe, expect, it } from "vitest";
import {
  ToolProbeSchema,
  ToolRequirementsSchema,
  normalizeRequirements,
  readRequirements,
  requirementsWithin,
  validateProbeArgs,
} from "./tool-requirements.js";

const sourcebot = {
  secrets: ["SOURCEBOT_API_KEY"],
  hosts: ["sourcebot.staging.dxp.gcp.fbks.in"],
  datastorePrefixes: [],
};

describe("ToolRequirementsSchema", () => {
  it("accepts the sourcebot example and defaults omitted arrays", () => {
    expect(ToolRequirementsSchema.parse(sourcebot)).toEqual(sourcebot);
    expect(ToolRequirementsSchema.parse({})).toEqual({ secrets: [], hosts: [], datastorePrefixes: [] });
  });

  it.each(["*", "*.example.com", "https://a.example.com", "a.example.com/x", "a.example.com:443", "a b"])(
    "refuses host %s",
    (hostValue) => {
      expect(ToolRequirementsSchema.safeParse({ hosts: [hostValue] }).success).toBe(false);
    },
  );

  it("refuses 21 secrets, an empty or long name, and unknown keys", () => {
    const names = Array.from({ length: 21 }, (_, i) => `S${i}`);
    expect(ToolRequirementsSchema.safeParse({ secrets: names }).success).toBe(false);
    expect(ToolRequirementsSchema.safeParse({ secrets: [""] }).success).toBe(false);
    expect(ToolRequirementsSchema.safeParse({ secrets: ["x".repeat(129)] }).success).toBe(false);
    expect(ToolRequirementsSchema.safeParse({ extra: [] }).success).toBe(false);
  });
});

describe("normalise and intersect", () => {
  it("sorts and dedupes", () => {
    expect(normalizeRequirements({ secrets: ["b", "a", "b"], hosts: [], datastorePrefixes: ["z", "y"] })).toEqual({
      secrets: ["a", "b"],
      hosts: [],
      datastorePrefixes: ["y", "z"],
    });
  });

  it("keeps only what both the declaration and the acceptance list", () => {
    const current = { secrets: ["a", "b"], hosts: ["h1.example.com", "h2.example.com"], datastorePrefixes: [] };
    const accepted = { secrets: ["a"], hosts: ["h2.example.com", "gone.example.com"], datastorePrefixes: ["p"] };
    expect(requirementsWithin(current, accepted)).toEqual({
      secrets: ["a"],
      hosts: ["h2.example.com"],
      datastorePrefixes: [],
    });
  });

  it("reads malformed or null stored data as nothing", () => {
    const none = { secrets: [], hosts: [], datastorePrefixes: [] };
    expect(readRequirements(null)).toEqual(none);
    expect(readRequirements({ hosts: ["*"] })).toEqual(none);
  });
});

describe("probe", () => {
  it("needs an args object and nothing else", () => {
    expect(ToolProbeSchema.safeParse({ args: { action: "version" } }).success).toBe(true);
    expect(ToolProbeSchema.safeParse({ args: {}, extra: 1 }).success).toBe(false);
    expect(ToolProbeSchema.safeParse({}).success).toBe(false);
  });

  it("checks the args against paramsZod", async () => {
    const paramsZod = 'z.object({ action: z.enum(["version"]) })';
    expect(await validateProbeArgs(paramsZod, { action: "version" })).toEqual({ ok: true });
    expect((await validateProbeArgs(paramsZod, { action: "nope" })).ok).toBe(false);
  });
});
