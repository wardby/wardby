---
id: errors/tool-call-busy
title: Too many exposed-tool calls at once (tool_call_busy)
summary: Each person can have at most 4 call_exposed_tool calls running at once on a Wardby server.
audience: operator
tags: [error, tools over mcp, tool_call_busy, concurrency]
appliesTo: ">=0.12.0"
---

# Too many exposed-tool calls at once

`tool_call_busy` (HTTP 429). You already had 4 `call_exposed_tool` calls running, so this call
didn't start. Exposed tools run inside the Wardby server, and the limit keeps one client in a loop
from slowing it down for everyone.

Wait for one of your calls to finish, then retry. Calls run in parallel up to the limit, so an
assistant doing several lookups at once should send at most 4 at a time.

See [Call Wardby tools from your own MCP client](../tools-over-mcp.md).
