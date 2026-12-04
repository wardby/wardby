---
id: errors/tool-version-not-found
title: Tool version not found (tool_version_not_found)
summary: The tool has no version with that number.
audience: operator
tags: [error, tools, tool versions, tool_version_not_found, get_tool_version, restore_tool_version]
appliesTo: ">=0.12.0"
---

# Tool version not found

`tool_version_not_found` (HTTP 404). `get_tool_version` or `restore_tool_version` named a version
number the tool doesn't have. Either it never existed, or it was dropped because a tool keeps only
its latest 100 versions. Call `list_tool_versions` to see the numbers it has.

See [Tool version history and rollback](../tool-versions.md).
