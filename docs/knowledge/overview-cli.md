---
type: overview
title: CLI bootstrap and bundle import
description: Command entry points assemble local installations, invoke runtime services and reconcile imported resources.
tags: [cli, quickstart, import]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-17T08:23:52.509Z }
sources:
  - id: config
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/quickstart/index.ts#L438-L489
  - id: seed
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/quickstart/index.ts#L491-L505
  - id: import
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/import/index.ts#L56-L108
  - id: serve
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/cli.ts#L1251-L1268
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/quickstart/**", "src/import/**", "src/cli*.ts", "src/serve.ts"]
  citations:
    - id: config
      repo: github:wardby/wardby
      path: src/quickstart/index.ts
      lines: [438, 489]
      symbol: quickstartCommand
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:8f85c067d72fc9ae3ee030e008f1217dc3b7a3b0f8c1c06cb5816a401bf34f02
    - id: seed
      repo: github:wardby/wardby
      path: src/quickstart/index.ts
      lines: [491, 505]
      symbol: quickstartCommand
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:d49dae6ffe830db009864f8dfbbf4c90638b3fa11c0a28c4d04524f2deacc3d3
    - id: import
      repo: github:wardby/wardby
      path: src/import/index.ts
      lines: [56, 108]
      symbol: runImport
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:08acad1009c44c677af4986b38825023d241fcb3c27738a393a36c031874787b
    - id: serve
      repo: github:wardby/wardby
      path: src/cli.ts
      lines: [1251, 1268]
      symbol: serve
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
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

[^config]: src/quickstart/index.ts, lines 438-489.

[^seed]: src/quickstart/index.ts, lines 491-505.

[^import]: src/import/index.ts, lines 56-108.

[^serve]: src/cli.ts, lines 1251-1268.
