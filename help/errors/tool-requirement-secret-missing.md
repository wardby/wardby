---
id: errors/tool-requirement-secret-missing
title: Tool requirement secret missing (tool_requirement_secret_missing)
summary: A secret the tool declares in `requires` does not resolve.
audience: operator
tags: [error, tools, tool health, probe, tool_requirement_secret_missing]
appliesTo: ">=0.11.4"
---

# Tool requirement secret missing

`tool_requirement_secret_missing` is a custom tool health code, shown as the tool's `health.code`. A secret the tool declares in `requires` does not resolve. For a public or shared tool consumers only get org-wide secrets, so a private secret does not count.

Create the secret with `create_secret`, or ask a wardby owner to make it org-wide with `set_secret_org_wide`.

See [Custom tool health](../tool-health.md) and [Tools that declare requirements](../tool-requirements.md).
