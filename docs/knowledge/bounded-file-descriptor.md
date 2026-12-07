---
type: invariant
title: Untrusted file bounds belong to the open descriptor
description: Checking a path before reading it leaves file substitution and growth races across worker boundaries.
tags: [coding, isolation, files]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-16T18:34:00.557Z }
sources:
  - id: read
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/coding-worker/artifact.ts#L13-L51
  - id: skills
    url: https://github.com/wardby/wardby/blob/744d27eb926ccf7eafe52c98ac2af7f9bcd5c1be/src/coding-worker/skills.ts#L43-L54
  - id: result
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/jobs/docker.ts#L1581-L1596
wardby:
  schema: 1
  roles: [builder, reviewer]
  affects: ["src/coding-worker/artifact.ts", "src/coding-worker/skills.ts", "src/providers/jobs/docker.ts"]
  citations:
    - id: read
      repo: github:wardby/wardby
      path: src/coding-worker/artifact.ts
      lines: [13, 51]
      symbol: readBoundedRegularFile
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:c019df9fe0a18b5e994939d89824529f4eb3f42946a489ee4d04073d1e928ea8
    - id: skills
      repo: github:wardby/wardby
      path: src/coding-worker/skills.ts
      lines: [43, 54]
      symbol: skillNameFromFile
      sha: 744d27eb926ccf7eafe52c98ac2af7f9bcd5c1be
      spanHash: sha256:022ed743f1ccb279f73e4520bf458ad28eeace035ae695853c9e5f7ee52087d4
    - id: result
      repo: github:wardby/wardby
      path: src/providers/jobs/docker.ts
      lines: [1581, 1596]
      symbol: readResultArtifact
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:865a03da4b9265ee794e455b5311770533b09f68829a08c88704cca0fb4a7d23
  confidence: high
---

The bounded reader opens without following a final symlink and without blocking on a FIFO, checks the opened descriptor against the path inode, and reads at most one byte beyond the limit to detect growth. Both repository skill scanning and Docker result collection use it.[^read][^skills][^result]

**What to do:** preserve descriptor checks and the bounded read together. Replacing them with a path stat followed by readFile reopens substitution and growth races even when the initial size was safe.

[^read]: src/coding-worker/artifact.ts, lines 13-51.

[^skills]: src/coding-worker/skills.ts, lines 43-54.

[^result]: src/providers/jobs/docker.ts, lines 1581-1596.
