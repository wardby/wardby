/**
 * Whether runs get the package registry over TLS (docs/coding-proxy-tunnel.md, "The package registry over
 * TLS"), and why not when they don't. The control plane makes the same test of the certificate runs trust
 * that the proxy makes of its intercept CA (tunnel-intercept.ts). It needs no intercept settings of its own:
 * the trust certificate is the public half of the proxy's CA, and the key and rules stay with the proxy.
 */
import { caPermitsHost } from "../coding-proxy/tunnel-ca.js";
import { CODING_PROXY_ALIAS } from "../jobs/docker-isolation.js";

export type RegistryTlsOffReason =
  /** No CODING_TUNNEL_TRUST_CA_CERT (or _FILE), so runs could not trust the proxy's leaf. */
  | "no_trust_ca_cert"
  /** The trust certificate's name constraint leaves out the proxy's worker-facing name. */
  | "trust_ca_omits_proxy";

export type RegistryTlsState = { on: true } | { on: false; reason: RegistryTlsOffReason };

export function registryTlsState(trustCaCert: string | undefined): RegistryTlsState {
  if (trustCaCert === undefined) return { on: false, reason: "no_trust_ca_cert" };
  if (!caPermitsHost(trustCaCert, CODING_PROXY_ALIAS)) return { on: false, reason: "trust_ca_omits_proxy" };
  return { on: true };
}
