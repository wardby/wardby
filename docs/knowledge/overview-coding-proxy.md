---
type: overview
title: Coding proxy and package mediation
description: Run capabilities gate model reservations, package policy and optional dependency snapshots.
tags: [proxy, packages, budgets]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-07T06:07:16.578Z }
sources:
  - id: runtime
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/coding-proxy/runtime.ts#L324-L395
  - id: session
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/coding-proxy/proxy.ts#L1342-L1401
  - id: model
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/coding-proxy/proxy.ts#L1440-L1540
  - id: plan
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/coding-proxy/registry/service.ts#L886-L950
  - id: cache
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/coding-proxy/runtime.ts#L400-L425
  - id: routes
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/coding-proxy/runtime.ts#L490-L506
  - id: tunnel
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/coding-proxy/runtime.ts#L527-L536
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/providers/coding-proxy/**"]
  citations:
    - id: runtime
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/runtime.ts
      lines: [324, 395]
      symbol: startConfiguredCodingProxy
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:5e0f5386f157934b3bf8e1a9c3ae1a01a9597f6833ef575f78ccb05e870cc4a0
    - id: session
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/proxy.ts
      lines: [1342, 1401]
      symbol: CodingProxy.createSession
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:58d670f31f15c6986cefb9037fef8639a7ebe50c43d2dbf299a9089429d80f30
    - id: model
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/proxy.ts
      lines: [1440, 1540]
      symbol: CodingProxy.execute
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:d6284ed68c450bc9f76666eaeaa6515a200f97904aa167f598af89f63ab31775
    - id: plan
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/registry/service.ts
      lines: [886, 950]
      symbol: RegistryService.planLockfile / runPlan
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:f78944feaacca43ce4e6d72e79bc94ba742f3426948670fb4c00aac6c95423cf
    - id: cache
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/runtime.ts
      lines: [400, 425]
      symbol: startConfiguredCodingProxy
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:a6d3e5b1a6c684fcd225ac9aa1abb259d6744cbecacb5bea0f4f969bb4f850e7
    - id: routes
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/runtime.ts
      lines: [490, 506]
      symbol: startConfiguredCodingProxy
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:3f5806b6fe3882fbb0c5ca01c27f77a79c97ca79c7110048252851381325e81a
    - id: tunnel
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/runtime.ts
      lines: [527, 536]
      symbol: startConfiguredCodingProxy
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:ed7f3ba085e0bd29e280aab00a5175e3241541fec5e5698c3276abe3721f1850
  confidence: high
---

The coding proxy is the trusted egress and metering boundary for coding workers. Its runtime composes the persistent model ledger, registry service, vulnerability auditing and optional blob-backed dependency cache. Model, registry and optional CONNECT tunnel access use distinct run credentials; pinned remote MCP calls are forwarded to the native gateway.[^runtime][^session][^cache][^routes][^tunnel]

Requests proceed through these steps:

1. The executor creates a session with a model allowlist, deadline, budget and optional pinned catalog terms. Only hashes of run capabilities are persisted.
2. A model request authenticates the capability, checks protocol and body shape, verifies the model and reserves an estimated maximum cost before forwarding.
3. Authoritative provider usage settles the request and rebuilds run totals; uncertain requests retain accounting protection.
4. Package requests use the registry-only token. Lockfile planning authenticates the live run and holds a bounded plan slot before reading the body; policy and auditing determine which package bytes can be served. Optional dependency snapshots belong to the preparation phase.
5. Optional MCP and tunnel routes mediate additional worker effects; the native gateway serves pinned MCP tools, while the tunnel listener authenticates against its own session token hash.[^session][^model][^plan][^routes][^tunnel]

The area owns model-session and request accounting, registry facts and approvals, fetch records and snapshot metadata in [Prisma](overview-prisma.md). [Coding workers](overview-coding.md) consume its routes; [storage providers](overview-providers.md) hold cache blobs; [deployment](overview-deploy.md) enforces the worker-to-proxy network boundary.

**What to do:** preserve [settlement versus reporting isolation](proxy-settlement-projections.md) and [blob absence semantics](blob-not-found-semantics.md). See [package policy](../coding-packages.md) and [worker isolation](../coding-worker-isolation.md) for operator guidance.

[^runtime]: src/providers/coding-proxy/runtime.ts, lines 324-395.

[^session]: src/providers/coding-proxy/proxy.ts, lines 1342-1401.

[^model]: src/providers/coding-proxy/proxy.ts, lines 1440-1540.

[^plan]: src/providers/coding-proxy/registry/service.ts, lines 886-950.

[^cache]: src/providers/coding-proxy/runtime.ts, lines 400-425.

[^routes]: src/providers/coding-proxy/runtime.ts, lines 490-506.

[^tunnel]: src/providers/coding-proxy/runtime.ts, lines 527-536.
