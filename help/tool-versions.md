---
id: tool-versions
title: Tool version history and rollback
summary: Every change to a tool's description, paramsZod, code, timeoutMs, requires or probe is kept as a numbered version; list, read and restore an earlier one with list_tool_versions, get_tool_version and restore_tool_version.
audience: operator
tags:
  [
    tool versions,
    tool history,
    versions,
    rollback,
    roll back,
    restore,
    update_tool,
    create_tool,
    summary,
    list_tool_versions,
    get_tool_version,
    restore_tool_version,
  ]
appliesTo: ">=0.12.0"
group: Tools and integrations
---

# Tool version history and rollback

An `update_tool` reaches every agent the tool is attached to on its next run, and every caller of an
[exposed tool](tools-over-mcp.md) on their next call. If an edit breaks it, you can see what the tool
was before and put it back. Wardby keeps each distinct form of a tool as a numbered, unchangeable
version. The newest version always equals the live tool.

## What is recorded

A version holds the tool's `description`, `paramsZod`, `code`, `timeoutMs`, `requires` and `probe`.
One is added whenever any of them changes: `create_tool`, `update_tool`, a restore,
`wardby tool create|update`, and an import that creates the tool. Saving the same values again adds
nothing. Tools that existed before this feature start at version 1 (`via: backfill`). The name,
owner, grants and health are not versioned.

`create_tool` and `update_tool` return the tool's current `version`. Add `summary` (up to 500
characters) to an `update_tool` call to label the version, for example "Handle empty pages".

Each tool keeps its latest 100 versions; recording another drops the oldest. History is deleted
with the tool.

## Roll back a bad change

1. Call `list_tool_versions` with the `toolId`. It returns each version's `number`, `via`
   (`create`, `update`, `restore`, `import`, `cli`, `backfill`), `createdById`, `summary` and time,
   newest first (`limit` defaults to 50, at most 100). The tool's owner also gets `codeChars` and
   `changed`, the fields that differ from the version before. It never returns code.
2. Call `get_tool_version` with `toolId` and `versionNumber` to read one. The owner gets the whole
   snapshot, code included.
3. Call `restore_tool_version` with `toolId` and `versionNumber`. The old form becomes the live tool
   and a new version, with your `summary` or "Restored v<N>". Nothing is deleted. Pass `baseNumber`,
   the latest version you saw, to refuse the restore if someone changed the tool since.

## Who can do what

- **List:** anyone who can see the tool. Without access to its code, the list has no `codeChars` or
  `changed`.
- **Read:** anyone who can see the tool. Only its owner gets `code` and `paramsZod`, as with
  `list_tools`; everyone else gets the description, `timeoutMs`, `requires` and `probe`.
- **Restore:** whoever may `update_tool` it: its owner, or an admin for a public tool.

## What a restore changes

A restore is an `update_tool` with the old values, with one difference:

- **It is not refused while the tool is attached to other owners' agents, and it changes no one's
  grants.** `update_tool` refuses an owned tool attached to (or hooked on) an agent of another
  owner, and clears those owners' grants on a public tool. A restore does neither: every agent the
  tool is attached to runs the restored version on its next run, with the secrets and hosts its
  owner already granted.

As with `update_tool`:

- Health goes back to unknown until the next check ([Tool health](tool-health.md)).
- A restored `requires` wider than what an agent owner accepted is not granted until they run
  `attach_tool` (or, for an exposure, the tool's owner runs `expose_tool`) with
  `acceptRequirements` again ([Tool requirements](tool-requirements.md)).
- Runs already under way keep the version they loaded.

## Finding the version that ran

Each `exposed tool call` log line carries `toolVersion`, the version whose code ran. It is null when
that version can't be told (for example, it was dropped by the 100-version limit).

## Errors

- [Tool version not found](errors/tool-version-not-found.md)
- [Tool version conflict](errors/tool-version-conflict.md)
- [Tool version is the live tool](errors/tool-version-is-latest.md)
- [Tool version invalid](errors/tool-version-invalid.md)

See also [Call Wardby tools from your own MCP client](tools-over-mcp.md),
[System tools](system-tools.md) and [Agent prompt history and rollback](agent-prompt-history.md).
