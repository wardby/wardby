---
type: overview
title: Viewer, observability and knowledge tooling
description: Read projections, metrics and cited knowledge expose runtime state and architecture without owning execution.
tags: [viewer, observability, knowledge, tooling]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-07T06:06:21.334Z }
sources:
  - id: viewer
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/viewer/http.ts#L82-L125
  - id: events
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/listen-bus.ts#L90-L148
  - id: metrics
    url: https://github.com/wardby/wardby/blob/f4ac917fb05fd1118053462c98379c51289fed46/src/observability/metrics-server.ts#L21-L43
  - id: knowledge
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/knowledge/check.ts#L69-L86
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
      lines: [82, 125]
      symbol: createViewerApi.handle
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:5314aa9536e2ac2bd99b64eb32703b2b545d2d96f94a9e2753152ee4bd52203c
    - id: events
      repo: github:wardby/wardby
      path: src/core/listen-bus.ts
      lines: [90, 148]
      symbol: createListenBus
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:59f106f55fdd4f620aedd5dfb143944c5614d61f01993a2a98ddb45973e585a4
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
      lines: [69, 86]
      symbol: checkBundle
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:914311f2c6df3e58f399a2d27468b5714f937982d27ccda1d788c1b61efe802c
    - id: fixtures
      repo: github:wardby/wardby
      path: src/tools/codex-request-shape.ts
      lines: [48, 76]
      symbol: requestShape
      sha: f4ac917fb05fd1118053462c98379c51289fed46
      spanHash: sha256:e0dfb71fb14012af5b9a41cc893fda12418fd55e11a83ec1ca813c476a07cd79
  confidence: high
---

These supporting surfaces turn authoritative state into operator views and engineering evidence. Viewer serves authenticated graph, run-detail and document projections plus live events; observability exposes Prometheus data; knowledge tooling parses, checks and selects cited concepts; developer tools record and compare provider request fixtures.[^viewer][^metrics][^knowledge][^fixtures]

The main flows are:

1. Viewer authenticates a request and requires admin:view before serving graph, run, document, infrastructure or event routes.
2. The viewer event bus uses the shared core LISTEN bus to validate Postgres notifications and fan them out to subscribers. The SSE layer signals reconnection gaps so clients can refetch authoritative projections.
3. The metrics listener exposes its supplied registry at a separate endpoint; the coding proxy supplies request observations.
4. Knowledge checks parse each concept and compare citation hashes against repository content. Fixture-shape tooling summarizes request keys and types so SDK changes can be reviewed against proxy validation.[^viewer][^events][^metrics][^knowledge][^fixtures]

The area owns API schemas, projections, stream subscriptions, metric registries and knowledge validation results. [Prisma](overview-prisma.md) owns durable run state and notification triggers. [Core](overview-core.md) supplies the shared LISTEN connection machinery, [MCP](overview-mcp.md) composes viewer authentication, the [proxy](overview-coding-proxy.md) supplies metering events, and [coding dispatch](overview-core.md) incorporates repository knowledge.

**What to do:** preserve [viewer write isolation](viewer-notify-write-isolation.md); observation must not become a dependency of authoritative state changes. See [viewer API](../viewer-api.md), [observability](../observability.md), [architecture knowledge](../knowledge.md) and [Codex request compatibility](../coding-worker-isolation.md) for the owning guides.

[^viewer]: src/viewer/http.ts, lines 82-125.

[^events]: src/core/listen-bus.ts, lines 90-148.

[^metrics]: src/observability/metrics-server.ts, lines 21-43.

[^knowledge]: src/knowledge/check.ts, lines 69-86.

[^fixtures]: src/tools/codex-request-shape.ts, lines 48-76.
