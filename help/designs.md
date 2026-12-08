---
id: designs
title: Designs - boards you edit visually, comment on with pins and share
summary: Edit a design's HTML boards together in the browser, pin comments to elements, view every board in Overview, click through them in Play, and restore earlier versions.
audience: operator
tags:
  [
    designs,
    boards,
    grapesjs,
    pins,
    play,
    overview,
    live editing,
    edit together,
    presence,
    create_document,
    export_document,
  ]
appliesTo: ">=0.10.0"
group: Documents and review
---

# Edit and comment on a design

A design is a document of kind `design`: a `manifest.json` and one HTML file per **board** (screen). It opens in the browser at `https://<your-host>/d/<documentId>`, like a Markdown [document](documents.md). Versions, grants, [share links](document-share-links.md), live updates and the [Edits and restore](document-edits.md) tools work the same. The full guide is [Documents and designs](../docs/documents.md#designs).

## Steps

1. Open the design's address. A design cannot be created from the browser: see "Create one" below.
2. Pick a board from the tabs above the canvas.
3. With `write` access, edit it in place. Use the **Style** and **Settings** tabs on the right, and **Layers** at the bottom of the left panel.
4. To comment, press `C`, click an element and write the comment.
5. To see every board, click **Overview**. To click through them as a prototype, click **Play**.
6. To see or restore an earlier version, open **History**.

## What you'll see

| On the page                               | What it means                                                                                       |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **Live** in the save state                | You are editing together with everyone on the page; the server saves versions.                      |
| A coloured outline with a name            | Another person's selection. It adds "is typing" while they type in a text box.                      |
| Dots on a board's tab                     | One dot per person on that board.                                                                   |
| "+N more"                                 | More boards than fit in two lines of tabs. It has a filter for the rest.                            |
| "N styles may not be editable on board X" | Under Checks, after a usual (not live) save: styles the editor cannot change.                       |
| A pin                                     | A comment thread on an element. A resolved pin shows only while selected.                           |
| An outdated thread                        | Its element was deleted (live), or a new version removed it.                                        |
| No Style, Settings, Layers or **+** Board | The design is approved, rejected or archived, so it is read-only for everyone. Comments still work. |

## If it doesn't work

- **The page reloads, saying an edit was refused**: the edit broke the [board format](design-boards-format.md), made a board larger than 512 KB, or would show a secret value. See [edit_refused](errors/edit-refused.md).
- **No live editing behind a proxy**: when the page cannot join (no WebSocket through a proxy), edits save by themselves as a new version that holds only the changed files.
- **A board is too large**: 40 KB is recommended and 512 KB is the hard limit. See [board_too_large](errors/board-too-large.md).
- **The design is too large**: at most 2 MiB per version ([document_too_large](errors/document-too-large.md)) and 50 boards.
- **Files were refused**: files that break the format get [board_format_invalid](errors/board-format-invalid.md). Asking for Markdown on a design (or files on a document) gets [document_format_mismatch](errors/document-format-mismatch.md).
- **Sending pins to the agent was refused**: the changed files must fit the 64 KiB coding-task limit. See [document_too_large_for_agent](errors/document-too-large-for-agent.md).
- **You can't edit it**: it is approved, rejected or archived. See [Review and approve documents](document-review.md).

## Details

### The editor

- The boards are tabs above the canvas: two lines of them, then "+N more" with a filter for the rest.
- People with `write` access get a visual editor: board actions in each tab's ⋯ menu, and **+** to add one.
- **Layers** is at the bottom of the left panel. It is closed until you open it, and the page remembers.
- Desktop, Tablet and Phone widths, and Undo/Redo, are on the row under the top bar. The Style and Settings tabs are on the right.
- A board's CSS as written stays in a base layer that always renders as written.
- When the page saves the usual way (not live), it lists styles the editor cannot change under Checks.
- Readers and commenters see the boards, Comments and History.

### Edit together

A design is edited [live](live-editing.md), like a document, and the save state reads **Live**.

- The first person to open a board builds its live copy from the version's file. Everyone else on that board joins it, and cannot edit it until it arrives.
- Changes arrive element by element as they are made, text as it is typed.
- Two people typing in the same text box both keep every character. Characters typed at the very same spot at the same moment can interleave. If two people move one element at the same moment, the later move stays.
- Other people's selections are outlined in their colour with their name ("is typing" while they type in a text box), and each board's tab shows a dot per person on it.
- Adding, renaming, moving and deleting boards is shared too.
- Undo and Redo undo your own changes only.
- The server saves the whole file set as a version after a pause in editing. The page saves nothing itself.
- Each edit is checked first. One that breaks the board format, makes a board larger than 512 KB or would show a secret value is refused ([`edit_refused`](errors/edit-refused.md)), and the page reloads, saying why.
- `publish_version` from an agent or MCP merges into the live boards element by element, from the version it read, so people's edits made meanwhile stay.
- A board nobody has opened takes the published file. A publish that changes such a board after a later version also changed it is `document_version_conflict`.

### Comment with pins

- Press `C`, click an element and write the comment. The thread is a pin on that element.
- The pin stays on its element at every width and, while the design is edited live, through everyone's edits and agents' versions.
- A resolved pin shows only while selected. A thread whose element is deleted (live), or that a new version removes, is marked outdated.

### Overview, Play and History

- **Overview** and **Play** are at the right end of the canvas toolbar, beside the device buttons.
- **Overview** shows every board as a tile; pick one to open it.
- **Play** is a click-through prototype: `#board:<id>` links move between boards.
- **History** lists versions. Open one to see it read-only; **Restore this version** (with `write`) publishes it as a new version.

### The top bar

- The page actions end with **Help** (this article, in a new tab).
- Your initials at its right end open the account menu: who is signed in, and **Sign out**.
- As on a document page, a design whose work started from a brief you can read shows **Based on: _brief_** in the status row under its top bar.
- **vN is new: show what changed** appears when someone else published since your last visit (see [Documents](documents.md)).

### Approved and reopened designs

- An approved, rejected or archived design is read-only for everyone. Style, Settings, Layers and + Board are hidden, and comments still work.
- A design that is approved while open turns read-only in place.
- Reopen for review creates a new version (a copy of the approved one) and puts it in review. The approved version stays in History as the approved record.
- After a reopen, a page that was editable when the lock landed is editable again in place. A page opened read-only must be reloaded to edit.

### Export

HTML (one board, or a whole prototype) needs nothing; PNG and PDF need the optional renderer. See [Exporting designs and documents](document-exports.md).

### Send pins to a coding agent

- A design linked to a repository directory and `baseRef` can send open pin threads to a coding agent (Codex or Claude Code).
- Only files that differ from the repository are put in the task, which must fit the 64 KiB coding-task limit ([`document_too_large_for_agent`](errors/document-too-large-for-agent.md)).
- See [Send comment threads to a coding agent](comment-threads-and-agents.md).

### Limits

- 40 KB recommended and 512 KB hard per board ([`board_too_large`](errors/board-too-large.md)).
- 2 MiB per version ([`document_too_large`](errors/document-too-large.md)), and 50 boards.
- 1 MiB per MCP request. Create a larger design from a repository. Update it over MCP with `publish_version` and `merge: true`, so only the changed files travel, or in the editor, or by sending threads to its agent.

### Security

Boards are sanitised on every write and shown only in sandboxed frames that cannot run script. The design page's policy allows inline styles but never scripts. See [Security](../docs/documents.md#security).

## Over MCP

### Create one

`create_document` with `kind: "design"` and either:

- `files`: a map of path to text (`manifest.json`, `boards/<id>.html`, optional `brand.md`), following the [board format](design-boards-format.md); or
- a coding `agentId`, `repository`, `path` (the directory with `manifest.json`; `.` for the root) and `baseRef`, with no `files`. Wardby imports the design from that directory at that branch.

Then:

- The result has the `documentId`, `url` and any `warnings` (scripts removed, a board over 40 KB).
- A document or design can only be linked to a repository its agent is already authorized for. Importing from a repository only creates a design.
- Publish changes with `publish_version`: a full `files` map, or `merge: true` with only the files that changed. With `merge`, add `manifest.json` when boards are added or removed; every other file is kept from `baseNumber`. The result lists `changedFiles`.
- Read a design with `get_document`. In a client that supports MCP Apps it also shows as a card (help article _Documents in Claude_).
- A request is at most 1 MiB, so a design whose changed files exceed that cannot be updated over MCP. Change it in the editor, or send its threads to the agent.

## Related

- [Board format v1](design-boards-format.md)
- [Exporting designs and documents](document-exports.md)
- [Documents](documents.md)
- [Review and approve documents](document-review.md)
- [Send comment threads to a coding agent](comment-threads-and-agents.md)

See also [Low-power mode](low-power-mode.md) (the export renderer sleeps when idle).
