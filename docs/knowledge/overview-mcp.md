---
type: overview
title: MCP management and authorization
description: Transport identity becomes scoped management calls over owned resources and explicit grants.
tags: [mcp, access, auth]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-11-30T06:05:52.673Z }
sources:
  - id: composition
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/mcp/index.ts#L154-L212
  - id: dispatch
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/mcp/server.ts#L296-L316
  - id: access
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/mcp/auth/access.ts#L68-L100
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/mcp/**"]
  citations:
    - id: composition
      repo: github:wardby/wardby
      path: src/mcp/index.ts
      lines: [154, 212]
      symbol: localOperatorContext / registerAllTools
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:320e4cb8a91017a7af6d0434fb3356ab8031d741464362a37e5a22e28403983a
    - id: dispatch
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [296, 316]
      symbol: factory
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:4fe5d3d2e93961fb1d044450ab050dcfe7429a5f7fc588af677dc710c05ae222
    - id: access
      repo: github:wardby/wardby
      path: src/mcp/auth/access.ts
      lines: [68, 100]
      symbol: assertAgentAccess / requireAgentAccess
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:35c1b9d27235c41caa40a2bf320daeac0fc6ffc9e7a11c930feb794ccb06fe0e
  confidence: high
---

MCP is the management boundary for agents, bindings, budgets, tools, secrets, schedules, documents and run inspection. Its composition root registers the tool modules and supplies provider and database context. Stdio uses a fixed local operator identity; HTTP calls resolve authenticated context at dispatch.[^composition][^dispatch]

A management call proceeds through these steps:

1. The transport establishes identity and the server resolves a request context.
2. The registration wrapper requires the tool's OAuth scopes and maps database errors before they reach the client.
3. The handler checks resource access separately from scopes. Agent access hides unreadable resources from ordinary callers; callers allowed admin:view receive an explicit denial for an existing agent they can already see in deployment listings. Read access still does not imply execute or write access.
4. Mutations persist definitions and grants; execution requests enter [core dispatch](overview-core.md), while MCP tasks project the run's progress and result.[^dispatch][^access]

The area owns request context, tool registration and task presentation; durable principals, grants and task rows live in [Prisma](overview-prisma.md). Authentication adapters come from [provider seams](overview-providers.md), and transport settings come from [configuration](overview-config.md).

**What to do:** preserve independent scope and resource checks. Read the area's contracts on [transactional authorization](transactional-agent-authorization.md), [schema conversion](mcp-schema-module-boundary.md), [HTTP prompt discovery](mcp-http-prompt-discovery.md), [task cancellation](mcp-cancelled-task-precedence.md) and [secret-entry replicas](secret-entry-replica-contract.md) and [generation retention](secret-entry-generation-retention.md). Operator setup belongs in [identity provider guidance](../getting-started-identity-provider.md).

[^composition]: src/mcp/index.ts, lines 154-212.

[^dispatch]: src/mcp/server.ts, lines 296-316.

[^access]: src/mcp/auth/access.ts, lines 68-100.
