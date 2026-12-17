# wardby: a Claude Code pane for wardby runs

A pane beside the chat in Claude Code that lists your wardby agent runs and
shows each run's details. It talks to the wardby MCP server your Claude Code
session already has, through `list_runs`, `list_agents`, `get_run`,
`get_run_steps`, `get_run_text` and `get_run_transcript`, so it shows exactly
what those tools show you.

- Runs grouped by pull request (opened, review, fix rounds, sub-agent runs), as
  a ledger (each run with a status pill, its spend against its budget and a
  thin budget bar) or as one strip of steps per pull request.
- A run's request, final answer, outcomes, services, errors and run tree, each
  in its own card (coloured by kind), with a **Copy** button on the desktop.
- A running run's recent steps, a finished run's steps, and each run's last
  step in the list: a ✓ or the exit code at the left, then the tool and its
  command. From 0.9.0, a step with detail has a ▸ at its right that opens it
  ("$ command", the exit status and the output); in the terminal, `j`/`k` move
  between such steps and `e` shows or hides one. Detail
  appears only for the agent's owner and the run's starter (and the stdio
  operator), on a server at the detail level.
- Continue a finished Claude Code run in your own terminal with
  `wardby resume`.
- Filters, adaptive refreshing, and a toast when a run finishes.
- A server switcher when the session has more than one wardby server (also
  `/wardby-runs server <name>`), remembered per folder. Ask Claude to choose a
  folder's server (the `wardby_choose_server` tool): you pick among the Wardby
  servers the plugin found, Claude Desktop connectors included, shown by the
  names Claude gives them. A folder with no pick uses the `server` option, the
  only Wardby server connected, `wardby-mcp`, or `wardby`. The default server
  name is `wardby-mcp`; don't name it `wardby`, the plugin's own name, or Claude
  Code hides the plugin's tools.
- Markdown sync: the Markdown planning skills write in the workspace
  (`.agents/artifacts`, `.scratch`, `docs/superpowers`) publishes to read-only
  Wardby documents, one document set per task folder or per session. Nothing
  syncs until you run `/wardby-sync on` in a workspace, which asks only which
  Wardby server when several are connected; each set stays on its server. The
  **Default owner** and **Default writer agent** options (in `/config`) say
  who owns new sets and which writer agent their documents get, so `@agent`
  works in a comment. A new set's name and issue come from its files.
  `/wardby-sync status` lists each file's state, `/wardby-sync settings`
  changes a set's name, issue, owner and writer agent (Claude can propose them),
  and `/wardby-sync off` turns sync off. Needs Claude
  Code 2.1.333 or later; see
  [Sync Markdown to Wardby](../../docs/claude-code-plugin.md#sync-markdown-to-wardby).

Against a server older than 0.8.0 the pane runs in a limited mode (each agent's
latest runs, no pull-request grouping, outcomes or run steps) and says so at the
top of the list.

## Install

The plugin needs Claude Code 2.1.326 or later; an older release does not load it, so
the pane never opens. `wardby claude-plugin install` warns about it.

The quickest way is the wardby CLI, which also offers the permission rules the
pane needs:

```sh
npx @wardby/cli@latest claude-plugin install
```

Or install it in Claude Code yourself:

```
/plugin install wardby --marketplace wardby/wardby
```

Then open it with `/wardby-runs` (`/wardby-runs close` closes it).

See [the Claude Code plugin guide](../../docs/claude-code-plugin.md) for
permissions, the desktop app, the fullscreen terminal view and adding the
plugin to your own marketplace.

## Develop

The plugin's own tests run against Claude Code's plugin test kit:

```sh
claude plugin validate plugins/claude-code
claude plugin test plugins/claude-code
```

Two more suites run the plugin against real `claude` binaries. They install the versions themselves (the sync
floor and the latest release, so they need network access to npm), never use the `claude` on your `PATH`, and
cache each version, so a second run installs nothing. `CLAUDE_VERSION` narrows the list: a version, `latest` or
`floor`, comma separated.

```sh
npm run test:plugin-gate   # claude plugin validate and claude plugin test, per version
npm run test:plugin-e2e    # real sessions syncing to the real wardby mcp (needs DATABASE_URL)
```

The end-to-end tests start a real `claude` in a pseudo-terminal with this plugin, a fake model and `wardby mcp`
over stdio on Postgres, and read the database to check what the sync did: create, publish, pull, rename and
archive in one session; two sessions in one folder (one leads, the other takes over); and a workspace whose only
server is not Wardby. Without `DATABASE_URL` they skip locally; with `CI` set they fail. On Linux the terminal is
`script(1)`; on macOS it is `node-pty`, which the tests install into their cache on first run (it is not a
dependency of the package: on Linux `npm ci` would have to compile it).

Installed copies only update when the plugin's version goes up, so a change to anything the plugin ships (not its
tests, README or generated types) must raise `version` in `.claude-plugin/plugin.json`: a patch for a fix, a minor
for a feature or a raised Claude Code floor. CI fails the pull request otherwise; `npm run check:plugin-version`
runs the same check locally.

Some behaviour only the desktop app shows (connector names that are UUIDs, the spare folder move, a UI with no
terminal surface, how the pane draws). The end-to-end tests cannot reach it. `npm run test:plugin-desktop` is a
guided check on macOS. It runs this checkout's plugin, not the one you have installed: it installs a throwaway copy
at project scope, turns your installed copy off for the throwaway projects, and removes everything when it ends or
you press Ctrl-C. It opens two sessions in your signed-in desktop app, each of which lists its steps for you:

1. A project with its own `wardby mcp` on a throwaway database. You type `/wardby-sync on`, choose `wardby-mcp`,
   and reply "go"; the session writes a Markdown file, and the check asserts the plugin synced it to the database
   (which also covers the app's spare-folder move). Then you type `/wardby-runs`, and the check reads a screenshot
   for the pane's buttons (skipped without Screen Recording permission for the terminal).
2. A project with no server of its own: you ask Claude to choose the Wardby server and pick your Claude connector,
   and the check asserts it is shown by its short id (a connector is named by a UUID).

It reads what the plugin printed from the app's session transcripts, makes a few model calls on your account, and
needs `DATABASE_URL` (a local Postgres: `npm run db:up`). Run it from your own terminal.
