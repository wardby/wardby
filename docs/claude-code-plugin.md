# Claude Code plugin: the wardby runs pane and Markdown sync

From Wardby 0.8.0, the `wardby` Claude Code plugin shows your wardby agent
runs in a pane beside the chat. It lists runs grouped by pull request, shows a
run's request, outcomes, services, errors and final answer, and can continue a
finished Claude Code run in your own terminal.

The plugin also syncs the Markdown that planning skills write in your workspace
(task folders under `.agents/artifacts` and `.scratch`, superpowers' specs and
plans under `docs/superpowers`) to read-only Wardby documents, one document set
per task or per session, so people can read and review them in Wardby. Nothing
syncs until you run `/wardby-sync on` in a workspace. See
[Sync Markdown to Wardby](#sync-markdown-to-wardby).

The plugin lives in this repository under `plugins/claude-code/`, and the
repository is its marketplace (`.claude-plugin/marketplace.json`). It talks only
to the wardby MCP server your Claude Code session already has, through
`list_runs`, `list_agents`, `get_run`, `get_run_steps`, `get_run_text`,
`get_run_transcript`, `list_agent_links` and `get_agent`, so it shows exactly what those tools show you and needs no
token of its own.

Against a server older than 0.8.0, which can't list runs across agents, the pane
lists each agent's latest runs one agent at a time and shows a notice at the top
of the list: it runs in a limited mode, with no pull-request grouping, outcomes
or run steps. The notice goes away once the server is upgraded to 0.8.0 or
later; the pane checks again every few refreshes.

## Install

The pane needs Claude Code 2.1.326 or later (`claude --version`; update with
`claude update`). See [The pane opens nothing](#the-pane-opens-nothing).
Markdown sync needs 2.1.333 or later (see
[What sync needs](#what-sync-needs)).

### With the wardby CLI

```sh
npx @wardby/cli@latest claude-plugin install --allow-tools --fullscreen
```

This installs the plugin from `wardby/wardby`, allows the pane's read-only
tools for auto mode (see [Permissions](#permissions)), and switches Claude
Code's terminal to its fullscreen view, which the side pane and clicking need
(see [Terminal](#in-the-terminal)). Fullscreen applies to every Claude Code
session; leave out `--fullscreen` if you use only the desktop app or want to
keep the classic view. Without either flag, install asks about each. Options:

| Option                 | What it does                                                                                                                                                |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--server-url <url>`   | Registers the wardby MCP server at this `https` URL (for example `https://wardby.example.com/mcp`) when Claude Code has none named `wardby-mcp`             |
| `--server-name <name>` | The MCP server the pane uses, as `/mcp` lists it (default `wardby-mcp`); the allow rules it adds follow the name, for example `mcp__wardby-prod__list_runs` |
| `--marketplace <src>`  | Installs from another marketplace: an operator's own repository (`your-org/claude-plugins`) or a local folder                                               |
| `--allow-tools`        | Allows the pane's read-only tools without asking; `--no-allow-tools` leaves permission rules alone                                                          |
| `--fullscreen`         | Also switches Claude Code's terminal to its fullscreen view (see [Terminal](#in-the-terminal)); it applies to every session                                 |
| `--yes`                | Answers yes to every question                                                                                                                               |

`wardby quickstart` offers the same install once it has connected Claude Code
(`--claude-plugin` installs it without asking, `--no-claude-plugin` skips it),
and `wardby doctor` lists the plugin, the MCP server and the allow rules
alongside its other checks, without failing when the optional pane is missing.

Install also turns the plugin on if Claude Code installed it turned off, which
some versions do; a plugin that is installed but off never loads.
`wardby claude-plugin status` reports whether the plugin is installed and on
(an installed copy that is off fails the check, with the command that turns it
on), and whether the MCP server and the allow rules are in place.

`wardby claude-plugin uninstall` removes the plugin and only the settings
install added: the rules it added and the fullscreen view if it switched it
on. It leaves the MCP server in place.

The CLI writes to the settings file of the Claude Code it finds:
`$CLAUDE_CONFIG_DIR/settings.json`, else `~/.claude/settings.json`. It refuses a
settings file that isn't valid JSON instead of overwriting it.

### In Claude Code

At the prompt of a terminal session:

```
/plugin install wardby --marketplace wardby/wardby
```

In the desktop app, where `/plugin` doesn't run: click **+** next to the prompt
box, then **Plugins**, **Add marketplace** with `wardby/wardby`, then **Add
plugin**. A plugin installed from a terminal at user scope also loads in the
desktop app's local Code sessions that read the same Claude Code configuration.

Open the pane with `/wardby-runs`; `/wardby-runs close` closes it and
`/wardby-runs clear` clears its filters.

### Upgrading from `wardby-runs`

Before version 0.13.0 the plugin was named `wardby-runs`. Its commands keep
their names. The marketplace maps the old name to `wardby`, and Claude Code
moves the plugin's `enabledPlugins` and `pluginConfigs` entries to
`wardby@<marketplace>` in user, project and local settings, so your options
carry over. It does not carry over the install itself: once Claude Code sees
the rename, `claude plugin list` no longer shows the plugin. Install it again
wherever you had it, at the same scope (for a local-scope install, in each
project):

```sh
claude plugin install wardby@<marketplace> --scope <user|project|local>
```

Or run `wardby claude-plugin install` (user scope). It also removes a copy
still installed under the old name; `status` and `doctor` show a `!` line for
one.

Claude Code can't rewrite managed settings: change any `wardby-runs@<marketplace>`
keys in their `enabledPlugins` and `pluginConfigs` to `wardby@<marketplace>`.

The plugin keeps its own data under the plugin id, so that data starts empty:
pick a server again with `/wardby-runs server` if you had picked one, and
Markdown sync creates a new document set, once, for a folder it had already
synced.

### Options

Set them in Claude Code's plugin settings (`/plugin`, then the plugin's
options), or preset them for your users (see
[Add it to your own marketplace](#add-it-to-your-own-marketplace)):

| Option                                                         | Default                                                      | What it does                                                                                                                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **wardby MCP server** (`server`)                               | `wardby-mcp`                                                 | The Wardby server a folder uses until you pick one there, as `/mcp` lists it (a Claude Desktop connector by its id). See [Choose the server](#choose-the-server)              |
| **Refresh while a run is active** (`pollSeconds`)              | `10`                                                         | How often the pane asks for runs while one is pending or running                                                                                                              |
| **Refresh when nothing is active** (`idleSeconds`)             | `60`                                                         | How often the pane asks for runs otherwise                                                                                                                                    |
| **Markdown sync roots** (`syncRoots`)                          | `.agents/artifacts, .scratch, docs/superpowers (by session)` | The workspace folders whose Markdown syncs to Wardby, comma-separated; `(by session)` groups a folder's files by session. Empty turns sync off. See [Sync roots](#sync-roots) |
| **Markdown sync: default owner** (`defaultOwner`)              | empty                                                        | The name of a team that owns new document sets, as Wardby lists it. Empty: you. See [Owner and writer agent](#owner-and-writer-agent-of-new-sets)                             |
| **Markdown sync: default writer agent** (`defaultWriterAgent`) | empty                                                        | The name of a writer agent for the documents of new sets, so `@agent` works in a comment on them. Empty: none                                                                 |

### The MCP server

The pane and Markdown sync talk to a Wardby MCP server in the session. Install
registers one named `wardby-mcp` with `--server-url`, or add it yourself:

```sh
claude mcp add --transport http --scope user wardby-mcp https://wardby.example.com/mcp
```

then sign in with `/mcp`. `wardby quickstart` registers a local one under the same
name. A server added through the Claude apps' **Connectors** settings works too:
Claude Code lists it by its connector id (for example `8db9c29f-…`), not by the
name you gave it, so let Claude choose it for you (see
[Choose the server](#choose-the-server)) rather than typing the id.

Don't name the server `wardby`. Claude Code withholds a plugin's own tools while
an MCP server has the plugin's name, so Claude would lose
`wardby_choose_server` and `wardby_sync_settings`, and the plugin says so in a
toast at start. A server named `wardby` (the earlier default name) still works
for the pane and sync (see [Choose the server](#choose-the-server) for when it
is used). To rename it, remove it
(`claude mcp remove wardby`) and add it again as `wardby-mcp`, then run
`wardby claude-plugin install` again so the allow rules follow the new name.

With any other name, set the plugin's **wardby MCP server** option to it, and
install with `--server-name <name>` so the allow rules match it.

### Choose the server

Each folder (each worktree) has its own Wardby server: the pane uses it there,
and `/wardby-sync on` offers it first for the workspace's new document sets. A
folder where you haven't picked one uses, in this order:

1. the **wardby MCP server** option, when you set it to anything but `wardby-mcp`;
2. the only Wardby server connected, when there is exactly one (so a single
   Claude Desktop connector needs no setup);
3. a server named `wardby-mcp`;
4. a server named `wardby`, the earlier default name.

A Wardby server here is one with `list_runs`, `list_agents` and `get_run`.

To pick a folder's server, ask Claude, for example "Set up Wardby to use my
staging connector", or switch in the pane (see
[More than one server](#more-than-one-server)). Claude does it with the
`wardby_choose_server` tool. Its arguments are `server` (the one Claude
suggests) and `labels` (the names Claude knows servers by, such as a
connector's display name, keyed by server). The call changes nothing by itself:
it opens one question listing the Wardby servers the plugin found connected, so
Claude can't offer a server the plugin didn't find:

```text
Which Wardby server should this folder use? …
  › wardby-staging (8db9c29f) — Claude's suggestion
    wardby (1c2d4e5f)
    Keep wardby-mcp
```

Claude's suggestion comes first, then the servers Claude named, then the rest;
**Keep** leaves the folder's server as it is, and is offered only while that
server is connected (dismissing the question changes nothing either way). The
question holds four answers at most: further servers are named in the question,
and you type one (its name, the name Claude gave it, or its short id) under
**Other**. The tool needs no permission prompt of its own, and it works whether
or not Markdown sync is on.

| You                                        | What happens                                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Pick a server, or type one under **Other** | It becomes this folder's server, as a switch in the pane does. Claude is told which        |
| Pick **Keep**, or dismiss the question     | Nothing changes                                                                            |
| Type something that names no server found  | Nothing changes; Claude is told, and may ask again                                         |
| Are not there (a headless run)             | Nothing is asked; Claude gets an error and is told to ask you to use `/wardby-runs server` |

With no Wardby server connected, or only the folder's own, nothing is asked.
Nor when Claude suggests the server the folder already uses: there is nothing
to change.
After you answer, the plugin keeps the names Claude gave the servers (one entry
per server, in its plugin store), and shows them beside each short id in its
questions, the pane and `/wardby-sync status`, for example
`wardby-staging (8db9c29f)`. A connector Claude hasn't named yet shows as
`connector 8db9c29f`, and `/wardby-sync on` says how to name it. A connector you
renamed keeps its old name there until Claude names it again.

#### Make a server the default for every folder

A plugin can't change its own options, so the plugin never sets the **wardby
MCP server** option itself. Set it in `/config`, or from a shell:

```sh
echo '{"server":"8db9c29f-471d-49b4-b11a-615345b7899d"}' | claude plugin configure wardby@wardby --values-stdin
```

Use the server's full id (`/wardby-runs server` lists it) and your marketplace's
name after `@`. Then run `/reload-plugins`, or start a new session. After a
pick, Claude is given this command for the server you picked and may offer to
run it; it runs only if you approve the command. Changing the option drops the
server each folder picked, so every folder starts on the new one. It never
moves Markdown sync: each document set stays on the server it was made on.

### More than one server

With several wardby servers in Claude Code (for example `wardby` and
`wardby-stage`), the pane shows one at a time and lets you choose which:

- In the desktop app, press the server's button in the pane's header.
- In the terminal, press `s` for the next server.
- Anywhere, run `/wardby-runs server wardby-stage`: the server's name, the name
  Claude gave it, or its short id. `/wardby-runs server` alone lists the servers,
  by the names Claude gave them with their full ids, marks the current one, and
  shows the command that makes it the default for every folder.
- Ask Claude to choose it (see [Choose the server](#choose-the-server)).

The pane lists the connected servers that have `list_runs`, `list_agents` and
`get_run`, along with the folder's fallback server, and looks again
when it opens and on **Refresh**. The header shows the choice only when there is
more than one. Switching clears what the other server sent, and is refused while
**Continue locally** is importing or cloning.

The pane remembers your choice per folder, so each worktree has its own; a folder
without one uses the order in [Choose the server](#choose-the-server). A server
that connects after the session starts and becomes that fallback (the only one,
or `wardby-mcp`) is taken up when the pane looks again, unless the folder has a
choice. Changing the option drops the choices made under the old value. The pane never changes server by itself: when the chosen
one can't be reached, it stays selected and shows the error. When that server
isn't connected and others are, a line under the error names them and says
"Ask Claude to choose your Wardby server, or press s" (in the desktop app: "or
pick one under Server").

Switching the pane never moves Markdown sync: each document set keeps syncing
with the server it was made on.

Each server needs its own allow rules for auto mode. Run the install once per
server; it keeps the rules already there:

```sh
npx @wardby/cli@latest claude-plugin install --server-name wardby-stage --allow-tools
```

## Permissions

The pane reads only, with the caller's own access:

| Pane feature             | MCP tool                              | Scope         | What you see                                                                   |
| ------------------------ | ------------------------------------- | ------------- | ------------------------------------------------------------------------------ |
| Run list                 | `list_runs`                           | `agents:read` | All runs of agents you own, and the runs you started on agents shared with you |
| Agent names, budgets     | `list_agents`                         | `agents:read` | Agents you can see (the pane asks for `summary: true`)                         |
| Run detail               | `get_run`                             | `agents:read` | Runs you started, or of agents you own                                         |
| Recent steps, Steps      | `get_run_steps`                       | `agents:read` | Same as `get_run`                                                              |
| Show full text, Copy     | `get_run_text`                        | `agents:read` | Same as `get_run`                                                              |
| Continue locally         | `get_run_transcript`                  | `agents:read` | Same as `get_run`                                                              |
| Agents tab, flows        | `list_agent_links`                    | `agents:read` | Agents you can read, how they link and start (0.9.14 or later)                 |
| Agents tab, Detail       | `get_agent`                           | `agents:read` | An agent you can read                                                          |
| Agents tab, older server | `list_subagents`, `list_repositories` | `agents:read` | Each agent's sub-agents and repositories, before 0.9.14                        |

Under Claude Code's auto mode, a plugin's MCP calls go through the same safety
check as any other, and calls the pane makes on its own timer are refused
unless allowed. Allow these in `/permissions` (or let `wardby claude-plugin
install` add them): `mcp__wardby-mcp__list_runs`, `mcp__wardby-mcp__list_agents`,
`mcp__wardby-mcp__get_run`, `mcp__wardby-mcp__get_run_transcript`,
`mcp__wardby-mcp__get_run_steps`, `mcp__wardby-mcp__get_run_text`,
`mcp__wardby-mcp__list_agent_links`, `mcp__wardby-mcp__get_agent`,
`mcp__wardby-mcp__list_subagents` and `mcp__wardby-mcp__list_repositories` (the last
two only for the Agents tab on a server older than 0.9.14). The pane never
calls `stop_run` or any other tool that changes something. When a call is
refused, the pane says which rules to add.

Plugins are not sandboxed: they run as you. **Continue locally** runs
`npx @wardby/cli@latest resume - --print` in the folder you give it, passing the
transcript's download link on standard input; the link is never drawn, stored
or logged. The import writes only under `~/.wardby/` and the new worktree.
When that folder does not exist, the pane checks the folders beside it and
beside the session's folder for a clone of the repository (by its git remote)
and offers each as **Use**. When the run's pull request link names the host
(GitHub, GitHub Enterprise, Bitbucket Cloud), it also offers **Clone**, which runs
`git clone -- https://<host>/<owner>/<repo>.git <folder>` with your own git
credentials (no password prompt; a clone that needs one fails with git's
error), then continues there. After an import, the pane shows the commands the import
printed for removing it later (**Copy cleanup**): `git -C <clone> worktree remove` for the
worktree it created and `rm -r` for its folder under `~/.wardby/sessions/`. The
pane runs neither.

A coding run over several repositories continues in your clone of its default
repository only: a resumed session maps just `/workspace`. The pane lists each
other repository of the run with its branch (or, for a read-only one, its
commit) and a `git clone` line to copy.

## Agents tab

The **Agents** tab shows how your agents work together. The list is grouped by
flow (agents that hand work to each other through sub-agents, pull request
review, fix rounds, after-merge runs or Jira ticket statuses), with agents that share a repository
or budget group but no trigger shown separately as related. Pick an agent for
its **Detail** tab (settings, entry points, notes) and its **Flow** tab (the
map of what it receives from and hands to). In the terminal the Flow tab is a
tree: j and k move between its agents and o opens one. On the desktop, the
buttons under the map open an agent. A Jira status that starts an agent is a
pill on the map ("status: Plan review"); a status only a person sets, such as
an approval column, is drawn in gold as "<status> · person". Under either come the flow's recent run
chains and the agents that look related but have no link.

**Open larger** on the desktop (w in the terminal) opens the flow's map in your
browser at full size, with its agents and recent runs. The pane writes the page
to a `wardby-flows` folder in your temporary folder and opens it with `open`
(macOS), `xdg-open` (Linux) or `start` (Windows); if no browser starts, a
message gives the file's path. The page is a snapshot: press the button again
for fresh numbers.

The tab needs wardby 0.9.14 or later, which adds `list_agent_links`. On an older
server it lists your agents with `list_agents` and reads each one's sub-agents
and repositories with `list_subagents` and `list_repositories`, for up to 30
agents; with more it
shows "Drawing flows needs wardby 0.9.14 or later." See the [agent-flows](../help/agent-flows.md) help
article for how links are worked out.

## Using the pane

- **Ledger** (desktop): runs grouped by pull request (or Jira issue), each group
  one row with its state and total cost, folded once every run in it finished.
  A pull request with one run is one line. Runs that touch no pull request are
  under **Other**. The newest run comes first: groups (Other too) are ordered by
  their newest run, and so are the runs in a group. Each line names its step (opened, review, fix 1, …), with
  sub-agent runs under their lead, and shows the run's status as a coloured
  pill, its spend as "$x of $y", what started it, its task and how long it
  ran, over a thin budget bar.
- **Strips** (desktop): one card per pull request, its steps drawn as a row of
  dots; click a step's name to see it.
- **Filters**: show all, active, failed or finished runs, or type to match an
  agent, status, trigger or task. Commas separate terms that each match
  (`builder, reviewer`); **Open in Runs →** on a Flow tab fills in the flow's
  agents this way.
- **Run detail**: a header with the run's status, short id, repository, model,
  duration and budget bar, then a card each for what started the run (with its
  request), what it produced, the run tree, services (ready, starting or
  failed), steps, the final answer and **Continue locally** for finished Claude
  Code runs with `sessionResume` on (see [Resume Claude Code runs locally](coding-agent-setup.md#resume-a-run-locally)).
  Each kind of card has its own colour, the same on every run: a thin bar
  along its top on the desktop, its rounded border in the terminal.
  The request and final answer show about three lines, as markdown, then how
  many more; **Show full text** shows all of it. `get_run` sends a field longer
  than 8,000 characters (a request, task, final answer or error) as its first
  8,000; **Show full text** reads the rest with `get_run_text`, a piece at a
  time. The pull request link and the other actions sit at the bottom.
- **Copy**: on the desktop, each card (and an error, and an open step's detail)
  has a **Copy** button that copies its full text as the server sent it,
  reading the rest of a long request, task, final answer or error first. In the
  terminal, **Copy section** (`y`) copies the open step's detail; **Copy run
  id** is on both.
- **Recent steps** (a running run's detail): its last 8 steps, refreshed with
  the run. A tool step is one row: its result at the left (✓ when it passed,
  the exit code of a failed command, or ! for an error), then the tool and its
  command or file; on the desktop a long command is cut with "…". What the
  model said wraps to about two lines.
- **Steps** (a finished run's detail): every recorded step, 200 at a time;
  **More steps** loads the next 200.
- **Step detail**: From 0.9.0, a step with detail, or a longer message, has a
  ▸ at its right that opens it (▾ closes it); in the terminal, `j`/`k` also
  move between such steps and `e` shows or hides one. One step is open at a
  time. An open command shows "$ command", its exit status and its output;
  Codex's framing lines (chunk id, wall time, token count) are left out, and
  **Copy** still copies the detail exactly as stored. Detail appears only for
  people with execute access to the agent (its owner included), the run's
  starter and the stdio operator, on a server at the detail level. An open detail shows its last 40 lines, with a
  count of the lines above them.
- **Last step**: in the list, a running or failed run shows its newest step
  under the agent's name.

Steps come from the server's run steps (see
[Run steps](debugging-agent-runs.md#run-steps)): they need a server that has
`get_run_steps` and records steps (Wardby 0.9.0 or later). Against an older
server the pane shows no steps and checks again every few refreshes. When the
server has steps off (`WARDBY_RUN_STEPS=off`) the detail says "Steps are off on
this server." A run with no recorded steps shows none. If you installed the pane
before run steps, run `wardby claude-plugin install` again (or allow
`mcp__wardby-mcp__get_run_steps` in `/permissions`): under auto mode the pane
otherwise shows which rule to add in place of the steps. `wardby claude-plugin
status` and `wardby doctor` name the missing rule.

Against a server without `get_run_text`, every field arrives whole, so there is
nothing to read. If auto mode refuses `get_run_text`, the pane keeps the first
8,000 characters it has and a toast names the rule to allow; run `wardby
claude-plugin install --allow-tools` again to add it.

The pane refreshes every 10 seconds while a run is active and every 60 seconds
otherwise (the plugin's **pollSeconds** and **idleSeconds** options), asks only
for what changed since its last refresh, backs off when the server fails, and
polls only while it is open.

### In the terminal

Claude Code's classic terminal view draws a plugin pane as a band above the
prompt and doesn't pass mouse clicks to plugins: use the keyboard (ctrl+x tab
focuses the pane, then `1`–`9` open a run, `r` refreshes, `b` goes back, `m`
shows full text, `y` copies an open step's detail, `x` or Escape closes). In the fullscreen view the pane is a side bar beside the chat
and takes clicks. Turn it on with `"tui": "fullscreen"` in your Claude Code
settings (or `--fullscreen` above, or `CLAUDE_CODE_NO_FLICKER=1`), then restart
Claude Code. The desktop app needs none of this.

## Sync Markdown to Wardby

Planning skills write their work as Markdown in the workspace: a task folder of
research, requirements and designs, or a spec and a plan. The plugin publishes
each of those files to a read-only Wardby document, grouped into
[document sets](../help/document-sets.md), so people can read, comment on and
review them in Wardby while Claude keeps writing the files. Wardby leads: when
someone changes a document in Wardby, the change comes back into the file.

### Turn sync on and off

Nothing syncs until you turn sync on in a workspace. A workspace is one checkout
or worktree: two worktrees of one repository are two workspaces. It is the
session's project root as it is now: when the session moves to another folder
after it starts (the desktop app opening the folder you chose, `/cd`, or a move
into a worktree), sync follows it and lets go of the folder it left. Installing or
enabling the plugin publishes nothing.

| Command                                   | What it does                                                                                                                                                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/wardby-sync on`                         | Turns sync on for this workspace, to a Wardby server; asks which when several are connected. Starts the folders this session already wrote in, syncs now, and says what new sets get. Already on: syncs again |
| `/wardby-sync off`                        | Turns sync off for this workspace. Sets and documents already in Wardby stay as they are                                                                                                                      |
| `/wardby-sync status`                     | Lists each set's name, issue, owner and writer agent, then each file's state and link                                                                                                                         |
| `/wardby-sync settings`                   | Changes a set's name, issue, owner or writer agent                                                                                                                                                            |
| `/wardby-sync`, or anything else after it | Shows the four forms and whether sync is on in this workspace. Changes nothing, so a mistyped command never publishes                                                                                         |

Once on, sync stays on for every session in the workspace, across restarts,
until someone runs `/wardby-sync off`. Sessions already running pick up another
session's `on` or `off` within about 5 seconds. Only you can run the command:
Claude can't run a plugin's slash command.

**A task folder starts when a session writes Markdown in it** while the
workspace is on: Claude's `Write`, `Edit` or `NotebookEdit` of a `.md` file
there, or a `Bash` command that creates or changes one (`cp`, a script,
`git checkout`). From then on the whole folder syncs as one set, including the
files that were there before.

```text
~/repo/.claude/worktrees/feat-x/        /wardby-sync on run here: on
└── .agents/artifacts/
    ├── feat-x/       Claude writes 04-prd.md: starts; all its .md files sync
    └── old-spike/    checked out from git, never written: not synced
~/repo/  (main checkout)                never turned on: nothing syncs
```

A folder no session wrote in is never published; `/wardby-sync status` lists it
on one line:

```text
`.agents/artifacts/old-spike/` not synced: no session wrote in this folder (3 files)
```

In a by-session root, each file is claimed by the session that writes it (see
[By session](#by-session-one-set-per-claude-session)), and only while the
workspace is on.

- **While sync is off,** Claude is told once per session, at its first write
  under a sync root, that sync is off and that only you can turn it on. There is
  no toast. When you run `/wardby-sync on` in that same session, the folders
  Claude wrote in while off start too, and its by-session files are claimed. A
  file Claude made with `Bash` while off (a `cp`, a script) waits for the next
  write in its folder.
- **Folders that synced before** (they already have documents) resume once the
  workspace is on: edits go out, and Wardby's edits come back. While off, they
  are left as they are.
- **The setting is per machine,** kept in Claude Code's plugin store with the
  sync's map of files to documents. When a worktree's folder is deleted, its
  setting is dropped at the next session start. A worktree removed and made
  again at the same path before any session starts keeps the old setting.

### What sync needs

- **Claude Code 2.1.333 or later.** Sync keeps its map of files to documents in
  Claude Code's plugin store, and needs the versioned store added in 2.1.333. On
  an older release sync turns itself off with one toast, "Markdown sync needs a
  newer Claude Code: run `claude update`, then restart Claude Code.", and the
  runs pane keeps working (it needs 2.1.326).
- **A wardby server with document sets** (the `add_to_set` tool). Against an
  older server sync stays off and one toast says "Markdown sync needs a wardby
  server with document sets (the add_to_set tool)." A server that connects a few
  seconds after the session starts, as a connector often does, is fine: sync
  waits for it. Which server is described in
  [Each set stays on its server](#each-set-stays-on-its-server).
- **A session that is shown somewhere.** Sync runs in a Claude Code session that
  a terminal, the desktop app, an IDE or Remote Control shows. A `claude -p` run
  or a plain Agent SDK run never syncs by itself; see
  [Several sessions in one workspace](#several-sessions-in-one-workspace).
- **Write access to documents** for the account the MCP server signs in as
  (`documents:write`). Documents and sets are created as that account's own.

The sync calls `create_document`, `publish_version`, `get_document`,
`list_documents`, `add_to_set`, `remove_from_set`, `archive_document`,
`attach_issue`, `detach_issue`, `link_document` and `transfer_resource`, and
`whoami`, `list_teams` and `list_agents` for the defaults and the settings
questions. It sends a file's text only to those tools on
your own server, and never shows file or document text in a toast, a notice or
`/wardby-sync`: they name paths, titles, version numbers, error codes and links.
Under auto mode its calls pass the same safety check as the pane's (see
[Permissions](#permissions)), and `wardby claude-plugin install --allow-tools`
adds rules only for the pane's read-only tools. If auto mode refuses a sync
call, one toast per session names the tools to allow, Claude is told the file
was not synced (`refused_by_auto_mode`), and `/wardby-sync status` shows the file as
"changed, not synced yet (last try: refused_by_auto_mode)". Allow the tools in
`/permissions`; the files sync on their next save.

### Each set stays on its server

Sync is on _to_ a server. `/wardby-sync on` records the workspace's server: the
folder's server (see [Choose the server](#choose-the-server)), or, when several
Wardby servers are connected, the one you pick in its question (the folder's
server first). New sets in the workspace go to that server, and each set records
it: all its documents stay on that server for good. Changing the folder's server
or the option, switching the runs pane, or another workspace's choice never
moves a set. To sync a workspace's new sets elsewhere, run
`/wardby-sync off`, then `/wardby-sync on` and pick the other server; sets
already made stay where they are.

A workspace turned on by an earlier version of the plugin takes the folder's
server, once, and records it; its sets take the workspace's server at their
next sync.

A task folder Claude wrote in while sync was off may have recorded a server
before any set or document was made in it. Until its first document is
created, such a folder follows the workspace's server, so turning sync on
sends it where the workspace's new sets go.

When a set's server isn't connected, its files wait and sync once it is; other
sets sync as usual. Claude is told once per session, with the other Wardby
servers connected, in the runs pane's words: "Ask Claude to choose your Wardby
server". `/wardby-sync status` shows the workspace's server in its "Defaults for new
sets" line and, on the settings line of a set on another server, that set's
server.

### Sync roots

The **Markdown sync roots** option (`syncRoots`) lists the folders that sync,
relative to the workspace (the folder the session opened), separated by commas.
The default is:

```text
.agents/artifacts, .scratch, docs/superpowers (by session)
```

| Entry                                                                                                     | Means                                                                                           |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `.agents/artifacts`                                                                                       | A root grouped **by task folder**: each folder directly inside it is one task, with its own set |
| `docs/superpowers (by session)`                                                                           | A root grouped **by session**: the files one Claude session writes there share one set          |
| Empty                                                                                                     | Sync is off, with no toast                                                                      |
| An absolute path, a path with `..`, the workspace itself (`.`), a folder inside another root, or a repeat | That entry is skipped with a toast; the others apply                                            |
| More than 10 entries                                                                                      | The first 10 apply, with a toast                                                                |

A root that doesn't exist yet is fine: nothing happens until a skill creates
it. Removing a root from the list stops syncing it and leaves its documents as
they are; adding it back resumes them. A root switched between the two
groupings starts over, with new documents.

### Which files sync, and their titles

Every `.md` file (the extension is case-sensitive) at most 4 folders below its
task folder, or below a by-session root, syncs. Its document's title is its path
inside the task folder or root, without `.md`:

| File                                                       | Set                    | Title                            |
| ---------------------------------------------------------- | ---------------------- | -------------------------------- |
| `.agents/artifacts/fix-PROJ-123-login/04-prd.md`           | `fix-PROJ-123-login`'s | `04-prd`                         |
| `.agents/artifacts/fix-PROJ-123-login/probe/README.md`     | `fix-PROJ-123-login`'s | `probe/README`                   |
| `.scratch/export/issues/01-csv.md`                         | `export`'s             | `issues/01-csv`                  |
| `docs/superpowers/specs/2026-01-15-export-design.md`       | the writing session's  | `specs/2026-01-15-export-design` |
| `.agents/artifacts/notes.md`, directly in a by-folder root | none                   | not synced: no task folder       |

- **Skipped:** names starting with `.` (files and folders), symbolic links, `node_modules`, files that
  aren't `.md`, and files more than 4 folders deep.
- **Titles** are set when the document is created. A title over 200 characters
  keeps its end: `…` and the last part of the path, which holds the file's name.
- Every document is created **read only** (see
  [Read-only documents](../help/read-only-documents.md)): people comment and
  review on the page; they turn on editing with **Make editable** when they want
  to change the text themselves.

### By task folder: one set per folder

In a by-folder root, each task folder's files go to one set. The set's name and
ticket come from the folder's files (see
[A new set's name and issue](#a-new-sets-name-and-issue)), never from the
folder's name, and change with `/wardby-sync settings`.

- **A renamed task folder keeps its set,** its name, its ticket and its
  documents: nothing moves in Wardby.
- **A folder's `.wardby.yml` is no longer read.** A folder that still has one
  gets one toast saying so; change its set name or issue with
  `/wardby-sync settings` instead.
- **A set name that is taken** by another of your sets that this workspace
  didn't make (a set you made by hand, or one from another machine or
  repository) is not joined: the folder's set becomes `<name> (2)` (up to
  `(9)`), with a toast. Two task folders in one workspace with the same chosen
  name share one set. Set names are cut to 100 characters.

### A new set's name and issue

When a set is about to be made, one request to a small model (Claude Haiku,
through the session's own model access) reads the set's files and suggests a
name that says what the work is, and the issue the files name as the goal.

- **What it reads.** The first 4,000 characters of each Markdown file in the
  folder (or the session's files), 16,000 in all, in path order, sent as data
  inside a wrapper the model is told to treat as quoted text, never as
  instructions. Nothing from the reply is logged or shown beyond the name and
  the issue it is read into.
- **The issue needs evidence.** It is kept only when the reply quotes a line
  that appears word for word in one of those files and holds the issue's key
  (a Jira key such as `PROJ-123`, or `github:owner/repo#1`). Otherwise the set
  goes on no issue.
- **The name** is one line of 1 to 100 characters; quotes are stripped.
- **No answer, no change of plan.** A model that doesn't answer in 15 seconds,
  or answers something unusable, gives no suggestion: the set is named by its
  first file's first heading (else the file's name) and goes on no issue.
- **It is asked once.** The suggestion is stored as the folder's choice, so
  later files and edits don't move the set; `/wardby-sync settings` offers a
  fresh suggestion when you ask for a new name or issue. A set made by an
  earlier version keeps the name and issue it has.

### Owner and writer agent of new sets

`/wardby-sync on` asks nothing about them. The two plugin options say what **new sets** get
(a set already made keeps its own):

- **Markdown sync: default owner** (`defaultOwner`): a team you belong to, by
  the name Wardby lists. Empty: you.
- **Markdown sync: default writer agent** (`defaultWriterAgent`): a writer agent
  you can run, by name: a native agent whose document tools are set to write.
  Empty: none. Comments on a document reach its writer agent with `@agent`, so a
  document with none has no agent to answer them.

`/wardby-sync on` answers `Markdown sync is on. New sets: owner PAY team, writer
agent pay-doc-writer.` and `/wardby-sync status` repeats the defaults. A name
Wardby doesn't list for you, or that its owner can't run, is told once per
session ("Default owner "…" isn't a team you can use, so set "…" is yours.
Change it in /config (wardby)."), and the set is made without it. The plugin
asks Wardby only for what an option needs, and keeps only each agent's id, name
and owner: an agent's system prompt never reaches a toast, a question, a notice
or the plugin store.

- **A set has one writer agent.** Every document in it is made with it, and a
  document added later joins with the set's, not with the default as it is
  then. When Wardby refuses the agent for one more document
  (`document_agent_unavailable`), the document is made without it, with one
  toast.
- **Each new set is announced** with one toast: its folder, name, issue, owner
  and writer agent, and how to change them.

### Change a set's settings

`/wardby-sync settings` changes a set's name, issue, owner or writer agent. With
one set, the first question names it, as in `Set "Payment retry budget" is on
PAY-123, owned by PAY team, writer agent pay-doc-writer. Change what?`, and
offers **Name**, **Issue**, **Owner** and **Writer agent**. With several sets it
asks which first: the four whose files changed last are listed by set name, and
any other set is typed as a set name or folder path. The answer is the
confirmation, and Esc keeps everything. In a by-session root it changes this
session's own set. Each answer is stored as the set's choice, and the leading
session applies it with Wardby at once or at its next sync.

- **Name** offers the name the set's files suggest now when it differs from the
  current one, or a typed name. The folder's documents move to a set of the new
  name, keeping each document with its comments and history; the old set is
  deleted once empty. A set with an approved, rejected or archived document
  keeps its name, because such a document can't change sets and a rename would
  split the set: the question says so and changes nothing. The plugin asks
  Wardby whether each document is locked (`get_document`) before it renames, so
  a rename costs one call per document. When every document of the set is
  archived because its file was deleted, nothing can move: the rename is
  refused and nothing is stored, so the name only changes when it changes in
  Wardby. Put a file back in the folder, or unarchive a document, then rename.
- **Issue** detaches the old ticket and attaches the new one: **No issue**, the
  issue the files name as the goal when it isn't the current one, or a typed
  Jira key or `github:owner/repo#1`.
- **Owner** offers you and up to two of your teams (any other team of yours is
  typed), then asks "Move set … to PAY team?" with **Yes** and **No**. Yes moves
  the whole set with one `transfer_resource` call: all its documents, with
  their comments, versions, share links, issue links and review state.
  - When the set's writer agent isn't the new owner's, a second question asks
    right away which writer agent the documents should have: one the new owner
    owns, **No writer agent**, or **Keep as is**.
  - A new owner that can't run the writer agent (Wardby answers
    `document_transfer_agent_unavailable`, for example for an agent you own and
    the team doesn't) has the agent taken off every document and the move tried
    again, with one toast ("Set "…"'s writer agent was removed: PAY team can't
    run pay-doc-writer."), unless you chose another agent with the owner.
  - A team that already has a set of that name
    (`document_transfer_set_name_taken`), or an owner you can't act for
    (`document_owner_invalid`), leaves the set where it is, with one toast.
- **Writer agent** lists the set owner's writer agents first, then others you can
  run (three in all), with **No writer agent**; any other name is typed. Wardby
  links the agent to every document of the set (`link_document`, or takes it away
  for none). A document whose comment thread is being sent
  (`document_link_busy`) can't change its link just then and is linked at the
  next sync. When the documents of one set have different writer agents in
  Wardby, the question says "writer agent mixed", and choosing one links them
  all. An agent Wardby won't link (`document_agent_unavailable`) is told once
  and dropped from the choice.

#### Claude proposes changes: `wardby_sync_settings`

While sync is on, the plugin gives Claude a `wardby_sync_settings` tool with the
arguments `set`, `issue`, `owner` (`me` or a team's name), `writerAgent` (a name,
or `none`) and `path` (which folder, when there are several sets).
A call never changes anything by itself: it opens one Yes/No question, for
example `Claude proposes to rename the set of <folder> to "Retry budget". Its
documents move to a set with that name. Go ahead?`, and only Yes applies it. The
tool therefore needs no permission prompt of its own.

Claude Code refuses a plugin's tool when an MCP server in the session has the
plugin's own name, `wardby`. When your wardby server is named `wardby`, the
plugin shows one toast at start and Claude has neither `wardby_sync_settings`
nor `wardby_choose_server`; `/wardby-sync settings` and `/config` still work.
To give Claude the tools, rename the server to `wardby-mcp` (see
[The MCP server](#the-mcp-server)).

The tool changes one set. What new sets get (**Markdown sync: default owner** and
**Markdown sync: default writer agent**) is yours to set in `/config`: a plugin
can't change its own options, so a proposal of the defaults is refused with
that reason.

| The person                            | Claude is told                                                            |
| ------------------------------------- | ------------------------------------------------------------------------- |
| Answers Yes                           | What changed                                                              |
| Answers No, or dismisses the question | "The person kept the current settings."                                   |
| Types another value under Other       | The value is read as the proposed one; if it isn't one, Claude is told so |
| Is not there (a headless run)         | An error: ask the person to run `/wardby-sync settings`                   |

A proposal that can't be asked (a locked set, a path with no set, nothing to
change, an owner or writer agent Wardby doesn't list for you, or the defaults for
new sets) is refused with its reason and no question opens.

### By session: one set per Claude session

In a by-session root, such as superpowers' `docs/superpowers`, a session's
specs and plans go to one set. Its name and issue come from the session's files
the same way a task folder's do (see
[A new set's name and issue](#a-new-sets-name-and-issue)); the branch decides
nothing.

- **A file belongs to the session whose own tool call wrote it:** Claude's
  `Write`, `Edit` or `NotebookEdit` of it, or a `Bash` command that created or
  changed it. Files that were already there, or that another editor wrote, stay
  unsynced until a session's tool call writes them; `/wardby-sync status` lists them
  as not synced. While the workspace is off, nothing is claimed (see
  [Turn sync on and off](#turn-sync-on-and-off)).
- **A session never joins another session's set.** A set whose name another
  session's set holds gets `(2)`, then `(3)`, …, and Claude is told the new
  set's link.
- **A synced file edited by a later session** publishes a new version and stays
  in its set.
- A by-session set's name, issue, owner and writer agent change with
  `/wardby-sync settings`, for this session's own set.

### When files sync

Only in a workspace where sync is on (see
[Turn sync on and off](#turn-sync-on-and-off)). While it is off, none of these
triggers calls Wardby.

| Trigger                                                     | What happens                                                                                                                          |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Claude's `Write`, `Edit` or `NotebookEdit` of a synced file | It publishes right after the write, and starts its task folder if no session had written there; Claude's tool result carries the link |
| Claude's `Read` of a synced file                            | Wardby's newer version, if any, is written into the file first                                                                        |
| Any `Bash` command                                          | Files it created, changed, renamed or deleted in started folders sync after it; a new or changed `.md` starts its folder              |
| Session start                                               | Changes to started folders made while no session was open sync, and Wardby's newer versions come back, in the background              |
| `/wardby-sync on`                                           | Turns sync on if it is off, syncs every started folder now                                                                            |
| End of Claude's turn                                        | Saves waiting in a batch publish                                                                                                      |

- **Rapid saves batch.** A file's first save publishes at once; later saves
  within 15 seconds become one version, published when the 15 seconds are up or
  the turn ends.
- **Unchanged files cost nothing.** A file whose size and modification time
  match the last sync isn't read, so a `Bash` command that touches nothing under
  the roots makes no call to Wardby.
- **A hook waits at most 5 seconds.** A sync that takes longer finishes in the
  background, and Claude hears of it with its next tool call. A sync failure
  never fails Claude's tool call.
- **Edits made outside Claude** (in an editor, while Claude is idle) sync at the
  next trigger: a `Bash` command, the next session start, or `/wardby-sync on`.
- **Wardby unreachable** (no connection to the server, or an MCP connection
  that closes or times out during a call): changed files wait, and sync on a
  later trigger. After a failed call the sync waits 30 seconds before calling
  again, doubling up to 10 minutes; a new session starts without waiting. One
  toast per outage says how many files wait, and Claude is told the file was
  not synced (`unreachable`).

### Wardby leads: newer versions and conflicts

Each file remembers the Wardby version it last published or pulled. Before
publishing, the sync checks whether Wardby has a newer one.

- **Only Wardby changed:** the next `Read` of the file, session start or
  `/wardby-sync on` writes Wardby's version into the file, and Claude is told the
  text came from people, to read as data.
- **Only the file changed:** it publishes as the next version.
- **Both changed:** nothing is published. A toast says "Conflict: `<file>` and
  Wardby both changed. Claude was asked to merge.", and Claude is told to merge
  Wardby's changes into the file, keeping Wardby's side where they disagree. The
  notice gives Claude the two `get_document` calls that read Wardby's version
  and the common base, never the text itself. Once Claude saves the merged file,
  the next sync publishes it as the version after Wardby's. A conflict found in
  the background (at session start, at the end of a turn, or in another
  session's change) reaches Claude with its next tool call, or with
  `/wardby-sync status`. Until a Claude has the notice, the conflict counts as
  not yet told: a notice lost with a session that ended first is given again.
- **The server merged a concurrent edit** into a publish (someone was typing on
  the page): the merged text is written back into the file, and Claude is told
  to re-read it.
- **Wardby's text can't be written back as it is** (it holds text Wardby
  escapes for safety, such as `<untrusted`): the file is left alone and Claude
  merges by hand, as for a conflict.

If your organization requires approval for the wardby `get_document` tool,
Claude can't read Wardby's version to merge until someone approves the call.
The file stays in conflict until then.

A document that is **approved, rejected or archived** in Wardby no longer takes
versions: the file stops syncing, with a toast. Reopen or unarchive the
document in Wardby, then run `/wardby-sync on`; the file syncs again.

### Renames and deletes

- **A renamed or moved file keeps its document** (and its comments and
  history), when the rename happens in one `Bash` command (`mv`, `git mv`). The
  title stays as it was. A renamed subfolder keeps all its files' documents,
  even files edited in the same command.
- **A deleted file archives its document.** A file that comes back at the same
  path unarchives it and publishes.
- **A file moved into another task folder** moves its document to that folder's
  set. An approved, rejected or archived document can't change sets: the file
  syncs to a new document there, with a toast.
- **A deleted task folder, or a deleted root, changes nothing in Wardby.** Its
  documents stay as they are.
- A rename is only seen within one command: Claude writing the new file and
  deleting the old one in separate tool calls gives a new document and archives
  the old one.

### Links between synced files

A link in one synced file to another synced file opens the linked document in
Wardby. The file on disk keeps its relative link; only the published text
changes, to the document's page path `/d/<id>`, keeping any `#anchor`. When
Wardby's text comes back, its `/d/<id>` links to synced files become relative
paths again.

- **Counted:** inline links (`[text](04-prd.md#scope)`, `[text](<my file.md>)`,
  with or without a title) and reference definitions (`[id]: 04-prd.md`), to a
  synced `.md` file anywhere in the workspace, in any set. `../` and `%20` are
  resolved.
- **Left as written:** links in code blocks, code spans and HTML comments,
  autolinks, raw HTML links, absolute URLs, `#anchor`-only links, and links to
  files that aren't synced Markdown.
- **Two new files that link to each other** in one command both resolve: one is
  republished once after the other's document exists.
- **Dead links** (to a file that doesn't exist, isn't Markdown, or is outside
  the roots) open nothing in Wardby. Claude is told their line numbers, and
  `/wardby-sync status` lists them as `<file>:<line>` with the reason; neither shows
  the link's text.
- **Known limit:** a link written before its target file exists stays dead in
  Wardby until the linking file is saved again; syncing the target later doesn't
  republish it.
- A link to a renamed file keeps working in versions already published; the
  linking file's next publish sends the old path, which is dead, and Claude is
  told. Fix the link in the file.

### Several sessions in one workspace

Only one session per workspace talks to Wardby; the others hand their changes
over. The first session you work in to start (one in a terminal, an IDE, Remote
Control or the desktop app) takes a lease in the plugin store and renews it
every few seconds. Another session in the same workspace (a second
terminal, a session the desktop app starts beside yours, a `claude -p` run
started from Bash) records what it wrote and lets the leading session know; the
leader creates a new file's document within about a second, and batches later
saves as it does its own (15 seconds). Only the session that wrote the file
hears of it: it waits up to 5 seconds for a new file's document, and its Claude
gets the same "synced … to Wardby document" line, with the link, that the
leader's own writes get; an edit's line, or one the leader took longer for,
comes with that session's next tool call. The line tells Claude that sync is on
and needs no action, so Claude doesn't ask you about each publish. Any session
whose Claude next reads or edits a file in conflict gets the merge notice, and
the leader publishes the merge.

When the leading session ends, another session you work in takes over on its
next tick; one that stops without ending (a crash) is replaced after 60 seconds.

A headless run (`claude -p` or a plain Agent SDK run) never leads, even one
started inside a desktop app session. A workspace that only ever has headless
runs never syncs: they hand over to nobody, and Claude is told once that the
file isn't synced yet. Their changes sync when a session you work in opens the
workspace.

Subagents run inside their session and share its sync.

### `/wardby-sync`

The command takes `on`, `off`, `status` or `settings`, in any session of the
workspace, leading or not.

`/wardby-sync on` turns sync on for the workspace if it isn't, starts the folders
this session wrote in while it was off, and syncs now (asking Wardby too).
Already on, it syncs again. When the workspace has no server yet and several
Wardby servers are connected, it first asks which one new sets go to, this
folder's server first (see
[Each set stays on its server](#each-set-stays-on-its-server)); dismissing the
question leaves sync off. It answers "Markdown sync is on. New sets: owner …,
writer agent …." with the defaults from the plugin's options (see
[Owner and writer agent of new sets](#owner-and-writer-agent-of-new-sets)), and
"New sets go to the Wardby server …".

`/wardby-sync status` starts with the general lines (sync on, the roots, the
defaults for new sets). A rule then sets off each task folder or session set,
shown as the set's name in bold, its folder in a code span, a line with its issue,
owner and writer agent, and a table of its files. A folder with no set yet is
headed "No set yet". A
file's name is the link to its Wardby document. The text is Markdown: the desktop
app and the terminal both show it as a table with clickable names. A folder no
session wrote in is one line:

```text
**Markdown sync is on** · 1 file synced, 2 not
Roots: `.agents/artifacts`, `.scratch`, `docs/superpowers (by session)`
Defaults for new sets: server wardby-mcp · owner PAY team · writer agent pay-doc-writer

---

**Payment retry budget**
`.agents/artifacts/payment-retries`
Issue jira:PROJ-123 · Owner PAY team · Writer agent pay-doc-writer

| File | State |
| --- | --- |
| [04-prd.md](https://wardby.example.com/d/…) | synced v3 |
| [05-tdd.md](https://wardby.example.com/d/…) | changed, publishes within 15 s |
| notes/raw.txt | not synced: not a .md file |

- `04-prd.md:12`: link opens nothing in Wardby: it points at a file that doesn't exist

---

`.agents/artifacts/old-spike/` not synced: no session wrote in this folder (3 files)

Change any of these with /wardby-sync settings, or ask Claude.
```

Names that start with a dot are left out, and the files whose documents are
archived after a delete are one line under the table, for example "2 files
deleted, their documents are archived." The line says how to restore one: put the
file back at its path, and the plugin unarchives its document and publishes the
file; or unarchive the document in Wardby, where the line links the set's page
(`/d/?work=<set id>`) once a full page link of its documents is known. Neither counts in the "not" figure in the
first line. A file's state is one of: synced (with its version), changed and not synced yet
(with the last error code), conflict (with whether Claude was asked to merge
yet), not syncing (its document is approved,
rejected or archived), deleted (archived), or not synced with the reason. A
ticket Wardby refused shows "(not attached: none of your agents track it)". Sync
off: "Markdown sync is off for this workspace" and how to turn it on. In a
session that doesn't lead, the list says which session syncs the workspace, and
asks it to sync now. Status also hands Claude the sync's notices that are
waiting for a tool call, and the merge notice of each conflict no Claude has
been told of yet.

`/wardby-sync settings` changes a task folder's (or this session's) set name,
issue, owner or writer agent (see
[Change a set's settings](#change-a-sets-settings)). It answers what changed, or
"Nothing changed." when the person kept what is there; with sync off it changes
nothing and says so, and with no set yet it says no folder has one.

`/wardby-sync off` turns sync off for the workspace, in every session there,
and answers "Markdown sync is off for this workspace. Its sets and documents
stay in Wardby as they are; /wardby-sync on turns it back on." Nothing in
Wardby is archived or deleted.

`/wardby-sync` alone, or with anything else, changes nothing and shows:

```text
/wardby-sync on        turn Markdown sync to Wardby on for this workspace, and sync now
/wardby-sync off       turn it off; sets and documents already in Wardby stay as they are
/wardby-sync status    show each set's name, issue and owner, and each file's state and link
/wardby-sync settings  change a set's name, issue, owner or writer agent
Sync is off in this workspace.
```

### Sync limits

- At most 4 folders below a task folder or by-session root.
- At most 200 files per task folder or session set, 200 task folders per root,
  and 2,000 files per workspace. Files already syncing keep syncing; new files
  past a limit don't, with one toast per session, and `/wardby-sync status` lists
  them.
- A file whose text is over about 1 MB (the size one request to the server
  carries) doesn't sync, with a toast.
- At most 10 sync roots.
- The map of files to documents, and whether sync is on in each workspace, are
  kept per machine, in Claude Code's plugin store. Another machine, or a cleared plugin store, makes new documents for the
  same files, in a set named `<name> (2)`; the old documents stay in Wardby.
- A session that stops between creating a document and recording it (a crash)
  can leave a duplicate document with the same title.
- Documents you published by hand are not taken over: the sync makes its own.

### Sync messages and what to do

Toasts are for you; Claude gets its own notices in its tool results.

| Toast                                                                                                                                                                                                                                                       | What to do                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Markdown sync needs a newer Claude Code: run `claude update`, then restart Claude Code.                                                                                                                                                                     | Update to 2.1.333 or later (`claude update`, or update the desktop app) and restart.                                                                                                                                                                                                                                   |
| Markdown sync needs a wardby server with document sets (the add_to_set tool).                                                                                                                                                                               | Upgrade the wardby server, or point the **wardby MCP server** option at one that has document sets.                                                                                                                                                                                                                    |
| Markdown sync roots: … is skipped: …, or only the first 10 … are synced.                                                                                                                                                                                    | Fix that entry of `syncRoots`: a folder relative to the workspace, not the workspace itself, without `..`, not inside another root, listed once; at most 10 entries.                                                                                                                                                   |
| Synced `<folder>` to set "`<name>`" (issue `<key>`). Change it with /wardby-sync settings, or ask Claude.                                                                                                                                                   | Nothing: a new set was made. Change its name, issue, owner or writer agent as the message says.                                                                                                                                                                                                                        |
| Default owner (writer agent) "`<name>`" isn't a team (a writer agent) you can use, so set "`<set>`" is yours (has none). Change it in /config (wardby).                                                                                                     | Fix the option in `/config`, under the plugin's settings: a team you belong to, or a writer agent you can run.                                                                                                                                                                                                         |
| Writer agent "`<name>`" can't be linked to a new document in set "`<set>`", so it has none.                                                                                                                                                                 | Choose another writer agent for the set with `/wardby-sync settings`.                                                                                                                                                                                                                                                  |
| `<folder>`: Wardby won't link writer agent "`<name>`" to the documents of set "`<set>`": its owner can't run it.                                                                                                                                            | Choose a writer agent the set's owner can run, with `/wardby-sync settings`.                                                                                                                                                                                                                                           |
| `<folder>`: Set "`<set>`" wasn't moved: `<owner>` already has a set named "`<set>`" (you can't move sets to `<owner>`). It stays with its owner.                                                                                                            | Rename the set or the team's set, or choose another owner with `/wardby-sync settings`.                                                                                                                                                                                                                                |
| Set "`<set>`"'s writer agent was removed: `<owner>` can't run `<agent>`.                                                                                                                                                                                    | Choose a writer agent `<owner>` can run with `/wardby-sync settings`.                                                                                                                                                                                                                                                  |
| `<folder>`/.wardby.yml is no longer read.                                                                                                                                                                                                                   | Delete the file, and change the set name or issue with `/wardby-sync settings`.                                                                                                                                                                                                                                        |
| `<folder>`: Set "`<name>`" keeps its name: N of its documents are approved (rejected, archived). The name you chose was dropped.                                                                                                                            | Reopen or unarchive those documents in Wardby, then rename the set; or leave the set as it is.                                                                                                                                                                                                                         |
| `<folder>`: Set "`<name>`" keeps its name … The renamed folder stays in it.                                                                                                                                                                                 | As above: the folder keeps syncing into the old set.                                                                                                                                                                                                                                                                   |
| Set name "`<name>`" is taken by another of your sets; using "`<name>` (2)".                                                                                                                                                                                 | Nothing, or rename one of the sets in Wardby, or choose another name with `/wardby-sync settings`.                                                                                                                                                                                                                     |
| `<folder>`: set name … and its numbered variants are all taken by other sets; its documents sync without a set.                                                                                                                                             | Rename one of those sets, or choose another name with `/wardby-sync settings`.                                                                                                                                                                                                                                         |
| N documents of `<folder>` stay in set "`<old>`": approved, rejected or archived documents can't move.                                                                                                                                                       | Reopen or unarchive them in Wardby, then run `/wardby-sync on`, if they should move too.                                                                                                                                                                                                                               |
| `<folder>`: `<ticket>` isn't tracked by any of your agents. Link the project or repository to an agent.                                                                                                                                                     | The documents still sync; only the ticket isn't attached. Link the Jira project or GitHub repository to one of your agents (see [issue_not_tracked](../help/errors/issue-not-tracked.md)); the next session start tries again. Or choose **Issue**, then **No issue**, in `/wardby-sync settings`.                     |
| `<root>`: set name … and its numbered variants are all taken by other sets; this session's documents sync without a set.                                                                                                                                    | Rename or delete some of the older sets with that name.                                                                                                                                                                                                                                                                |
| Conflict: `<file>` and Wardby both changed. Claude was asked to merge.                                                                                                                                                                                      | Let Claude merge (approve its `get_document` calls if your organization asks). Or merge the file yourself and save it.                                                                                                                                                                                                 |
| `<file>`: Wardby's newer text can't be written into the file as it is. Claude was asked to merge it.                                                                                                                                                        | As for a conflict.                                                                                                                                                                                                                                                                                                     |
| `<file>` no longer syncs: its Wardby document is approved (rejected, archived). Reopen (Unarchive) it in Wardby to sync it again.                                                                                                                           | Reopen or unarchive the document in Wardby if the file should keep syncing, then run `/wardby-sync on`. See [document_locked](../help/errors/document-locked.md).                                                                                                                                                      |
| `<file>` moved to `<file>`, but its Wardby document is … and can't change sets: … syncs to a new document.                                                                                                                                                  | Nothing: the old document stays where it was; the moved file has a new one.                                                                                                                                                                                                                                            |
| `<file>` is too large to sync to Wardby (over 1 MB).                                                                                                                                                                                                        | Split the file into smaller files.                                                                                                                                                                                                                                                                                     |
| N Markdown files under the sync roots are past the sync's limits … /wardby-sync status lists them.                                                                                                                                                          | Move or remove files, split a large task folder, or narrow `syncRoots`.                                                                                                                                                                                                                                                |
| Wardby unreachable: N files waiting to sync.                                                                                                                                                                                                                | Check the server in `/mcp`. A connection that closes or a call that times out counts as an outage too. The files sync on the first trigger after the retry wait (at most 10 minutes), or at the next session start.                                                                                                    |
| Markdown sync: auto mode refused its calls to the wardby server. Allow the server's create_document, get_document, … link_document, transfer_resource, whoami, list_teams and list_agents tools in your permission settings; files sync on their next save. | Allow the wardby server's `create_document`, `get_document`, `publish_version`, `list_documents`, `add_to_set`, `remove_from_set`, `archive_document`, `attach_issue`, `detach_issue`, `link_document`, `transfer_resource`, `whoami`, `list_teams` and `list_agents` tools in `/permissions`. Shown once per session. |

There is no toast while sync is off: Claude is told once per session, at its
first write under a sync root, and you turn sync on with `/wardby-sync on`.

When a file doesn't sync, Claude's notice reads
"`<file>` was not synced to Wardby: `<code>`." Besides the server's error codes
(such as `document_version_conflict` or `document_locked`), the code can be:

- `unreachable`: Wardby couldn't be reached, or the connection closed or timed
  out during the call. The file waits for the outage to end, with the
  "Wardby unreachable" toast.
- `refused_by_auto_mode`: auto mode refused the sync's call, with the toast
  above.
- `server_not_connected`: the file's set is on a Wardby server that isn't
  connected. The file waits for it; Claude is told once per session which
  server, and which others are connected.
- `bad_reply` or `error`: anything else, such as an answer the sync couldn't
  read, or the file or the plugin store refusing.

`/wardby-sync` itself may say:

- "Markdown sync is off: the syncRoots setting is empty, or the session hasn't
  started." Set **Markdown sync roots**, or start a new session.
- "Markdown sync is off: it needs a newer Claude Code." Update, as above.
- "Markdown sync is waiting: the Wardby server … isn't connected yet." Run it
  again in a moment.
- "Markdown sync is off: the Wardby server … isn't connected, or has no document
  sets (the add_to_set tool)." Check the server in `/mcp`, or upgrade it.
- "Markdown sync wasn't turned on: no Wardby server was chosen." from
  `/wardby-sync on`: the question of which server was dismissed. Run it again.
- "Nothing syncs this workspace now: this session runs headless …" Open the
  workspace in a terminal, an IDE or the desktop app.
- "Can't read `<root>`: …" The root exists, but Claude Code refused to list it
  for the plugin, so nothing under it syncs. The reason follows; check the
  folder's permissions and that the session trusts the workspace.
- "Markdown sync couldn't be turned on: the plugin's store was busy." Run
  `/wardby-sync on` again in a moment.
- "Nothing changed: Wardby couldn't be asked (`<code>`)." from
  `/wardby-sync settings`: the settings questions read your teams and writer
  agents with the wardby server's `whoami`, `list_teams` and `list_agents`
  tools. Check the server in `/mcp`. When auto mode refused them, the message
  says so: allow those three tools.
- "Markdown sync couldn't be turned off: the plugin's store was busy." Sync
  stays on. Run `/wardby-sync off` again in a moment.

## Add it to your own marketplace

The plugin keeps everything it needs in `plugins/claude-code/` and has no
instance-specific values, so an operator can list it in their organization's
marketplace. Point an entry at this repository's subfolder, pinned to a
release:

```json
{
  "name": "wardby",
  "source": {
    "source": "git-subdir",
    "url": "wardby/wardby",
    "path": "plugins/claude-code",
    "ref": "v0.8.0"
  }
}
```

Preset its options for your users in managed settings under
`pluginConfigs["wardby@<your marketplace>"].options` (for example the MCP
server's name, or `syncRoots` for the folders your planning skills write to; an
empty `syncRoots` turns Markdown sync off), and ship the allow rules above in the same managed settings.
When managed settings set `allowManagedHooksOnly`, a plugin a user installs
loads no hooks: install it through managed settings instead.

## Troubleshooting

### The pane opens nothing

The pane needs Claude Code 2.1.326 or later. An older Claude Code does not load
the plugin at all (it reports that its hooks module did not load), so
`/wardby-runs` does not exist and the pane never opens.

- `wardby claude-plugin install` and `wardby doctor` say so: "The wardby runs
  pane needs Claude Code 2.1.326 or later; this is 2.1.325."

Run `claude update` (or update the desktop app), restart Claude Code, then
run `/wardby-runs` again.

### `list_runs: ... exceeds maximum allowed tokens`

The pane shows an error like `wardby: list_runs: Error: result (65,921
characters across 1 line) exceeds maximum allowed tokens`. Claude Code caps how
much text an MCP tool may return (25,000 tokens by default). Against a server
older than 0.9.2, the pane's full refresh lists up to 100 runs from the last day
across all your agents in one call. Runs started from GitHub or Jira carry the
whole issue or review text, so a busy day can pass the cap, and the pane keeps
failing until those runs age out.

- **Fix:** update the Wardby server to 0.9.2 or later. Its cross-agent
  `list_runs` cuts each run's task to its first 600 characters and pages the
  list (`before`), and the pane reads the day 25 runs at a time (up to 300
  runs), so no reply comes near the cap and this error can't come back.
- **Only for a server older than 0.9.2:** raise Claude Code's MCP output limit in its settings file
  (`~/.claude/settings.json`, or the file under `CLAUDE_CONFIG_DIR`), then
  restart Claude Code:

  ```json
  { "env": { "MAX_MCP_OUTPUT_TOKENS": "100000" } }
  ```

  Merge the `env` entry into the file's existing settings rather than
  replacing them.

## Limits

- Plugins draw in the Claude Code terminal, the desktop app's Code tab and VS
  Code; not in claude.ai/code, `claude -p`, the Agent SDK or WSL.
- The pane polls; there is no push.
- A finished run's readable transcript is not shown; use Continue locally for
  Claude Code runs with session resume.
