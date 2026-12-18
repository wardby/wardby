---
id: errors/coding-proxy-refused
title: A coding run failed because the coding proxy refused its request
summary: The run failed with coding_failure_proxy_refused because the coding proxy refused one of its model requests, for example a tool it does not allow.
audience: operator
tags: [error, coding-agents, coding proxy, coding_failure_proxy_refused, tools_not_allowed, claude-code]
appliesTo: ">=0.10.2"
---

# A coding run failed because the coding proxy refused its request

## What happened

The run's error starts with `coding_failure_proxy_refused`, followed by a
diagnostic id. Every model request of a coding run goes through the coding
proxy, which allows only the request shapes Wardby expects: its own tools, the
agent's attached MCP tools, and the features the run's model supports. The proxy
refused one of this run's requests, and the coding agent stopped.

The control plane's log has one `coding.proxy_refused` line for the run with the
proxy's code, for example `tools_not_allowed` (the request offered a tool the
proxy does not accept for this run) or `model_not_allowed` (a model other than
the run's). The code never includes the request itself.

`unsupported_anthropic_feature` is always followed by `__` and the name of the
check that refused the request, for example
`unsupported_anthropic_feature__thinking_type`. Only the check's name is
recorded, never a value from the request. Older proxies record the bare
`unsupported_anthropic_feature`, so match on that prefix, not the whole code,
in log queries and alerts.

## Refusal details

Names that include part of the request (`field_*` and `<role>_<type>`) are
lowercased, reduced to letters, digits and `_`, and cut to 24 characters.

| Detail                   | What the proxy refused                                                                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `field_<name>`           | A field the proxy does not know, anywhere in the request. Usually a newer Claude Code than the proxy.                                                              |
| `<role>_<type>`          | A content block type that role may not send, for example `user_image` or `assistant_server_tool_use`. An unknown type is named `other`, and so is an unknown role. |
| `message_role`           | A message whose role is not `user`, `assistant` or `system`.                                                                                                       |
| `system_message_size`    | A system message in the conversation longer than 256 KiB.                                                                                                          |
| `user_message_size`      | A plain-text user message longer than 256 KiB.                                                                                                                     |
| `text_block`             | A block that must be plain text (system prompt or tool result text) and is not.                                                                                    |
| `cache_control_type`     | A `cache_control` other than `ephemeral`.                                                                                                                          |
| `thinking_block`         | A thinking block in the history without its text or signature.                                                                                                     |
| `tool_use_id`            | A tool call in the history with a missing or over-long id.                                                                                                         |
| `tool_use_input`         | A tool call in the history whose input is not an object.                                                                                                           |
| `history_tool_use`       | A tool call in the history whose name is not one the run has and is not a well-formed tool name (letters, digits, `_` and `-`, up to 200 characters).              |
| `history_tool_denied`    | A tool call in the history to a name the proxy never accepts there.                                                                                                |
| `unpinned_tool_result`   | A call in the history to a tool the run does not have, whose result is not marked as an error. Such a call is accepted only as one that failed.                    |
| `tool_result_id`         | A tool result with a missing or over-long `tool_use_id`.                                                                                                           |
| `tool_result_size`       | A tool result whose text is longer than 256 KiB.                                                                                                                   |
| `tool_result_is_error`   | A tool result whose `is_error` is not `true` or `false`.                                                                                                           |
| `command_input`          | A `run_command` call in the history whose input is not an object.                                                                                                  |
| `command_text`           | A `run_command` call with an empty or over-long command.                                                                                                           |
| `command_timeout`        | A `run_command` call whose `timeout_ms` is not a whole number from 1 second to 2 hours.                                                                            |
| `thinking_type`          | A thinking setting other than `adaptive`, on a model whose `thinkingMode` is not `manual`.                                                                         |
| `thinking_budget`        | On a `manual` thinking model: thinking not `enabled`, or a budget below the minimum or not below `max_tokens`.                                                     |
| `thinking_display`       | In a workflow session, a `thinking.display` value the proxy does not accept.                                                                                       |
| `effort_level`           | An effort level not in the model's `efforts` list. See [Models](../models.md).                                                                                     |
| `effort_on_manual_model` | An effort setting on a model whose `thinkingMode` is `manual`.                                                                                                     |
| `context_edits`          | A `context_management` without exactly one edit.                                                                                                                   |
| `context_edit`           | A context edit other than clearing thinking while keeping all of it.                                                                                               |

## What to do

- Read the `coding.proxy_refused` line for the code.
- `tools_not_allowed` usually means the coding agent offered a tool that this
  version of Wardby's proxy does not accept for the run. Check that the control
  plane, coding proxy and worker images are the same Wardby version.
- `field_*`, `<role>_<type>`, `thinking_*`, `context_edit*` and
  `cache_control_type` usually mean the worker's Claude Code is newer than the
  proxy: check the versions match.
- `effort_level`, `effort_on_manual_model`, `thinking_type` and
  `thinking_budget` usually mean the model's `thinkingMode` or `efforts` in
  the model catalog do not match the model: fix them with `set_model`.
- The size and history details (`*_size`, `history_*`, `unpinned_tool_result`,
  `tool_*`, `command_*`) mean a conversation the proxy will not forward. Start
  a new run; if it keeps happening, report it.
- If the versions match, report the code and the agent's settings (provider,
  `claudeBareMode`, `repoSkills`, `workflow`) as a bug.

## See also

- [`coding_failure_mcp_unreachable`](coding-mcp-unreachable.md): a run whose
  MCP tools could not be reached at startup.
- [Run a Claude Code workflow script](../coding-workflows.md)
- [Repository instructions and skills](../repo-instructions-and-skills.md)
