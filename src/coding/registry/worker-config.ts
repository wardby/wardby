/**
 * Builds the full worker environment/file setup for every registry adapter
 * at once, from the run's registry-only token -- never the run capability
 * itself. Callers pass the token: deriveRegistryToken(capability) on
 * Docker/Kubernetes, or the token a Substrate worker was handed (its
 * capability is only the gateway's placeholder). The driver calls this once
 * per coding run and applies the result before the agent starts.
 */
import { REGISTRY_ADAPTERS } from "./adapters.js";
import type { EcosystemId, RegistryAdapter } from "./types.js";

/** The URL the worker's package manager is pointed at for one ecosystem. */
export function registryUrlFor(proxyBaseUrl: string, ecosystem: string): string {
  return `${proxyBaseUrl.replace(/\/$/, "")}/registry/${ecosystem}/`;
}

/**
 * The ecosystems whose clients reach the registry over TLS when the proxy serves it (`tlsProxyBaseUrl`):
 * npm's, because pnpm 11.29 and later send the token only over HTTPS or loopback HTTP. The others stay
 * on plain HTTP, where every one of their clients works.
 */
export const TLS_REGISTRY_ECOSYSTEMS: ReadonlySet<EcosystemId> = new Set(["npm"]);

export function registryWorkerSetup(input: {
  proxyBaseUrl: string;
  /** The proxy's worker port over TLS (`https://<proxy host>:<port>`), when it serves TLS; npm uses it. */
  tlsProxyBaseUrl?: string;
  token: string;
  cacheRoot: string;
  /** The run has the tunnel: npm reaches its registry through it, so none of its registry settings are set (npm.ts). */
  tunnel?: boolean;
  /** Default: the public registries' adapters. */
  adapters?: ReadonlyMap<EcosystemId, RegistryAdapter>;
}): {
  env: Record<string, string>;
  files: { path: string; content: string; mode: number }[];
} {
  const token = input.token;
  const env: Record<string, string> = {};
  const files: { path: string; content: string; mode: number }[] = [];
  for (const adapter of (input.adapters ?? REGISTRY_ADAPTERS).values()) {
    const config = adapter.workerConfig({
      registryUrl: registryUrlFor(
        input.tlsProxyBaseUrl && TLS_REGISTRY_ECOSYSTEMS.has(adapter.id) ? input.tlsProxyBaseUrl : input.proxyBaseUrl,
        adapter.id,
      ),
      token,
      cacheDir: `${input.cacheRoot}/${adapter.id}`,
      ...(input.tunnel ? { tunnel: true } : {}),
    });
    Object.assign(env, config.env);
    for (const file of config.files) {
      if (!file.path.startsWith(`${input.cacheRoot}/`)) throw new Error("registry_worker_file_outside_cache");
      files.push(file);
    }
  }
  return { env, files };
}
