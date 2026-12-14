---
type: overview
title: CLI bootstrap and bundle import
description: Command entry points assemble local installations, invoke runtime services and reconcile imported resources.
tags: [cli, quickstart, import]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-17T08:23:52.509Z }
sources:
  - id: config
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/quickstart/index.ts#L437-L488
  - id: seed
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/quickstart/index.ts#L488-L520
  - id: import
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/import/index.ts#L73-L107
  - id: serve
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/cli.ts#L1260-L1277
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/quickstart/**", "src/import/**", "src/cli*.ts", "src/serve.ts"]
  citations:
    - id: config
      repo: github:wardby/wardby
      path: src/quickstart/index.ts
      lines: [437, 488]
      symbol: quickstartCommand
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:b37adfe4a639a53624a0ce50e771657129e6998d27f655b4f7c40d3f31aa7c8f
    - id: seed
      repo: github:wardby/wardby
      path: src/quickstart/index.ts
      lines: [488, 520]
      symbol: quickstartCommand
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:8121cef01bd05c03492eaa57b77e05b8708804e585590c98a798773235ddd901
    - id: import
      repo: github:wardby/wardby
      path: src/import/index.ts
      lines: [73, 107]
      symbol: runImport
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:5c2ae39ee543fad3e0a12717a7358556137a40f1dd6b64a7b8b962daeaf5f57d
    - id: serve
      repo: github:wardby/wardby
      path: src/cli.ts
      lines: [1260, 1277]
      symbol: serve
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:b2e4a9d5adf84699138e39a87b134e8eb8bbec07ceaf842e54ba3bcabef18116
  confidence: high
---

The CLI is the bootstrap and operations entry point around [MCP](overview-mcp.md) and [core execution](overview-core.md). Quickstart owns project-local configuration and installation state; import converts a neutral bundle into owned definitions and bindings after reconciliation.[^config][^import]

A local installation proceeds through these steps:

1. Quickstart resolves the project directory, reuses saved configuration and chooses provider settings.
2. It writes the local environment and state, starts PostgreSQL and applies migrations.
3. It can seed and run a demo, configure coding agents and connect MCP clients. Doctor and lifecycle commands operate on that saved installation.
4. Runtime commands construct the appropriate process; serve starts the combined runtime and installs shutdown handling.[^config][^seed][^serve]

An import opens the bundle, determines routable models and supported tool globals, checks existing names and capabilities, and renders a reconciliation report. Dry runs and fatal collisions return before creation; approved imports then create resources and attachments.[^import]

This area owns local state files, command orchestration and import reports. Durable resources belong to [Prisma](overview-prisma.md); [configuration](overview-config.md) establishes environment precedence, [providers](overview-providers.md) supply adapters, and [deployment assets](overview-deploy.md) supply local service topologies.

**What to do:** preserve [rename-target validation](import-rename-target.md) and [ownerless tool uniqueness checks](nullable-tool-uniqueness.md) when changing creation. See [getting started](../getting-started.md) for operator setup.

[^config]: src/quickstart/index.ts, lines 437-488.

[^seed]: src/quickstart/index.ts, lines 488-520.

[^import]: src/import/index.ts, lines 73-107.

[^serve]: src/cli.ts, lines 1260-1277.
