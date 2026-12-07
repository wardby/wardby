---
type: overview
title: Durable data and migration boundaries
description: Relational definitions and migrations persist identity, run lifecycle, accounting and integration state.
tags: [database, schema, migrations]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-07T06:07:16.578Z }
sources:
  - id: run
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/prisma/schema.prisma#L502-L560
  - id: proxy
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/prisma/schema.prisma#L1238-L1284
  - id: notify
    url: https://github.com/wardby/wardby/blob/f4ac917fb05fd1118053462c98379c51289fed46/prisma/migrations/20261003030000_viewer_notify_fixes/migration.sql#L1-L47
  - id: package
    url: https://github.com/wardby/wardby/blob/f4ac917fb05fd1118053462c98379c51289fed46/prisma/migrate.config.mjs#L1-L20
  - id: calls
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/prisma/schema.prisma#L1206-L1234
  - id: documents
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/prisma/schema.prisma#L2892-L2922
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["prisma/**"]
  citations:
    - id: run
      repo: github:wardby/wardby
      path: prisma/schema.prisma
      lines: [502, 560]
      symbol: Run
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:6c42ee5a8e54d4955dabd2e3600a626d8c6159753fb333f53d1d44789b546c8f
    - id: proxy
      repo: github:wardby/wardby
      path: prisma/schema.prisma
      lines: [1238, 1284]
      symbol: CodingProxySession
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:d5d6f8f1d33979064ff12a330e3824c99bbcfd892c4287023466e2dec233ee6e
    - id: notify
      repo: github:wardby/wardby
      path: prisma/migrations/20261003030000_viewer_notify_fixes/migration.sql
      lines: [1, 47]
      symbol: wardby_viewer_notify
      sha: f4ac917fb05fd1118053462c98379c51289fed46
      spanHash: sha256:8c16b83ca66d420cd0ccc5824e496625baa8ebc6b1010a0721e4ac36d6419b93
    - id: package
      repo: github:wardby/wardby
      path: prisma/migrate.config.mjs
      lines: [1, 20]
      symbol: default migration configuration
      sha: f4ac917fb05fd1118053462c98379c51289fed46
      spanHash: sha256:836356e707ee9b510637dbf067182af05fbb54f548dcdb84f9cbcb8eeeaffb48
    - id: calls
      repo: github:wardby/wardby
      path: prisma/schema.prisma
      lines: [1206, 1234]
      symbol: NativeGatewayCall
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:90730438a2bfde13df76b17c9e0cd53bbc8e852178ade7882b6d0ceda7977ebc
    - id: documents
      repo: github:wardby/wardby
      path: prisma/schema.prisma
      lines: [2892, 2922]
      symbol: Document
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:624252875f0853db8911558742f75b62e9293bbf72b204290c76b99cea3edbf2
  confidence: high
---

Prisma defines the durable relational boundary shared by the control plane, executors, gateways and coding proxy. The schema contains agents and attachments, principals and grants, schedules, budgets, runs, accounting ledgers, repository and issue workflow state, authentication state, documents and their versions, and notification delivery records. Run carries execution ownership, heartbeat and pinned model terms; CodingRun and proxy tables specialize coding execution. NativeGatewayCall stores resumable delegation progress as well as call accounting; Document anchors document ownership and version relationships.[^run][^proxy][^calls][^documents]

Persistence and consumption proceed through these steps:

1. A deployment or [CLI bootstrap](overview-cli.md) applies migrations using its migration configuration. The packaged configuration resolves the shipped schema and migration directory without importing development-only configuration dependencies.
2. [Core](overview-core.md) and [MCP](overview-mcp.md) write definitions, ownership and run transitions through transactions.
3. [Executors and providers](overview-providers.md), the [native gateway](overview-sandbox.md) and [coding proxy](overview-coding-proxy.md) persist their own lifecycle and accounting records linked to runs.
4. Database triggers publish selected changes to the [viewer](overview-surfaces.md). Notification failures are contained so observation cannot roll back an authoritative write.[^package][^run][^proxy][^notify]

The database owns durable identity, accounting and recovery state; blob contents and worker workspaces live outside it. Runtime database privileges are supplied by [deployment modules](overview-deploy.md).

**What to do:** follow [CLAUDE.md, Database / Prisma](../../CLAUDE.md#database--prisma--strict) for schema work. Review [nullable tool uniqueness](nullable-tool-uniqueness.md) and [viewer notification isolation](viewer-notify-write-isolation.md) for database behavior that the declarative schema alone does not convey.

[^run]: prisma/schema.prisma, lines 502-560.

[^proxy]: prisma/schema.prisma, lines 1238-1284.

[^notify]: prisma/migrations/20261003030000_viewer_notify_fixes/migration.sql, lines 1-47.

[^package]: prisma/migrate.config.mjs, lines 1-20.

[^calls]: prisma/schema.prisma, lines 1206-1234.

[^documents]: prisma/schema.prisma, lines 2892-2922.
