---
type: invariant
title: Failed workspace fills must remain untrusted
description: Collection failure must not expose a partially materialized worker tree to validation or trusted replacement.
tags: [coding, collection, isolation]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-17T08:24:27.356Z }
sources:
  - id: swap
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/jobs/workspace-swap.ts#L21-L57
  - id: docker
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/jobs/docker.ts#L400-L426
  - id: kubernetes
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/jobs/kubernetes.ts#L1003-L1032
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/providers/jobs/workspace-swap.ts", "src/providers/jobs/docker.ts", "src/providers/jobs/kubernetes.ts"]
  citations:
    - id: swap
      repo: github:wardby/wardby
      path: src/providers/jobs/workspace-swap.ts
      lines: [21, 57]
      symbol: replaceDirectoryFromStaging
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:08746d1be3691545cac8acced2674911fa8d2a915d34feffefff2a8450af1546
    - id: docker
      repo: github:wardby/wardby
      path: src/providers/jobs/docker.ts
      lines: [400, 426]
      symbol: DockerJobLauncher.materializeWorkspace
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:9a05e19773d228736cdf3eab38bba7feed8b995811979e09599faca660dbd2b0
    - id: kubernetes
      repo: github:wardby/wardby
      path: src/providers/jobs/kubernetes.ts
      lines: [1003, 1032]
      symbol: KubernetesJobLauncher.materializeWorkspace
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:66fe0bd365254d827cc647327c6f472ccb757dd790d45af53e6e8af2cda5da8b
  confidence: high
---

Both job launchers materialize collected worker content through a sibling staging directory. Only a successful fill proceeds to validation and replacement of the trusted workspace; a rejected fill can leave escaping symlinks and must go straight to removal without walking that tree.[^swap][^docker][^kubernetes]

The swap keeps the original workspace until filling and validation succeed, then uses a backup during renames. Failure after moving the original attempts to restore it before cleanup; restoration is best effort, so this is not a crash-safe transaction.[^swap]

**What to do:** keep fill, validation and replacement in that order. Never catch a collection error and continue validating or publishing the partial tree. Preserve cleanup that unlinks symlinks rather than traversing them. This complements [descriptor-bound reads](bounded-file-descriptor.md) at the directory boundary; see [coding execution](overview-coding.md).

[^swap]: src/providers/jobs/workspace-swap.ts, lines 21-57.

[^docker]: src/providers/jobs/docker.ts, lines 400-426.

[^kubernetes]: src/providers/jobs/kubernetes.ts, lines 1003-1032.
