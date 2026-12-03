---
id: errors/tool-probe-timeout
title: Tool probe timeout (tool_probe_timeout)
summary: The tool's probe call ran past the tool's time limit.
audience: operator
tags: [error, tools, tool health, probe, tool_probe_timeout]
appliesTo: ">=0.11.4"
---

# Tool probe timeout

`tool_probe_timeout` is a custom tool health code, shown as the tool's `health.code`. The tool's probe call ran past the tool's time limit.

Check that the remote service answers quickly, or raise `timeoutMs` with `update_tool`.

See [Custom tool health](../tool-health.md) and [Tools that declare requirements](../tool-requirements.md).
