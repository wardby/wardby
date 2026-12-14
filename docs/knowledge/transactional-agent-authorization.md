---
type: invariant
title: Agent authorization must share the mutation transaction
description: Using the default access client inside a transaction disconnects grant reads from mutation isolation.
tags: [access, transactions]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-15T10:20:14.397Z }
sources:
  - id: access
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/mcp/auth/access.ts#L104-L140
  - id: mutation
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/mcp/tools/agents.ts#L1523-L1535
  - id: isolation
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/mcp/tools/agents.ts#L1775-L1784
wardby:
  schema: 1
  roles: [builder, reviewer]
  affects: ["src/mcp/auth/**", "src/mcp/tools/**"]
  citations:
    - id: access
      repo: github:wardby/wardby
      path: src/mcp/auth/access.ts
      lines: [104, 140]
      symbol: assertAgentAccess
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:41a32a0a7657427e607f63217c8a44033116245f5e899a42e7761fc79a35bd56
    - id: mutation
      repo: github:wardby/wardby
      path: src/mcp/tools/agents.ts
      lines: [1523, 1535]
      symbol: update_agent
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:5731b4fca8ecdaa29ff2299b7de885191090a194261e042407b184c544f00bc1
    - id: isolation
      repo: github:wardby/wardby
      path: src/mcp/tools/agents.ts
      lines: [1775, 1784]
      symbol: update_agent
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:7cdaec1c2b8c5a327b9f53fcdcfbe2715939b2301e91d8e0d9bce5643de50077
  confidence: high
---

The access helpers default to `ctx.db`; callers inside a mutation transaction must explicitly pass `tx` so grant reads participate in the same isolation boundary.[^access] Agent updates re-check write access through `tx` and commit under Serializable isolation.[^mutation][^isolation]

**Why:** checking access only before a mutation, or using the default client within it, lets a concurrent grant revocation escape the transaction’s conflict detection. The operator-facing revocation behavior is described in [Security deployment, Sharing agents](../security-deployment.md); this concept records the transaction contract behind that behavior.

[^access]: src/mcp/auth/access.ts, lines 104-140.

[^mutation]: src/mcp/tools/agents.ts, lines 1523-1535.

[^isolation]: src/mcp/tools/agents.ts, lines 1775-1784.
