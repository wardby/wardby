---
type: invariant
title: Proxy usage projections must not govern settlement
description: Run totals are rebuilt from settled requests while per-model reporting failures are isolated by a savepoint.
tags: [proxy, budgets, transactions]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-16T18:34:00.557Z }
sources:
  - id: settle
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/coding-proxy/prisma-ledger.ts#L448-L496
  - id: totals
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/providers/coding-proxy/prisma-ledger.ts#L502-L551
wardby:
  schema: 1
  roles: [builder, reviewer]
  affects: ["src/providers/coding-proxy/prisma-ledger.ts", "deploy/gke/database-grants.sql"]
  citations:
    - id: settle
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/prisma-ledger.ts
      lines: [448, 496]
      symbol: complete
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:37e1324344f0be9918619f2c17e34bf950be21e169a03afbaf49f82d4ac00a0e
    - id: totals
      repo: github:wardby/wardby
      path: src/providers/coding-proxy/prisma-ledger.ts
      lines: [502, 551]
      symbol: recomputeRunTotals
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:00e3e7c48214db9a04bd525d4ed2172cdafd64c638c4b4017f74c8d00336b217
  confidence: high
---

Completion locks the session before changing the request. Totals are assigned from completed requests and estimated uncertain requests, rather than incremented; RunModelUsage is also rebuilt, but its write runs inside a savepoint and rolls back independently on failure.[^settle][^totals]

**Why:** settling an uncertain request can replace an estimate with actual usage. Incrementing would count both, while allowing a reporting-table failure to abort the transaction would discard the authoritative settlement. Keep ledger and Run writes authoritative and the per-model projection best effort.

[^settle]: src/providers/coding-proxy/prisma-ledger.ts, lines 448-496.

[^totals]: src/providers/coding-proxy/prisma-ledger.ts, lines 502-551.
