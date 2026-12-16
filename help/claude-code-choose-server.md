---
id: claude-code-choose-server
title: Choose the Wardby server the Claude Code plugin uses (wardby_choose_server)
summary: Ask Claude to choose the Wardby MCP server a folder uses in the wardby plugin, such as a Claude Desktop connector listed only by its id. Claude proposes one with the wardby_choose_server tool; you pick among the Wardby servers the plugin found connected, and it becomes the folder's server. A folder with no pick uses the server option, the only Wardby server connected, wardby-mcp, or wardby. To make a server every folder's default, run claude plugin configure (Claude offers the command). A server named wardby still works but hides the plugin's tools from Claude.
audience: operator
tags:
  [
    claude code,
    wardby plugin,
    wardby_choose_server,
    choose server,
    default server,
    folder server,
    claude plugin configure,
    wardby MCP server,
    server option,
    connector,
    claude desktop connector,
    wardby-mcp,
    rename server,
    /wardby-runs server,
    /wardby-sync on,
  ]
appliesTo: ">=0.8.0"
---

# Choose the Wardby server the Claude Code plugin uses

Each folder (each worktree) has its own Wardby server in the `wardby` Claude Code plugin: the [runs pane](claude-code-run-pane.md) uses it there, and `/wardby-sync on` offers it first for the workspace's new document sets (Markdown sync, see `claude-code-doc-sync`). A folder where you haven't picked one uses, in order: the **wardby MCP server** option (`server`) when set to anything but `wardby-mcp`; the only Wardby server connected, when there is exactly one; a server named `wardby-mcp`; a server named `wardby`. So one Claude Desktop connector needs no setup.

## Ask Claude

Say, for example, "Set up Wardby to use my staging connector". Claude calls the `wardby_choose_server` tool with the server it suggests (`server`) and the names it knows servers by (`labels`, such as a connector's display name). The plugin then asks you one question, "Which Wardby server should this folder use?", listing the Wardby servers it found connected (with `list_runs`, `list_agents` and `get_run`): Claude's suggestion first, then the servers Claude named, then the rest, then **Keep** with the folder's server when it is connected. Servers that don't fit in the four answers are named in the question, and you type one (its name, Claude's name for it, or its short id) under **Other**.

| You                                    | What happens                                                             |
| -------------------------------------- | ------------------------------------------------------------------------ |
| Pick a server, or type one             | It becomes this folder's server, as switching in the pane (`s`) makes it |
| Pick **Keep**, or dismiss the question | Nothing changes                                                          |
| Type a name that matches no server     | Nothing changes; Claude is told, and may ask again                       |
| Aren't there (a headless run)          | Nothing is asked; Claude is told to ask you to use `/wardby-runs server` |
| (Claude suggests this folder's server) | Nothing is asked: there is nothing to change                             |

Claude can't offer a server the plugin didn't find. The plugin keeps the names Claude gave and shows them beside each short id, for example `wardby-staging (8db9c29f)`, in its questions, the pane and `/wardby-sync status`. A connector Claude hasn't named yet shows as `connector 8db9c29f`. A pick never moves Markdown sync: each document set stays on the server it was made on.

## Every folder's default

A plugin can't change its own options, so the plugin never sets the `server` option itself. Set it in `/config`, or from a shell with the server's full id (`/wardby-runs server` lists it, and shows this command):

```sh
echo '{"server":"8db9c29f-471d-49b4-b11a-615345b7899d"}' | claude plugin configure wardby@wardby --values-stdin
```

Use your marketplace's name after `@`, then run `/reload-plugins` or start a new session. After a pick, Claude is given this command and may offer to run it; it runs only with your approval. Changing the option drops the server each folder picked.

## Claude Desktop connectors

A server added through the Claude apps' **Connectors** settings is listed in Claude Code only by its connector id (`8db9c29f-…`), not by its name. Claude knows which id is which, so asking Claude is the easy way to pick one.

## The server's name

Install registers the server as `wardby-mcp` (`wardby claude-plugin install --server-url <url>`). Don't name it `wardby`: Claude Code withholds a plugin's own tools while an MCP server has the plugin's name, so Claude loses `wardby_choose_server` and `wardby_sync_settings`, and one toast at start says to rename it. A server named `wardby` still works for the pane and sync, last in the order above. To rename it, run `claude mcp remove wardby`, add it again as `wardby-mcp`, and run `wardby claude-plugin install` again for its allow rules.

When the pane's server isn't connected and others are, the pane says "Other Wardby servers are connected: … Ask Claude to choose your Wardby server, or press s".

The full guide is [Claude Code plugin](../docs/claude-code-plugin.md#choose-the-server).
