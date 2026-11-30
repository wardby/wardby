import { describe, expect, it } from "vitest";
import { generateInterceptCa } from "../coding-proxy/tunnel-ca.js";
import { registryTlsState } from "./registry-tls.js";

describe("registryTlsState", () => {
  it("is on when the trust certificate permits the proxy's name, and says why not otherwise", async () => {
    const naming = (await generateInterceptCa({ hosts: ["registry.example.com", "wardby-proxy"] })).certificatePem;
    const omitting = (await generateInterceptCa({ hosts: ["registry.example.com"] })).certificatePem;
    const open = (await generateInterceptCa({ hosts: [], unconstrained: true })).certificatePem;

    expect(registryTlsState(naming)).toEqual({ on: true });
    expect(registryTlsState(open)).toEqual({ on: true });
    expect(registryTlsState(omitting)).toEqual({ on: false, reason: "trust_ca_omits_proxy" });
    expect(registryTlsState(undefined)).toEqual({ on: false, reason: "no_trust_ca_cert" });
  });
});
