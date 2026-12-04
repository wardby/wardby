---
id: errors/tool-version-invalid
title: Tool version invalid (tool_version_invalid)
summary: That version's requires or probe no longer passes the checks a tool update applies.
audience: operator
tags: [error, tools, tool versions, tool_version_invalid, restore_tool_version, requires, probe]
appliesTo: ">=0.12.0"
---

# Tool version invalid

`tool_version_invalid` (HTTP 409). `restore_tool_version` checks a version's `requires` and `probe`
as `update_tool` would, and this version's no longer pass (the rules got stricter after it was
saved). Nothing was changed. Read it with `get_tool_version`, then apply a corrected form with
`update_tool`.

See [Tool version history and rollback](../tool-versions.md).
