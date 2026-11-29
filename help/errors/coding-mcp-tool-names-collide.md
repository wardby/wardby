---
id: errors/coding-mcp-tool-names-collide
title: A Gemini CLI run failed before launch because two MCP tools would share a name
summary: The run failed with coding_failure_mcp_tool_names_collide because Gemini CLI shortens long MCP tool names and two of the agent's tools would look the same to the model; detach or rename one and trigger it again.
audience: operator
tags:
  [
    error,
    coding-agents,
    gemini-cli,
    mcp,
    attach_mcp_server,
    coding_failure_mcp_tool_names_collide,
    coding_mcp_tool_names_collide,
  ]
appliesTo: ">=0.11.0"
---

# A Gemini CLI run failed before launch because two MCP tools would share a name

## What happened

The run's error starts with `coding_failure_mcp_tool_names_collide`, followed by a diagnostic id.
Gemini CLI shows each MCP tool to the model as `mcp_wardby_mcp_<server name>__<tool name>`. A name
longer than 63 characters is cut to its first 30 and last 30 characters, joined by `...`. Two of
the agent's tools had names that come out the same after that cut, so a call could reach either
tool. Wardby failed the run instead of guessing. Nothing was launched and nothing was spent.

The run's error holds only the code and the diagnostic id. The control plane log has the tool names
at `warn`, under the same diagnostic id, with the internal code `coding_mcp_tool_names_collide`.

## What to do

1. Find the two tools: `get_agent`, then `get_mcp_server` for each attached server. Compare the full
   names `<server name>__<tool name>` longer than 48 characters that share their first 15 and last
   30 characters.
2. Take one of them off the agent's allowed list with `attach_mcp_server` (re-attaching replaces the
   list), or attach the server under a shorter name, then trigger the agent again.

Codex and Claude Code agents are not affected: they never shorten tool names.

See [Gemini CLI coding agents](../gemini-cli-agents.md).
