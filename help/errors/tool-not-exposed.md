---
id: errors/tool-not-exposed
title: The tool isn't exposed to MCP clients (tool_not_exposed)
summary: call_exposed_tool named a tool that isn't exposed, or whose owner paused or unexposed it.
audience: operator
tags: [error, tools over mcp, tool_not_exposed]
appliesTo: ">=0.12.0"
---

# The tool isn't exposed to MCP clients

`tool_not_exposed` (HTTP 403). You can use the tool, but it can't be called from an MCP client
right now, because:

- its owner never exposed it with `expose_tool`;
- its owner paused it (`expose_tool` with `enabled: false`); or
- its owner removed the exposure with `unexpose_tool`.

Run `list_exposed_tools` to see the tools you can call. To get this one exposed, ask its owner.
The owner can expose it again with `expose_tool`.

See [Call Wardby tools from your own MCP client](../tools-over-mcp.md).
