---
type: overview
title: Coding inputs and isolated workers
description: Shared protocols connect trusted run preparation to Codex or Claude Code workers and host finalization.
tags: [coding, workers, protocol]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-14T06:04:32.000Z }
sources:
  - id: protocol
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/coding/protocol.ts#L731-L770
  - id: codex
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/coding-worker/driver.ts#L412-L477
  - id: claude
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/claude-coding-worker/driver.ts#L691-L746
  - id: finalize
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/providers/executor/container.ts#L3713-L3738
  - id: repositories
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/providers/executor/container.ts#L4050-L4093
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/coding/**", "src/coding-worker/**", "src/claude-*/**"]
  citations:
    - id: protocol
      repo: github:wardby/wardby
      path: src/coding/protocol.ts
      lines: [731, 770]
      symbol: CodingTaskInputSchema
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:90367000478914ed999b3a7a051390540c70d48ce035b43d3df1727033378e81
    - id: codex
      repo: github:wardby/wardby
      path: src/coding-worker/driver.ts
      lines: [412, 477]
      symbol: runCodingWorker
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:67b68d0560300a4a244f02d5df75c74c89930d90c9fb75c52036fa43c4dfa663
    - id: claude
      repo: github:wardby/wardby
      path: src/claude-coding-worker/driver.ts
      lines: [691, 746]
      symbol: runClaudeCodingWorker
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:23b377099db416c70a2a499e856f7bdccbe6d94d2046fb800b13da9548ce7094
    - id: finalize
      repo: github:wardby/wardby
      path: src/providers/executor/container.ts
      lines: [3713, 3738]
      symbol: ContainerExecutor.finalizeCollected
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:c3573193db1abb3d08461e2b93b054486e03967b078c8e820a51add96baf6517
    - id: repositories
      repo: github:wardby/wardby
      path: src/providers/executor/container.ts
      lines: [4050, 4093]
      symbol: ContainerExecutor.collectWritable / publishRepository
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:2f32d22b6d3adc3cc0826c28fd49e6fe0ab43cde436650eb545e64f230cfb704
  confidence: high
---

This area defines bounded coding inputs and outputs, repository profiles and policies, and isolated execution programs. A shared protocol carries the task, model, deadline, budget and permitted run environment; both worker families return structured results for the trusted host to interpret.[^protocol]

A coding run proceeds through these steps:

1. [Core dispatch](overview-core.md) snapshots the coding profile; the [executor provider](overview-providers.md) prepares a workspace and launches the selected worker.
2. The Codex driver prepares package configuration and optional dependencies before starting its agent. Claude Code prepares dependencies and repository context before constructing its query; command execution is relayed to the separate tool runner.
3. Model traffic passes through the [coding proxy](overview-coding-proxy.md). Workers produce bounded structured output and workspace changes.
4. The host materializes the result, normalizes lockfiles, checks repository access again, verifies the run remains active, then asks VCS finalization to publish the permitted outcome. Runs with multiple writable repositories collect their folders before publishing each repository with its own access and active-run checks.[^repositories][^codex][^claude][^finalize]

The area owns wire schemas, worker preparation and output artifacts. Durable CodingRun state belongs to [Prisma](overview-prisma.md); job isolation and VCS authority belong to providers, with images and network policy supplied by [deployment modules](overview-deploy.md).

**What to do:** read [descriptor-bound artifact reads](bounded-file-descriptor.md) and [staged workspace replacement](workspace-staging-failure.md) when changing collection. Keep operator details in [coding-agent setup](../coding-agent-setup.md) and [worker isolation](../coding-worker-isolation.md).

[^protocol]: src/coding/protocol.ts, lines 731-770.

[^codex]: src/coding-worker/driver.ts, lines 412-477.

[^claude]: src/claude-coding-worker/driver.ts, lines 691-746.

[^finalize]: src/providers/executor/container.ts, lines 3713-3738.

[^repositories]: src/providers/executor/container.ts, lines 4050-4093.
