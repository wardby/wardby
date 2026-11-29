import { describe, expect, it } from "vitest";
import { REDACTED, redactSecrets } from "./redact.js";
import { deriveTunnelToken } from "./tunnel-token.js";

describe("redactSecrets", () => {
  it("redacts exact values and token-shaped values", () => {
    const out = redactSecrets("key=fake-value-1234567890 Bearer abc.def rrp_abcdefghij", ["fake-value-1234567890"]);
    expect(out).not.toContain("fake-value-1234567890");
    expect(out).not.toContain("abc.def");
    expect(out).not.toContain("rrp_abcdefghij");
    expect(out).toContain(REDACTED);
  });

  it("redacts a coding run's MCP token", () => {
    const token = `rmt_${"Q".repeat(43)}`;
    const out = redactSecrets(`token ${token} and rmt_${"z".repeat(20)}`);
    expect(out).toBe(`token ${REDACTED} and ${REDACTED}`);
  });
});

describe("redactSecrets token shapes", () => {
  it("removes the run's tunnel token, bare or in a proxy URL", () => {
    const token = deriveTunnelToken("rrp_FAKEcapabilityFAKEcapability01");
    expect(redactSecrets(`HTTPS_PROXY=http://run:${token}@wardby-proxy:8443`)).not.toContain(token);
    expect(redactSecrets(`token is ${token} here`)).toBe(`token is ${REDACTED} here`);
  });
});
