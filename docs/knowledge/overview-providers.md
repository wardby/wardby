---
type: overview
title: Provider composition and routing
description: Interfaces separate orchestration from concrete model, execution, identity, persistence and source-control adapters.
tags: [providers, routing, composition]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-07T06:08:58.929Z }
sources:
  - id: registry
    url: https://github.com/wardby/wardby/blob/f4ac917fb05fd1118053462c98379c51289fed46/src/providers/index.ts#L33-L47
  - id: execution
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/executor/composition.ts#L411-L440
  - id: model
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/llm/routing.ts#L75-L87
  - id: vcs
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/vcs/routing.ts#L46-L65
  - id: remotes
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/vcs/routing.ts#L73-L84
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects:
    [
      "src/providers/index.ts",
      "src/providers/llm/**",
      "src/providers/auth/**",
      "src/providers/storage/**",
      "src/providers/vcs/**",
      "src/providers/executor/**",
      "src/providers/jobs/**",
      "src/providers/datastore/**",
      "src/providers/memory/**",
      "src/providers/engine/**",
      "src/providers/secrets/**",
      "src/providers/email/**",
      "src/providers/review-host/**",
      "src/providers/issue-tracker/**",
      "src/providers/chat/**",
    ]
  citations:
    - id: registry
      repo: github:wardby/wardby
      path: src/providers/index.ts
      lines: [33, 47]
      symbol: ProviderRegistry
      sha: f4ac917fb05fd1118053462c98379c51289fed46
      spanHash: sha256:c78fde4ca7f425d997cece136728d75d49e6c8ada349a77cc4f29c0596e4b9c9
    - id: execution
      repo: github:wardby/wardby
      path: src/providers/executor/composition.ts
      lines: [411, 440]
      symbol: buildConfiguredExecutor
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:2a7c9807a1b026b01963302ab07937f2679cc86e1fa964fd13868a3f40c4862a
    - id: model
      repo: github:wardby/wardby
      path: src/providers/llm/routing.ts
      lines: [75, 87]
      symbol: RoutingLlmProvider.entryFor / forRun
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:4b757bc28723803469e6625fb8ba7f9ca6d48cb496b669193d3fa4fb3023d475
    - id: vcs
      repo: github:wardby/wardby
      path: src/providers/vcs/routing.ts
      lines: [46, 65]
      symbol: RoutingVcsProvider.target
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:856a96b75d5cc457edc0ff0a5cab478ac994b33c340ec4cbb1eb0e1cc764397b
    - id: remotes
      repo: github:wardby/wardby
      path: src/providers/vcs/routing.ts
      lines: [73, 84]
      symbol: RoutingVcsProvider.workspaceTarget
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:4b5f6a0f29fb211c77bdb9e586b3a6d94a7dc389d6014d89939e645e877ddfbb
  confidence: high
---

Provider interfaces are the dependencies passed to [core orchestration](overview-core.md). Adapters implement model access, jobs, execution, identity, secrets, blob storage, datastores, memory, engines and VCS; review-host, issue-tracker and chat registries support external workflows.[^registry]

Composition and execution proceed through these steps:

1. [Configuration](overview-config.md) chooses adapter kinds; composition roots construct implementations and hand them to core.
2. Executor composition routes persisted run kinds between native execution, optional native sandbox execution and container execution. Docker, Kubernetes and Substrate coding launchers require a usable worker-image configuration.
3. Model routing resolves a catalog entry for new work, then can bind an adapter to a run's stored entry. Source-control routing selects local, GitHub or another registered host implementation from repository kind and refuses unconfigured kinds at use time; additional workspace remotes must resolve to the same adapter.[^remotes]
4. Jobs isolate [coding workers](overview-coding.md); model credentials and VCS finalization remain on the trusted side, while the [coding proxy](overview-coding-proxy.md) meters worker model traffic.[^execution][^model][^vcs]

Adapters own external API translation, lifecycle handles and error semantics. [Prisma](overview-prisma.md) holds durable accounting and workflow state, while storage adapters hold blobs. [Deployment modules](overview-deploy.md) supply infrastructure and identities.

**What to do:** review [blob error semantics](blob-not-found-semantics.md), [bounded artifact reads](bounded-file-descriptor.md), [staging failure isolation](workspace-staging-failure.md) and [private/shared datastore scoping](private-datastore-shared-boundary.md) before replacing an adapter. See [runtime architecture](../architecture-runtime.md) for the process model.

[^registry]: src/providers/index.ts, lines 33-47.

[^execution]: src/providers/executor/composition.ts, lines 411-440.

[^model]: src/providers/llm/routing.ts, lines 75-87.

[^vcs]: src/providers/vcs/routing.ts, lines 46-65.

[^remotes]: src/providers/vcs/routing.ts, lines 73-84.
