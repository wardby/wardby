---
id: errors/tool-probe-args-invalid
title: Tool probe args invalid (tool_probe_args_invalid)
summary: The tool's `probe` arguments no longer satisfy its `paramsZod`.
audience: operator
tags: [error, tools, tool health, probe, tool_probe_args_invalid]
appliesTo: ">=0.11.4"
---

# Tool probe args invalid

`tool_probe_args_invalid` is a custom tool health code, shown as the tool's `health.code`. The tool's `probe` arguments no longer satisfy its `paramsZod`.

Update the probe, or the schema, with `update_tool` so they agree.

See [Custom tool health](../tool-health.md) and [Tools that declare requirements](../tool-requirements.md).
