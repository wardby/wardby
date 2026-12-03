---
id: errors/tool-requirement-host-invalid
title: Tool requirement host invalid (tool_requirement_host_invalid)
summary: The tool's `requires` holds a host that is not a bare hostname (a wildcard, a URL, a port).
audience: operator
tags: [error, tools, tool health, probe, tool_requirement_host_invalid]
appliesTo: ">=0.11.4"
---

# Tool requirement host invalid

`tool_requirement_host_invalid` is a custom tool health code, shown as the tool's `health.code`. The tool's `requires` holds a host that is not a bare hostname (a wildcard, a URL, a port).

Declare bare hostnames such as `api.example.com` with `update_tool`.

See [Custom tool health](../tool-health.md) and [Tools that declare requirements](../tool-requirements.md).
