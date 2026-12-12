---
type: invariant
title: Agent authorization must share the mutation transaction
description: Using the default access client inside a transaction disconnects grant reads from mutation isolation.
tags: [access, transactions]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-07T06:07:42.643Z }
sources:
  - id: access
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/mcp/auth/access.ts#L88-L116
  - id: mutation
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/mcp/tools/agents.ts#L1460-L1476
  - id: isolation
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/mcp/tools/agents.ts#L1708-L1715
wardby:
  schema: 1
  roles: [builder, reviewer]
  affects: ["src/mcp/auth/**", "src/mcp/tools/**"]
  citations:
    - id: access
      repo: github:wardby/wardby
      path: src/mcp/auth/access.ts
      lines: [88, 116]
      symbol: assertAgentAccess
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:10ed0ed46854af3af836d0c7f78a1aebbacd2a2592ff2f050676411631817da9
    - id: mutation
      repo: github:wardby/wardby
      path: src/mcp/tools/agents.ts
      lines: [1460, 1476]
      symbol: update_agent
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:6a064dc2756bdb2a6109a92fd50d52ef6dd3abe78be9c9500224b817d498cb61
    - id: isolation
      repo: github:wardby/wardby
      path: src/mcp/tools/agents.ts
      lines: [1708, 1715]
      symbol: update_agent
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:eacd55e8ec3a137381660cf320c1db786492e62d5da3e9aa860d3d72dbaac76b
  confidence: high
---

The access helpers default to `ctx.db`; callers inside a mutation transaction must explicitly pass `tx` so grant reads participate in the same isolation boundary.[^access] Ordinary agent updates re-check write access through `tx` and commit under Serializable isolation; the explicit admin-edit path bypasses that resource check.[^mutation][^isolation]

**Why:** checking access only before a mutation, or using the default client within it, lets a concurrent grant revocation escape the transaction’s conflict detection. The operator-facing revocation behavior is described in [Security deployment, Sharing agents](../security-deployment.md); this concept records the transaction contract behind that behavior.

[^access]: src/mcp/auth/access.ts, lines 88-116.

[^mutation]: src/mcp/tools/agents.ts, lines 1460-1476.

[^isolation]: src/mcp/tools/agents.ts, lines 1708-1715.
