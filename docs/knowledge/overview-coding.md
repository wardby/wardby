---
type: overview
title: Coding inputs and isolated workers
description: Shared protocols connect trusted preparation to isolated workers and finalization across writable repositories.
tags: [coding, workers, protocol]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-07T06:07:16.578Z }
sources:
  - id: protocol
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/coding/protocol.ts#L731-L764
  - id: codex
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/coding-worker/driver.ts#L412-L475
  - id: claude
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/claude-coding-worker/driver.ts#L691-L746
  - id: finalize
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/executor/container.ts#L3699-L3741
  - id: repositories
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/executor/container.ts#L4051-L4096
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/coding/**", "src/coding-worker/**", "src/claude-*/**"]
  citations:
    - id: protocol
      repo: github:wardby/wardby
      path: src/coding/protocol.ts
      lines: [731, 764]
      symbol: CodingTaskInputSchema
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:05f9d204d5814cd0e2c8b0655ab38d5d5bdcbd45d532685a84be7ebb61a55a25
    - id: codex
      repo: github:wardby/wardby
      path: src/coding-worker/driver.ts
      lines: [412, 475]
      symbol: runCodingWorker
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:10d27aaaa2268a8bbc389f70f4496ea45a12bdd8fd3ea0b9b69e0fff69f25235
    - id: claude
      repo: github:wardby/wardby
      path: src/claude-coding-worker/driver.ts
      lines: [691, 746]
      symbol: runClaudeCodingWorker
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:23b377099db416c70a2a499e856f7bdccbe6d94d2046fb800b13da9548ce7094
    - id: finalize
      repo: github:wardby/wardby
      path: src/providers/executor/container.ts
      lines: [3699, 3741]
      symbol: ContainerExecutor.finalizeCollected
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:c35f8861bbec19adec91088422978b0ef86a9fc4839fb34b0e3c93d61f718e8a
    - id: repositories
      repo: github:wardby/wardby
      path: src/providers/executor/container.ts
      lines: [4051, 4096]
      symbol: ContainerExecutor.collectWritable / publishRepository
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:4f3c41a969d0f3a3e565e8cf4607987cb4e43cffd82954afef5072c85261a947
  confidence: high
---

This area defines bounded coding inputs and outputs, repository profiles and policies, and isolated execution programs. A shared protocol carries the task, model, deadline, budget and permitted run environment; both worker families return structured results for the trusted host to interpret.[^protocol]

A coding run proceeds through these steps:

1. [Core dispatch](overview-core.md) snapshots the coding profile; the [executor provider](overview-providers.md) prepares a workspace and launches the selected worker.
2. The Codex driver prepares package configuration and optional dependencies before starting its agent. Claude Code prepares dependencies and repository context before constructing its query; command execution is relayed to the separate tool runner.
3. Model traffic passes through the [coding proxy](overview-coding-proxy.md). Workers produce bounded structured output and workspace changes.
4. The host materializes the result, normalizes lockfiles, checks cost and repository access again, verifies the run remains active, then asks VCS finalization to publish the permitted outcome. For multiple writable repositories it collects each workspace, enforces the combined entry bound before publishing, and checks access and active state separately for each publication.[^codex][^claude][^finalize][^repositories]

The area owns wire schemas, worker preparation and output artifacts. Durable CodingRun state belongs to [Prisma](overview-prisma.md); job isolation and VCS authority belong to providers, with images and network policy supplied by [deployment modules](overview-deploy.md).

**What to do:** read [descriptor-bound artifact reads](bounded-file-descriptor.md) and [staged workspace replacement](workspace-staging-failure.md) when changing collection. Keep operator details in [coding-agent setup](../coding-agent-setup.md) and [worker isolation](../coding-worker-isolation.md).

[^protocol]: src/coding/protocol.ts, lines 731-764.

[^codex]: src/coding-worker/driver.ts, lines 412-475.

[^claude]: src/claude-coding-worker/driver.ts, lines 691-746.

[^finalize]: src/providers/executor/container.ts, lines 3699-3741.

[^repositories]: src/providers/executor/container.ts, lines 4051-4096.
