---
id: errors/tool-version-conflict
title: Tool version conflict (tool_version_conflict)
summary: The tool changed since the version you passed as baseNumber.
audience: operator
tags: [error, tools, tool versions, tool_version_conflict, restore_tool_version, baseNumber]
appliesTo: ">=0.12.0"
---

# Tool version conflict

`tool_version_conflict` (HTTP 409). You passed `baseNumber` to `restore_tool_version`, and the tool
has a newer version than that (another `update_tool` or restore), so nothing was changed. Call
`list_tool_versions` again, check the newest version, and retry with its number.

See [Tool version history and rollback](../tool-versions.md).
