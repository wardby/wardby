---
type: overview
title: Coding proxy and package mediation
description: Run capabilities gate model reservations, package policy and optional dependency snapshots.
tags: [proxy, packages, budgets]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-17T08:22:32.722Z }
sources:
  - id: runtime
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/providers/coding-proxy/runtime.ts#L324-L408
  - id: session
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/providers/coding-proxy/proxy.ts#L1342-L1401
  - id: model
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/providers/coding-proxy/proxy.ts#L1440-L1538
  - id: plan
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/providers/coding-proxy/registry/service.ts#L886-L945
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/providers/coding-proxy/**"]
  citations:
    - id: runtime
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/runtime.ts
      lines: [324, 408]
      symbol: startConfiguredCodingProxy
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:36f8540d4dfe9c2d663ce7e31e25845fee7a58355a558cf81ca7b29f1b27f6dc
    - id: session
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/proxy.ts
      lines: [1342, 1401]
      symbol: CodingProxy.createSession
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:58d670f31f15c6986cefb9037fef8639a7ebe50c43d2dbf299a9089429d80f30
    - id: model
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/proxy.ts
      lines: [1440, 1538]
      symbol: CodingProxy.execute
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:3f26690da93020bb243218845b96be58dc6b420d9d8d3a21d5db3d25e4f7b2e0
    - id: plan
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/registry/service.ts
      lines: [886, 945]
      symbol: RegistryService.planLockfile / runPlan
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:39ec48434a8421abd4ba34c555e51d2b3dc883ed863e1587e1f51c111dbd0424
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

[^runtime]: src/providers/coding-proxy/runtime.ts, lines 324-408.

[^session]: src/providers/coding-proxy/proxy.ts, lines 1342-1401.

[^model]: src/providers/coding-proxy/proxy.ts, lines 1440-1538.

[^plan]: src/providers/coding-proxy/registry/service.ts, lines 886-945.
