---
type: invariant
title: Agent authorization must share the mutation transaction
description: Using the default access client inside a transaction disconnects grant reads from mutation isolation.
tags: [access, transactions]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-15T10:20:14.397Z }
sources:
  - id: access
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/mcp/auth/access.ts#L68-L89
  - id: mutation
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/mcp/tools/agents.ts#L1416-L1426
  - id: isolation
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/mcp/tools/agents.ts#L1647-L1659
wardby:
  schema: 1
  roles: [builder, reviewer]
  affects: ["src/mcp/auth/**", "src/mcp/tools/**"]
  citations:
    - id: access
      repo: github:wardby/wardby
      path: src/mcp/auth/access.ts
      lines: [68, 89]
      symbol: assertAgentAccess
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:4c2f7012c12bc44033730a25c134b236c257cbbfea724cd485d11e6d39411ab9
    - id: mutation
      repo: github:wardby/wardby
      path: src/mcp/tools/agents.ts
      lines: [1416, 1426]
      symbol: update_agent
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:f6b5789fc562f8de5ad3e905513cd239c4ac447229ee1ee6bf4378cadffaeaa6
    - id: isolation
      repo: github:wardby/wardby
      path: src/mcp/tools/agents.ts
      lines: [1647, 1659]
      symbol: update_agent
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:a6630b321f5d7773455310e3777366998d4baf15fdde7978fc6ed7fc29f3757b
  confidence: high
---

The access helpers default to `ctx.db`; callers inside a mutation transaction must explicitly pass `tx` so grant reads participate in the same isolation boundary.[^access] Agent updates re-check write access through `tx` and commit under Serializable isolation.[^mutation][^isolation]

**Why:** checking access only before a mutation, or using the default client within it, lets a concurrent grant revocation escape the transaction’s conflict detection. The operator-facing revocation behavior is described in [Security deployment, Sharing agents](../security-deployment.md); this concept records the transaction contract behind that behavior.

[^access]: src/mcp/auth/access.ts, lines 68-89.

[^mutation]: src/mcp/tools/agents.ts, lines 1416-1426.

[^isolation]: src/mcp/tools/agents.ts, lines 1647-1659.
