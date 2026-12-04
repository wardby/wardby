---
id: errors/tool-version-is-latest
title: Tool version is the live tool (tool_version_is_latest)
summary: The live tool already has that version's form, so there is nothing to restore.
audience: operator
tags: [error, tools, tool versions, tool_version_is_latest, restore_tool_version]
appliesTo: ">=0.12.0"
---

# Tool version is the live tool

`tool_version_is_latest` (HTTP 409). The live tool's description, paramsZod, code, timeoutMs,
requires and probe are already the same as the version you asked `restore_tool_version` to restore.
Nothing was changed. Pick another version from `list_tool_versions`.

See [Tool version history and rollback](../tool-versions.md).
