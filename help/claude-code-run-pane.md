---
id: claude-code-run-pane
title: See your runs in Claude Code (the wardby plugin)
summary: Install the wardby Claude Code plugin to see your runs beside the chat, grouped by pull request, with run details and Continue locally.
audience: operator
tags: [claude code, plugin, wardby plugin, wardby-runs, /wardby-runs, pane, run steps, get_run_steps, get_run_text, claude update, auto mode, wardby-stage, switch server, wardby-mcp]
appliesTo: >=0.8.0
---

# See your runs in Claude Code

The `wardby` plugin opens a pane in Claude Code that lists your wardby
runs, grouped by pull request, and shows each run's details. It uses the
Wardby MCP server your session already has (named `wardby-mcp` by default, or a
Claude Desktop connector) and only reads. To pick the server, ask Claude: see
[Choose the Wardby server](claude-code-choose-server.md).

The pane needs Claude Code 2.1.326 or later. An older release does not load the
plugin, so `/wardby-runs` does not exist and the pane never opens; `wardby
claude-plugin install` and `wardby doctor` warn "The wardby runs pane needs
Claude Code 2.1.326 or later; this is <version>". Run `claude update`, restart
Claude Code, and run `/wardby-runs` again.

Install it, allow its read-only tools for auto mode, and switch the terminal
to the fullscreen view the side pane needs, with:

```sh
npx @wardby/cli@latest claude-plugin install --allow-tools --fullscreen
```

Fullscreen applies to every Claude Code session; leave it out if you use only
the desktop app. Without the flags, install asks about each.

Add `--server-url https://<your wardby host>/mcp` if Claude Code has no MCP
server named `wardby-mcp` yet. Don't name it `wardby`, the plugin's own name:
Claude Code then withholds the plugin's tools from Claude. A server already
named `wardby` keeps working while no `wardby-mcp` is connected; rename it and
run install again for its allow rules. Or install it yourself with
`/plugin install wardby --marketplace wardby/wardby`. Then run
`/wardby-runs`.

Before version 0.13.0 the plugin was named `wardby-runs`. Claude Code moves
its settings and options to the new name, but not the install: run
`claude plugin install wardby@<marketplace>` again at the scope you used, or
`wardby claude-plugin install`, which also removes a copy left under the old
name. Managed settings keyed to `wardby-runs@<marketplace>` need changing by
hand, and a server picked with `/wardby-runs server` needs picking again. See
[Upgrading from `wardby-runs`](../docs/claude-code-plugin.md#upgrading-from-wardby-runs).

If the pane says auto mode refused a call, allow `mcp__wardby-mcp__list_runs`,
`mcp__wardby-mcp__list_agents`, `mcp__wardby-mcp__get_run`,
`mcp__wardby-mcp__get_run_transcript`, `mcp__wardby-mcp__get_run_steps`,
`mcp__wardby-mcp__get_run_text`, `mcp__wardby-mcp__list_agent_links`,
`mcp__wardby-mcp__get_agent`, `mcp__wardby-mcp__list_subagents` and
`mcp__wardby-mcp__list_repositories` in `/permissions`. Run `wardby claude-plugin install` again to add a rule a newer
pane needs.

To choose between several wardby servers (for example `wardby-mcp` and
`wardby-stage`), press the server's button in the pane's header (in the terminal,
`s` for the next one) or run `/wardby-runs server wardby-stage` (a server's name,
the name Claude gave it, or its short id), or ask Claude to choose it;
`/wardby-runs server` lists them with their full ids, and the command that makes
the current one every folder's default (`claude plugin configure`). The
header shows the servers only when there is more than one, by the names Claude
gave them (`wardby-staging (8db9c29f)`). The choice is remembered per folder
(a folder with none uses the `server` option, the only Wardby server connected,
`wardby-mcp` or `wardby`),
and the pane never switches by itself: a server that can't be reached stays
selected with its error. When it isn't connected and others are, the pane adds
"Other Wardby servers are connected: … Ask Claude to choose your Wardby server,
or press s". Switching is refused while **Continue locally** runs, and never
moves Markdown sync. Allow the pane's tools for each server:
`npx @wardby/cli@latest claude-plugin install --server-name wardby-stage --allow-tools`.

The filter box first narrows the runs the pane holds: those still running and
those from the last 24 hours, matched by agent, status, trigger or task. Separate
terms with commas to match any of them (`builder, reviewer`). With
Wardby 0.9.7 or later a single term also asks the server, and lists older runs whose id,
agent name, status, trigger, repository (any of the run's) or branch matches under **Older runs**,
with **Load more** for the next page. The server never searches task text,
since it can hold secret values.

In the terminal, the pane takes clicks and sits beside the chat only in Claude
Code's fullscreen view (`"tui": "fullscreen"`); otherwise use ctrl+x tab and the
keys it shows. The desktop app needs no setting.

`wardby quickstart` offers the pane when it connects Claude Code, and
`wardby doctor` and `wardby claude-plugin status` check the setup; `wardby claude-plugin
uninstall` removes the plugin and the rules install added. To continue a run
from the pane, see `resume-runs-locally`.

A coding run over several repositories shows one pull request line for each
repository it changed. **Continue locally** continues in your clone of the
default repository and lists each other repository with its branch (or, for a
read-only one, its commit) and a `git clone` line to copy.

A running run's detail shows its **Recent steps** (the last 8 tool calls and
messages: a ✓ or the exit code of a failed command, then the tool and its
command; what the model said wraps to about two lines); a finished run's shows all its
**Steps**, 200 at a time. In the list, a running or failed run shows its newest
step under its name. Against a server without `get_run_steps` the pane shows no
steps and checks again every few refreshes; with run steps off it says "Steps
are off on this server." See `run-steps`. Steps need Wardby 0.9.0 or later
on the server. From 0.9.0, a step with detail, or a longer message, has a ▸ at
its right that opens it; in the terminal, `j`/`k` also move between such steps
and `e` shows or hides one. An open command shows "$ command", its exit status
and its output, without Codex's framing lines. Detail appears only for
people with execute access to the agent (its owner included), the run's
starter and the stdio operator, on a server at the detail level. An open detail shows its last 40 lines, with a count of the
lines above them.

Each section of a run's detail is a card, coloured by its kind (a bar on the
desktop, the border in the terminal). On the desktop each card, an error and an
open step's detail have a **Copy** button that copies the full text as the
server sent it, an open step's detail included in full; in the terminal, **Copy section** (`y`) copies the open
step's detail. `get_run` sends a request, task, final answer or error longer
than 8,000 characters as its first 8,000; **Show full text** and **Copy** read
the rest with `get_run_text`. A server without `get_run_text` sends every field
whole. If auto mode refuses `get_run_text`, the pane keeps the first 8,000
characters and a toast names the rule to allow.

If the pane shows `list_runs: ... exceeds maximum allowed tokens`, the day's run
list is larger than Claude Code's MCP output limit, usually because runs started
from GitHub or Jira carry long issue text. Update the server to Wardby 0.9.2 or
later: it shortens each run's task in that list and pages it, and the pane reads
the day 25 runs at a time, so the error can't come back. Only for an older
server, set `"env": { "MAX_MCP_OUTPUT_TOKENS": "100000" }` in Claude Code's
`settings.json` and restart Claude Code.

Against a server older than 0.8.0, the pane shows a notice at the top of the
list: "This wardby server is older than 0.8.0, so the pane runs in a limited
mode: no pull-request grouping, outcomes or run steps." It still lists each
agent's latest runs. Upgrade the server to 0.8.0 or later; the notice goes away
at the pane's next check.

The **Agents** tab draws how your agents work together: a list grouped by flow,
and a Detail and Flow tab for each agent. It needs wardby 0.9.14 or later. See
[See how your agents work together](agent-flows.md).

The plugin also syncs the Markdown planning skills write in your workspace
(task folders, superpowers specs and plans) to read-only Wardby documents in
document sets. Nothing syncs until you run `/wardby-sync on` in a workspace,
which asks only which Wardby server, when several are connected: the
**Default owner** and **Default writer agent** options say who owns new sets
and which writer agent their documents get.
`/wardby-sync status` lists each file's state, `/wardby-sync settings` changes
a set's name, issue, owner and writer agent, and `/wardby-sync off` turns sync off. See
`claude-code-doc-sync` (it needs a server with document sets).

See also [Several repositories in one coding run](multi-repository-runs.md).

The full guide is [Claude Code plugin](../docs/claude-code-plugin.md).
