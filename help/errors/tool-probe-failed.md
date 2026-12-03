---
id: errors/tool-probe-failed
title: Tool probe failed (tool_probe_failed)
summary: The tool's probe call errored or returned an error.
audience: operator
tags: [error, tools, tool health, probe, tool_probe_failed]
appliesTo: ">=0.11.4"
---

# Tool probe failed

`tool_probe_failed` is a custom tool health code, shown as the tool's `health.code`. The tool's probe call errored or returned an error.

Run the probe's arguments with `dry_run_tool`, check the remote service and the declared secret, then fix the tool with `update_tool`. The next health pass (every 5 minutes) re-runs it.

See [Custom tool health](../tool-health.md) and [Tools that declare requirements](../tool-requirements.md).
