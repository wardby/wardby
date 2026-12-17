---
id: claude-code-doc-sync
title: Sync workspace Markdown to Wardby documents (the wardby plugin's Markdown sync, /wardby-sync)
summary: Nothing syncs until you run /wardby-sync on in a workspace, which asks only which Wardby server when several are connected; /wardby-sync off turns it off. Once on, the wardby Claude Code plugin publishes the Markdown planning skills write (task folders under .agents/artifacts and .scratch, superpowers specs and plans) to read-only Wardby documents, one document set per task folder or per session, and brings Wardby's changes back. The Default owner and Default writer agent options set who owns new sets and which writer agent their documents get (so @agent works in a comment); a new set's name and issue come from its files. Each set stays on the Wardby server it was made on. Covers /wardby-sync status and settings, the wardby_sync_settings tool, changing a set's name, issue, owner and writer agent, the syncRoots setting, conflicts, renames, links and several sessions.
audience: operator
tags:
  [
    claude code,
    wardby plugin,
    wardby-runs,
    wardby-sync,
    /wardby-sync,
    wardby-sync on,
    wardby-sync off,
    turn on sync,
    markdown sync,
    sync markdown,
    syncRoots,
    sync roots,
    superpowers,
    by session,
    task folder,
    links,
    wardby-sync status,
    wardby-sync settings,
    wardby_sync_settings,
    owner,
    default owner,
    writer agent,
    default writer agent,
    "@agent",
    change owner,
    change writer agent,
    change set name,
    rename set,
    .wardby.yml,
    set issue,
    set name,
    document sets,
    read only,
    conflict,
    server,
    wardby server,
    server_not_connected,
  ]
appliesTo: ">=0.12.0"
---

# Sync workspace Markdown to Wardby documents

The `wardby` Claude Code plugin (see [See your runs in Claude Code](claude-code-run-pane.md)) publishes the Markdown that planning skills write in your workspace to **read-only** Wardby documents, grouped into [document sets](document-sets.md). People read, comment on and review them in Wardby while Claude keeps writing the files. Wardby leads: a change made in Wardby comes back into the file. Nothing syncs until you run `/wardby-sync on` in the workspace (see [When it syncs](#when-it-syncs)). When it does, two plugin options say [who owns new sets and which writer agent their documents get](#owner-and-writer-agent), a new set's name and issue come from its files, and every new set is announced.

## What it needs

- **Claude Code 2.1.333 or later.** On an older release sync turns itself off with one toast ("Markdown sync needs a newer Claude Code"); the runs pane keeps working. Run `claude update` and restart.
- **A wardby server with document sets** (the `add_to_set` tool). Otherwise sync stays off with one toast. A server that connects a few seconds after the session starts is fine: sync waits for it. See [Which server](#which-server).
- **A session you work in:** a terminal, the desktop app, an IDE or Remote Control. A headless run (`claude -p` or a plain Agent SDK run, even one started inside a desktop app session) never syncs itself; its changes sync when a session you work in opens the workspace.
- **Roots the plugin may read.** If Claude Code refuses to list a root, nothing under it syncs and `/wardby-sync status` says "Can't read `<root>`" with the reason.

## Which server

Sync is on _to_ a server. `/wardby-sync on` records the workspace's server: the folder's server (see [Choose the Wardby server](claude-code-choose-server.md)), or, when several Wardby servers are connected, the one you pick in its question, the folder's server first; dismissing it leaves sync off. New sets there go to that server, and each set records it: its documents stay on it for good. Changing the folder's server or the option, or switching the runs pane, never moves a set; to send a workspace's new sets elsewhere, run `/wardby-sync off`, then `/wardby-sync on`. A workspace from an earlier version of the plugin takes the folder's server once, and its sets take the workspace's at their next sync. A task folder Claude wrote in while sync was off follows the workspace's server until its first document is made.

When a set's server isn't connected, its files wait (code `server_not_connected`) and sync once it is; other sets sync. Claude is told once per session, with the other Wardby servers connected and "Ask Claude to choose your Wardby server". `/wardby-sync status` shows the server in its "Defaults for new sets" line, and a set's own server on its settings line when it is another.

## The syncRoots setting

The plugin option **Markdown sync roots** (`syncRoots`) lists folders relative to the workspace, comma-separated. Default: `.agents/artifacts, .scratch, docs/superpowers (by session)`. Empty turns sync off. An absolute path, one with `..`, the workspace itself, a folder inside another root or a repeat is skipped with a toast; at most 10 roots.

Every `.md` file at most 4 folders deep syncs, titled by its path without `.md` (`probe/README`). Hidden names (starting with `.`), symbolic links, `node_modules` and other file types are skipped.

## Two groupings

| Root                                             | Set                                                                      |
| ------------------------------------------------ | ------------------------------------------------------------------------ |
| By task folder (`.agents/artifacts`, `.scratch`) | One per folder directly in the root                                      |
| By session (`docs/superpowers (by session)`)     | One per Claude session; a later session gets its own, never the same set |

**A new set's name and issue come from its files, not from the folder or branch name.** When a set is about to be made, one short request to a small model (Claude Haiku) reads the folder's Markdown (the first 4,000 characters of each file, 16,000 in all, sent as data) and suggests a name that says what the work is and the issue the files name as the goal. The issue is kept only when a line of a file holds its key word for word; a name or issue the model gets wrong costs nothing but a change with `/wardby-sync settings`. If the model doesn't answer, the set is named by its first file's first heading (else its file name) and goes on no issue. A folder or branch name decides nothing: a renamed folder keeps its set, and a set made by an earlier version keeps the name and issue it has.

You can change a set's name and issue afterwards, see [Change a set](#change-a-set). A name taken by another of your sets that this workspace didn't make gets ` (2)`, with a toast. A task folder's `.wardby.yml` is no longer read: a folder that still has one gets one toast saying so.

In a by-session root, a file syncs only once a session's own `Write`, `Edit`, `NotebookEdit` or `Bash` call writes it; files already there stay unsynced. A ticket Wardby doesn't track (no agent of yours tracks its project or repository) isn't attached: the documents still sync, a toast says so, and `/wardby-sync status` shows "(not attached: none of your agents track it)". See [issue_not_tracked](errors/issue-not-tracked.md).

## When it syncs

Nothing syncs until you run `/wardby-sync on` in a workspace (one checkout or worktree; two worktrees are two workspaces). The workspace is the session's project root as it is now: a session moved to another folder after it starts (the desktop app opening your folder, `/cd`, a move into a worktree) syncs that folder. It asks only which Wardby server, when several are connected (see [Which server](#which-server) and [Owner and writer agent](#owner-and-writer-agent)). Sync then stays on for every session there, across restarts, until someone runs `/wardby-sync off`, which leaves the sets and documents in Wardby as they are. Plain `/wardby-sync`, or anything else after it, shows the four forms and whether sync is on, and changes nothing. Only you can run the command; Claude can't.

| Command                 | What it does                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| `/wardby-sync on`       | Turns sync on to a server, says what new sets get, and syncs now. Already on: syncs again |
| `/wardby-sync off`      | Turns sync off; sets and documents stay in Wardby                                         |
| `/wardby-sync status`   | Lists each set's name, issue, owner and writer agent, and each file's state and link      |
| `/wardby-sync settings` | Changes a set's name, issue, owner or writer agent                                        |

Once on, a task folder starts when a session writes Markdown in it (`Write`, `Edit`, `NotebookEdit`, or a `Bash` command that creates or changes a `.md` there), then syncs whole: its other files follow. A folder no session wrote in is never published; `/wardby-sync status` lists it on one line, "not synced: no session wrote in this folder (N files)". By-session roots claim files the same way, only while on. Folders that synced before resume once the workspace is on.

While off, Claude is told once per session, at its first write under a sync root, that sync is off and only you can turn it on; there is no toast. The files Claude wrote while off sync when you run `/wardby-sync on` in that same session; a file made with `Bash` while off waits for the next write in its folder. The setting is per machine, kept in the plugin store, and is dropped at the next session start once the worktree's folder is deleted.

In a started folder, Claude's `Write`, `Edit` and `NotebookEdit` publish at once; a `Read` first pulls Wardby's newer version into the file; any `Bash` command syncs what it changed; session start syncs what changed while no session was open; `/wardby-sync on` syncs every started folder now; `/wardby-sync status` lists each file's state. Saves within 15 seconds of a file's last version become one version. A sync failure never fails Claude's tool call: Claude is told "`<file>` was not synced to Wardby: `<code>`". The code `unreachable` means Wardby couldn't be reached or the connection closed or timed out (a toast says "Wardby unreachable: N files waiting to sync", and the sync retries with backoff); `refused_by_auto_mode` means auto mode refused the call (one toast names the tools to allow: `create_document`, `get_document`, `publish_version`, `list_documents`, `add_to_set`, `remove_from_set`, `archive_document`, `attach_issue`, `detach_issue`, `link_document`, `transfer_resource`, `whoami`, `list_teams`, `list_agents`).

## Owner and writer agent

`/wardby-sync on` asks nothing about them. Two plugin options, set in `/config` (the plugin's **Markdown sync: default owner** and **Markdown sync: default writer agent**), say what **new sets** get:

- **Default owner:** the name of a team you belong to. Empty: you.
- **Default writer agent:** the name of a writer agent you can run (a native agent with document tools set to write). Empty: none. Comments on a document can address its writer agent with `@agent`, so a document with none has no agent to answer.

`/wardby-sync on` says what the defaults come to, for example `Markdown sync is on. New sets: owner PAY team, writer agent pay-doc-writer.` A name Wardby doesn't list for you (a team you aren't in, an agent that isn't a writer agent, or one the owner can't run) is said once, and the set is made without it: the person's own, with no writer agent. Change an option in `/config`; Claude can't change them, since a plugin can't write its own options.

- **The defaults apply to new sets only.** A set already made keeps its owner and writer agent; change them with `/wardby-sync settings`.
- **A set has one writer agent.** Every document in it gets it when it is made, and a document added later joins with the set's. Change it for the whole set with `/wardby-sync settings`.
- **Every new set is announced** with one toast: where it was made, its name, its issue, its owner and its writer agent, and that `/wardby-sync settings` or Claude can change them.

`/wardby-sync status` starts with the general lines (sync on, the roots, the defaults for new sets). A rule then sets off each set, shown as the set's name in bold, its folder in a code span, one line with its issue, owner and writer agent, and a table of its files. A file's name is the link to its Wardby document:

```text
**Markdown sync is on** · 2 files synced
Roots: `.agents/artifacts`, `.scratch`, `docs/superpowers (by session)`
Defaults for new sets: owner PAY team · writer agent pay-doc-writer

---

**Payment retry budget**
`.agents/artifacts/payment-retries`
Issue jira:PAY-123 · Owner PAY team · Writer agent pay-doc-writer

| File | State |
| --- | --- |
| [04-prd.md](https://wardby.example.com/d/…) | synced v3 |
```

Hidden names are left out of the list, and files deleted whose documents are archived are one line ("2 files deleted, their documents are archived."), which also says how to restore one: put the file back at its path (the plugin unarchives its document and publishes the file), or unarchive the document in Wardby (the line links the set's page when it can). Neither counts in the "not" figure.

## Change a set

Run `/wardby-sync settings`. With one set it opens on that set: `Set "Payment retry budget" is on PAY-123, owned by PAY team, writer agent pay-doc-writer. Change what?`, with **Name**, **Issue**, **Owner** and **Writer agent**. With several sets it asks which set first: the four whose files changed last are listed by set name, and you can type a set name or folder path for any other. Your answer is the confirmation; nothing asks again except where said below, and Esc keeps everything as it is. In a by-session root it changes this session's own set only; another session's is that session's to change.

- **Name.** A fresh suggestion from the set's files is offered when it differs from the current name; pick it or type another. The documents move to a set of the new name, keeping their comments and history, and the old set is deleted once empty. A set that has an approved, rejected or archived document keeps its name: Wardby can't move such a document, so a rename would split the set. The question says so and changes nothing. When every document of the set is archived because its file was deleted, nothing can move either: the rename is refused and nothing is stored. Put a file back in the folder, or unarchive a document, then rename. A renamed task folder keeps its set, so nothing moves.
- **Issue.** Pick **No issue**, or the issue the files name as the goal when it isn't the current one, or type a Jira key or `github:owner/repo#1`. The old ticket is detached and the new one attached.
- **Owner.** Pick you or one of your teams (up to two are listed; type any other team's name). A question says that all the set's documents move with it and, for a team, that everyone in it can manage them; answer **Yes** to move them. Wardby moves the whole set with one call. When the set's writer agent isn't the new owner's, the question asks right away which writer agent the documents should have: pick one, **No writer agent**, or **Keep as is**, which tries the current one and removes it from every document if the new owner can't run it (one toast says so). A team that already has a set of that name, or an owner you can't act for, leaves the set where it is, with one toast.
- **Writer agent.** The set owner's writer agents are listed first, then others you can run (three in all), with **No writer agent**; type another name under Other. Wardby links the agent to every document of the set. A document whose comment thread is being sent can't be linked just then; it is linked at the next sync. When Wardby shows documents of one set with different writer agents (someone changed one in Wardby), the question says `writer agent mixed`, and choosing one links them all.

## Ask Claude to change them

Claude can propose the same changes with the `wardby_sync_settings` tool: a set's `set` name, `issue`, `owner` (`me` or a team's name) or `writerAgent` (a name, or `none`), with `path` when the workspace has several sets. It changes one set: what new sets get stays in `/config`, and a proposal of it is refused with that reason. Each proposal opens one question, such as `Claude proposes to rename the set of .agents/artifacts/payment-retries to "Retry budget". Its documents move to a set with that name. Go ahead?`, with **Yes** and **No**. Nothing changes until you answer Yes, so the tool needs no separate permission prompt. If your wardby MCP server is named `wardby`, the same as the plugin, Claude Code withholds the tool and one toast says so at start: use `/wardby-sync settings`, or rename the server to `wardby-mcp` (see [Choose the Wardby server](claude-code-choose-server.md)).

- **No, or Esc:** Claude is told you kept the current settings.
- **A typed answer:** read as the proposed value; one that isn't a value of that setting is reported to Claude, which may propose again.
- **Refused without asking:** a set with a locked document, a path with no set, an owner or writer agent Wardby doesn't list for you, or a proposal with nothing to change. Claude is told why.
- **Nobody to answer** (a headless run): the tool returns an error that sends Claude to ask you to run `/wardby-sync settings`.

## Conflicts

When the file and Wardby both changed, nothing is published: a toast says "Conflict: … Claude was asked to merge.", and Claude gets the two `get_document` calls that read Wardby's version and the common base (never the text itself). It merges, keeping Wardby's side where they disagree, and the next save publishes. A conflict found in the background (at session start, at the end of a turn, or in another session's change) reaches Claude with its next tool call; `/wardby-sync status` hands it over at once, and shows whether Claude was asked to merge yet. If your organization requires approval for the wardby `get_document` tool, Claude can't read Wardby's version until someone approves the call. A document approved, rejected or archived in Wardby stops the file syncing ([document_locked](errors/document-locked.md)); reopen or unarchive it, then run `/wardby-sync on`.

## Renames, deletes and links

- A file renamed in one `Bash` command (`mv`, `git mv`) keeps its document, title, comments and history. A deleted file archives its document; a file moved into another task folder moves to that folder's set (a document that is approved, rejected or archived stays, and the file syncs to a new document). A deleted task folder or root changes nothing in Wardby.
- Links between synced files (inline links to a relative path such as `04-prd.md#scope`, and reference definitions) publish as the document's page path `/d/<id>`, in any set, and come back as relative paths. Links in code stay as written. Links to other file types, to missing files or outside the roots open nothing in Wardby; Claude is told their line numbers. A link written before its target file exists stays dead in Wardby until the linking file is saved again.

## Several sessions

One session per workspace that you work in talks to Wardby; others, such as a session started beside yours in the same folder, hand their changes over through the plugin store, and the leading session publishes them: a new file within about a second, later saves batched as its own are. Only the session that wrote the file gets the "synced … to Wardby document" line with the link, in the tool result or with its next tool call; the line tells Claude the sync is expected and needs no action. When the leading session ends, another takes over.

## Limits

200 files per set, 200 task folders per root, 2,000 files per workspace, about 1 MB per file. The file-to-document map is per machine: another machine or a cleared plugin store makes new documents, in a set named `<name> (2)`. Documents you published by hand are not taken over.

The full guide, with every toast and its fix, is [Sync Markdown to Wardby](../docs/claude-code-plugin.md#sync-markdown-to-wardby).
