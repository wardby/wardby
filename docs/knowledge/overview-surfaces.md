---
type: overview
title: Viewer, observability and knowledge tooling
description: Read projections, metrics and cited knowledge expose runtime state and architecture without owning execution.
tags: [viewer, observability, knowledge, tooling]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-11-30T06:05:52.673Z }
sources:
  - id: viewer
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/viewer/http.ts#L82-L102
  - id: events
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/viewer/event-bus.ts#L1-L27
  - id: metrics
    url: https://github.com/wardby/wardby/blob/f4ac917fb05fd1118053462c98379c51289fed46/src/observability/metrics-server.ts#L21-L43
  - id: knowledge
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/knowledge/check.ts#L69-L87
  - id: fixtures
    url: https://github.com/wardby/wardby/blob/f4ac917fb05fd1118053462c98379c51289fed46/src/tools/codex-request-shape.ts#L48-L76
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/viewer/**", "src/observability/**", "src/knowledge/**", "src/tools/**"]
  citations:
    - id: viewer
      repo: github:wardby/wardby
      path: src/viewer/http.ts
      lines: [82, 102]
      symbol: createViewerApi.handle
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:9de047b8bd32a17dacbd138c410db796059c0fa01fed422704b43edff99d7ca6
    - id: events
      repo: github:wardby/wardby
      path: src/viewer/event-bus.ts
      lines: [1, 27]
      symbol: createViewerEventBus
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:71caff586673e9731769a82a712aca56f4c6150f9df03c2d47896828cc93d87d
    - id: metrics
      repo: github:wardby/wardby
      path: src/observability/metrics-server.ts
      lines: [21, 43]
      symbol: startMetricsServer
      sha: f4ac917fb05fd1118053462c98379c51289fed46
      spanHash: sha256:19b994cd518149718981334eefc2beca5508501f131b2fab8b1f046764920700
    - id: knowledge
      repo: github:wardby/wardby
      path: src/knowledge/check.ts
      lines: [69, 87]
      symbol: checkBundle
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:819ec7779ed8ce9529dfe3364d02936c31f88d98125ad3429094729510151bf1
    - id: fixtures
      repo: github:wardby/wardby
      path: src/tools/codex-request-shape.ts
      lines: [48, 76]
      symbol: requestShape
      sha: f4ac917fb05fd1118053462c98379c51289fed46
      spanHash: sha256:e0dfb71fb14012af5b9a41cc893fda12418fd55e11a83ec1ca813c476a07cd79
  confidence: high
---

These supporting surfaces turn authoritative state into operator views and engineering evidence. Viewer serves authenticated graph and run-detail projections plus live events; observability exposes Prometheus data; knowledge tooling parses, checks and selects cited concepts; developer tools record and compare provider request fixtures.[^viewer][^metrics][^knowledge][^fixtures]

The main flows are:

1. Viewer authenticates a request and requires admin:view before serving graph, run, infrastructure, document or event routes.
2. The viewer event bus delegates connection, reconnect and health checks to the shared core LISTEN bus, which validates notifications against the viewer schema and fans them out to subscribers. The SSE layer signals reconnection gaps so clients can refetch authoritative projections.
3. The metrics listener exposes its supplied registry at a separate endpoint; the coding proxy supplies request observations.
4. Knowledge checks parse each concept and compare citation hashes against repository content. Fixture-shape tooling summarizes request keys and types so SDK changes can be reviewed against proxy validation.[^viewer][^events][^metrics][^knowledge][^fixtures]

The area owns API schemas, projections, stream subscriptions, metric registries and knowledge validation results. [Prisma](overview-prisma.md) owns durable run state and notification triggers. [MCP](overview-mcp.md) composes viewer authentication, the [proxy](overview-coding-proxy.md) supplies metering events, and [coding dispatch](overview-core.md) incorporates repository knowledge.

**What to do:** preserve [viewer write isolation](viewer-notify-write-isolation.md); observation must not become a dependency of authoritative state changes. See [viewer API](../viewer-api.md), [observability](../observability.md), [architecture knowledge](../knowledge.md) and [Codex request compatibility](../coding-worker-isolation.md) for the owning guides.

[^viewer]: src/viewer/http.ts, lines 82-102.

[^events]: src/viewer/event-bus.ts, lines 1-27.

[^metrics]: src/observability/metrics-server.ts, lines 21-43.

[^knowledge]: src/knowledge/check.ts, lines 69-87.

[^fixtures]: src/tools/codex-request-shape.ts, lines 48-76.
