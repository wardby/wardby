---
type: overview
title: Coding proxy and package mediation
description: Run capabilities gate model reservations, package policy and optional dependency snapshots.
tags: [proxy, packages, budgets]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-17T08:22:32.722Z }
sources:
  - id: runtime
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/providers/coding-proxy/runtime.ts#L369-L414
  - id: session
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/providers/coding-proxy/proxy.ts#L1310-L1379
  - id: model
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/providers/coding-proxy/proxy.ts#L1408-L1490
  - id: plan
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/providers/coding-proxy/registry/service.ts#L886-L950
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/providers/coding-proxy/**"]
  citations:
    - id: runtime
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/runtime.ts
      lines: [369, 414]
      symbol: startConfiguredCodingProxy
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:0d64929793e763e3dde5f0f197c82d3ed80ed3a1ab9789993bf2b251a329f99d
    - id: session
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/proxy.ts
      lines: [1310, 1379]
      symbol: CodingProxy.createSession
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:d93c6966ed33658c7738fa2e14d1c313c798bf0b155837890902d992a037ba62
    - id: model
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/proxy.ts
      lines: [1408, 1490]
      symbol: CodingProxy.execute
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:21d806d5b20879c18731c3bbc1c84b0018cd788aef1170113f8716da935a9d30
    - id: plan
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/registry/service.ts
      lines: [886, 950]
      symbol: RegistryService.planLockfile / runPlan
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:f78944feaacca43ce4e6d72e79bc94ba742f3426948670fb4c00aac6c95423cf
  confidence: high
---

The coding proxy is the trusted egress and metering boundary for coding workers. Its runtime composes the persistent model ledger, registry service, vulnerability auditing and optional blob-backed dependency cache. Model and registry access use distinct credentials derived for the run.[^runtime][^session]

Requests proceed through these steps:

1. The executor creates a session with a model allowlist, deadline, budget and optional pinned catalog terms. Only hashes of run capabilities are persisted.
2. A model request authenticates the capability, checks protocol and body shape, verifies the model and reserves an estimated maximum cost before forwarding.
3. Authoritative provider usage settles the request and rebuilds run totals; uncertain requests retain accounting protection.
4. Package requests use the registry-only token. Lockfile planning authenticates the live run and holds a bounded plan slot before reading the body; policy and auditing determine which package bytes can be served. Optional dependency snapshots belong to the preparation phase.[^session][^model][^plan]

The area owns model-session and request accounting, registry facts and approvals, fetch records and snapshot metadata in [Prisma](overview-prisma.md). [Coding workers](overview-coding.md) consume its routes; [storage providers](overview-providers.md) hold cache blobs; [deployment](overview-deploy.md) enforces the worker-to-proxy network boundary.

**What to do:** preserve [settlement versus reporting isolation](proxy-settlement-projections.md) and [blob absence semantics](blob-not-found-semantics.md). See [package policy](../coding-packages.md) and [worker isolation](../coding-worker-isolation.md) for operator guidance.

[^runtime]: src/providers/coding-proxy/runtime.ts, lines 369-414.

[^session]: src/providers/coding-proxy/proxy.ts, lines 1310-1379.

[^model]: src/providers/coding-proxy/proxy.ts, lines 1408-1490.

[^plan]: src/providers/coding-proxy/registry/service.ts, lines 886-950.
