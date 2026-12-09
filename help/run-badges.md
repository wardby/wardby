---
id: run-badges
title: Label a run with badges
summary: A native agent can label its own run with short key/value badges (for example repository your-org/your-repo) through the built-in set_run_badge tool; get_run returns them.
audience: operator
tags: [badge, badges, set_run_badge, run metadata, labels, runs, get_run]
appliesTo: ">=0.10.2"
group: Agents
---

# Label a run with badges

A **badge** is a short `key: value` label that an agent puts on its own run, so
people scanning runs can see what the run is about without opening it. For
example, a lead agent started by a Jira ticket can record which repository it
chose to work on.

Every native agent has the built-in `set_run_badge` tool. There is nothing to
attach or turn on. Ask for it in the agent's system prompt, for example:

> After you choose the repository, call set_run_badge with key `repository` and
> the repository's `owner/name` as the value.

## Rules

- **Key:** 1 to 40 characters of lowercase letters, digits, `_`, `.` and `-`,
  starting with a letter or digit.
- **Value:** 1 to 200 characters, on one line.
- **At most 10 badges per run.** Setting a key the run already has replaces its
  value and does not count again. An 11th key is refused with
  `run_badge_limit`.
- A run's agent can only label its own run. There is no tool to remove a badge;
  set the key again to correct it.

## Secrets are refused

A badge is shown to people, so its key and value are checked against the values
of every secret attached to the agent before it is stored. A badge holding one
is refused with `secret_in_value`, naming the secret, and nothing is stored. If
the secrets cannot be read, the tool returns `secret_check_unavailable` and
stores nothing. See [secret_in_value](errors/secret-in-value.md).

## Where badges show

The `get_run` MCP tool returns `badges` (key and value, oldest first) when the
run has any.

## Not yet supported

Coding agents (Claude Code and Codex) do not have `set_run_badge` yet. The
`list_runs` MCP tool does not return badges or filter by them.
