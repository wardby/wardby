---
type: overview
title: Coding inputs and isolated workers
description: Shared protocols connect trusted run preparation to Codex or Claude Code workers and host finalization.
tags: [coding, workers, protocol]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-11-30T06:05:52.673Z }
sources:
  - id: protocol
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/coding/protocol.ts#L731-L768
  - id: codex
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/coding-worker/driver.ts#L412-L497
  - id: claude
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/claude-coding-worker/driver.ts#L660-L737
  - id: finalize
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/providers/executor/container.ts#L3675-L3716
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/coding/**", "src/coding-worker/**", "src/claude-*/**"]
  citations:
    - id: protocol
      repo: github:wardby/wardby
      path: src/coding/protocol.ts
      lines: [731, 768]
      symbol: CodingTaskInputSchema
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:272e3f131cf7c0001dab88ebd8e7a8c4b2835fddeab788903a646f14852ab8f0
    - id: codex
      repo: github:wardby/wardby
      path: src/coding-worker/driver.ts
      lines: [412, 497]
      symbol: runCodingWorker
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:f54378802444863e5e3fc3e51a31cec8c78974ed838039726d8a851c3a624de7
    - id: claude
      repo: github:wardby/wardby
      path: src/claude-coding-worker/driver.ts
      lines: [660, 737]
      symbol: runClaudeCodingWorker
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:9ceae0d4163ad5aa0ae157b9f6a85871835967a2ed69c32682e2301ad6596579
    - id: finalize
      repo: github:wardby/wardby
      path: src/providers/executor/container.ts
      lines: [3675, 3716]
      symbol: ContainerExecutor.finishTerminal
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:5e17c5f76cd05db2d9a98e6e1f40659b2a7c24ac1693963c05540b8443de3cc4
  confidence: high
---

This area defines bounded coding inputs and outputs, repository profiles and policies, and isolated execution programs. A shared protocol carries the task, model, deadline, budget and permitted run environment; both worker families return structured results for the trusted host to interpret.[^protocol]

A coding run proceeds through these steps:

1. [Core dispatch](overview-core.md) snapshots the coding profile; the [executor provider](overview-providers.md) prepares a workspace and launches the selected worker.
2. The Codex driver prepares package configuration and optional dependencies before starting its agent. Claude Code prepares dependencies and repository context before constructing its query or workflow; command execution is relayed to the separate tool runner. Optional history runs require worker-side git and return a result bundle for host validation.
3. Model traffic passes through the [coding proxy](overview-coding-proxy.md). Workers produce bounded structured output and workspace changes.
4. The host materializes the result, normalizes lockfiles, checks repository access again, verifies the run remains active, then asks VCS finalization to publish the permitted outcome.[^codex][^claude][^finalize]

The area owns wire schemas, worker preparation and output artifacts. Durable CodingRun state belongs to [Prisma](overview-prisma.md); job isolation and VCS authority belong to providers, with images and network policy supplied by [deployment modules](overview-deploy.md).

**What to do:** read [descriptor-bound artifact reads](bounded-file-descriptor.md) and [staged workspace replacement](workspace-staging-failure.md) when changing collection. Keep operator details in [coding-agent setup](../coding-agent-setup.md) and [worker isolation](../coding-worker-isolation.md).

[^protocol]: src/coding/protocol.ts, lines 731-768.

[^codex]: src/coding-worker/driver.ts, lines 412-497.

[^claude]: src/claude-coding-worker/driver.ts, lines 660-737.

[^finalize]: src/providers/executor/container.ts, lines 3675-3716.
