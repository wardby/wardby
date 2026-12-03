---
id: errors/exposed-tool-failed
title: An exposed tool call failed inside Wardby (exposed_tool_failed)
summary: call_exposed_tool failed before or after the tool ran; no detail is returned, so nothing the call touched can leak.
audience: operator
tags: [error, tools over mcp, exposed_tool_failed]
appliesTo: ">=0.12.0"
---

# An exposed tool call failed inside Wardby

`exposed_tool_failed` comes back as the result of a `call_exposed_tool` call. The call failed in
Wardby itself, for example a database or sandbox error, not in the tool's code. Wardby returns no
detail, because an error message could carry anything the call touched, including a secret value.

An error the tool's own code raises comes back as its own `{"error", "message"}` instead, after the
granted secrets are removed from it.

Retry the call. If it keeps failing, an operator can find the matching `exposed tool call` line,
with outcome `exposed_tool_failed`, in the server's logs.

See [Call Wardby tools from your own MCP client](../tools-over-mcp.md).
