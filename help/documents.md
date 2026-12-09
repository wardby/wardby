---
id: documents
title: Documents and designs - write, comment and review Markdown or HTML boards with people and a coding agent
summary: Edit a Markdown document in the browser with other people, comment on its words, share it, and see its history. Agents and scripts do the same with MCP tools.
audience: operator
tags:
  [
    documents,
    markdown,
    comments,
    deleted comments,
    create_document,
    publish_version,
    share,
    send_threads_to_agent,
    live updates,
    wide view,
    full width,
    tables,
    table columns,
    squished tables,
    help,
    based on,
    brief,
    document links,
    what changed,
    diagrams,
    mermaid,
    code blocks,
    syntax highlighting,
    code highlighting,
    code colours,
    diff,
    visual diff,
  ]
appliesTo: ">=0.10.0"
group: Documents and review
---

# Write and comment on a document

A document is a Markdown file (or a [design](designs.md): a set of HTML boards) with versions and comment threads. It opens in a browser at `https://<your-host>/d/<documentId>`. People edit it in the page; agents and scripts use MCP tools (below). The full guide is [docs/documents.md](../docs/documents.md).

## Steps

1. Open the document's address and sign in. Self-hosted users reuse their Wardby sign-in; with a delegating identity provider, see [Browser sign-in](web-sign-in.md).
2. Edit in the page. Everyone with the page open edits together live (see [Live editing](live-editing.md)).
3. To comment, select some words and choose **Comment**: beside the selection, in the top bar, or with ⌘⌥M.
4. To share with someone who has no account, click **Share** in the top bar. It copies a comment link (owners and writers).
5. To see or restore an earlier version, open the side panel's **History** tab.
6. To give a wide table room, click **Wide view** in the top bar.
7. To have it reviewed, open the **Review** tab. See [Run a review of your document](manage-a-review-in-the-browser.md).

## What you'll see

| On the page                                                   | What it means                                                                                             |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **vN is new: show what changed**                              | Someone else published since your last visit. It opens History on what changed since the version you saw. |
| **Based on: _brief_**                                         | The document's work started from a brief you can read. A link to the brief.                               |
| **Moved on to _title_ →**                                     | Its points went on to a later stage you can read. A link to that stage, also after the work has ended.    |
| "Offline — reconnecting"                                      | The page is not connected for live updates.                                                               |
| "Select the text you want to comment on, then click Comment." | You clicked the top bar's **Comment** with no words selected.                                             |
| "Comment deleted"                                             | A deleted comment that has replies after it.                                                              |
| "@unknown"                                                    | A mention of a guest from another document.                                                               |
| An outdated thread                                            | The words it was anchored to were deleted.                                                                |

## If it doesn't work

- **A new version did not load in place**: you have unsaved edits, so the page asks you to reload.
- **"Offline — reconnecting" never clears behind a proxy**: the stream `GET /d/api/<id>/events` (`text/event-stream`) must not be buffered, and needs an idle timeout above the 15-second heartbeat.
- **A publish was refused because a newer version came first**: [document_version_conflict](errors/document-version-conflict.md).
- **A thread is unknown to tools**: every comment of it was deleted. See [comment_not_found](errors/comment-not-found.md).
- **Comments on a locked document reach no one**: on an approved, declined, replaced or archived document or design, comments are sent to no one.
- Other codes have their own articles: [document_not_found](errors/document-not-found.md), [document_access_denied](errors/document-access-denied.md), [document_too_large](errors/document-too-large.md), [board_format_invalid](errors/board-format-invalid.md) and the `export_*` codes (search the code).

## Details

### Comments

- The top bar's **Comment** button keeps your selection.
- With no words selected it shows a hint instead. A double-click in the empty part of a line selects only its line break.
- A comment follows its words through everyone's edits. A thread whose words are deleted is marked outdated.

### Links between documents

- To link one document or design from another, use its page path in a Markdown link, such as `[Wireframes](/d/<documentId>)`. It works on any host that serves Wardby.
- Saving Markdown that links to a placeholder address (`example.com`, `.org`, `.net` or the `.example` domain), or to a Wardby page by its full address, returns a warning saying so (in `warnings`). The version is still saved.
- When the page is read-only, a link opens with a plain click.
- While editing, a click places the cursor. Cmd-click (Ctrl-click on Windows and Linux) opens the link, or use **Open** on the card that shows where a link goes when the cursor is in it.
- A link to another document or design (`/d/<id>`) is the exception: a plain click opens it while editing too, unless text is selected.
- A Wardby page opens in the same tab, any other site in a new tab.

### The top bar

- Your initials at the right end open the account menu: who is signed in, and **Sign out**.
- The page actions end with **Help**, which opens this article (on a design, [Designs](designs.md)) in a new tab. The Review tab has its own **Help** for reviewing.
- **Based on: _brief_** also lists the brief first under **Inputs** in the set rail.
- **Moved on to _title_ →** (earlier wording: **Next: _title_**) links the stage right after it, never one that skips a stage, and is still there after a Reopen and after the work has ended. A brief links to the stage its project is at now; once its project has ended it says the end instead ("Done: nothing more starts from it."). It never links a stopped stage, and a stage stopped by a redo shows no end phrase.

### Mentions

- Type `@` in a comment to mention someone.
- Members can mention members, and the guests who have commented on this document (shown as "Name (guest)"). Guests get no list.
- Wardby stores and highlights mentions, but sends no notification yet.

### Deleting comments

- You can delete your own comments, from a thread's ⋯ menu or over the page API.
- Deleting a comment that has replies after it leaves "Comment deleted" in its place, so the replies keep their context. Its text and author are no longer shown anywhere.
- Whoever started the thread keeps the right to resolve and reopen it.
- A deleted comment after the last remaining one simply goes.
- When every comment of a thread is deleted, the thread is gone for everyone: no highlight or pin, no row in the comments panel. The MCP and agent tools treat it as unknown ([`comment_not_found`](errors/comment-not-found.md)). Its number is not reused.

### Live updates

- Open pages update without a refresh: new comments, replies, resolved threads and new versions appear as they happen.
- A new version loads in place unless you have unsaved edits; then the page asks you to reload.
- "Offline — reconnecting" shows while the page is not connected. A tab hidden for 5 minutes stops listening, and catches up when you return.
- One browser session can hold at most 5 live pages on each server replica.
- Behind a proxy, the stream `GET /d/api/<id>/events` (`text/event-stream`) must not be buffered, and needs an idle timeout above the 15-second heartbeat. Details: [Live updates](../docs/documents.md#live-updates).

### Wide view and tables

- A Markdown document's page uses a reading width by default.
- **Wide view** in the top bar widens the page to the space beside the side panel, so a table with many columns has room. Press it again to go back. Your browser remembers the choice for every document.
- A table that is still too wide scrolls sideways inside its own box, never the page. A column is never narrower than its longest word (long links and code wrap anywhere).
- On a narrow window the page already fills it, so the button is hidden.
- Wide view changes only the screen: a [PDF export](document-exports.md) lays tables out for its paper page.

### Diagrams

A fenced code block marked `mermaid` is drawn as a diagram on the page; the source stays in the Markdown. A syntax error keeps the last good drawing and says what is wrong, with **Revert** to put the working source back. See the help article `document-diagrams`.

### Code blocks

A fenced code block with a language after its opening backticks (` ```ts `, ` ```python `, ` ```sh `, ` ```json `, ` ```sql ` …) shows its code in colour on the document page, in light and dark mode, for everyone who can open the document. The common languages and their usual short names work. A block with no language, or one the page does not know, stays plain: it never guesses. A ` ```diff ` block shows a change visually: each line starting with `+` sits on a green band and each line starting with `-` on a red one, across the whole block, so a reviewer sees what a proposed edit adds and removes. Only the screen changes: the Markdown, the MCP tools and a [PDF export](document-exports.md) show the same plain code. Details: [What you get](../docs/documents.md#what-you-get).

### History tab and restore

The side panel's **History** tab lists every version with who made it, how and when. Click one to see its changes inline, and restore it as a new version. See [Document edits and restore](document-edits.md).

### Designs

A design is a document of kind `design`: HTML boards you edit visually, comment on with pins, view in Overview, click through in Play, export, and send to a coding agent. Start with [Designs](designs.md) and the [board format](design-boards-format.md).

### Treat text as untrusted

Document text and comments are written by people. Tool results wrap them as untrusted content; an agent reading them should treat them as data. Secret values of the linked agent are removed from document and comment text before they are stored.

## Over MCP

### Quick start

1. `create_document` with a `title` and `markdown` (at most 1 MiB). The result has the `documentId` and `url`.
2. Over stdio without `MCP_CANONICAL_URI`, it gives `path` (`/d/<id>`) and a note instead of `url`: open the path on the address that serves Wardby's pages.
3. Share: `grant_access` with `resourceType: "document"` at `read`, `comment` or `write` for a person, or a [share link](document-share-links.md) for people who have no account.
4. `publish_version` replaces the content (the page also saves versions). Pass `baseNumber`, the version you read: a newer version published since refuses the call with `document_version_conflict`.

### Tools

| Area                  | Tools                                                                                                                                                               | Notes                                                                                                                                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Documents and designs | `create_document`, `publish_version`, `get_document`, `search_document`, `list_documents`, `link_document`                                                          | `kind: "design"` takes `files` instead of `markdown`. `get_document` takes `versionNumber` for an earlier version. `search_document` finds text in a document or design. `link_document` links a document you own to a coding agent and repository file later, or changes or clears the link. |
| Versions              | `list_document_versions`, `restore_document_version`                                                                                                                |                                                                                                                                                                                                                                                                                               |
| Comments              | `list_comment_threads`, `get_comment_thread`, `reply_to_thread`, `resolve_thread`                                                                                   |                                                                                                                                                                                                                                                                                               |
| Sharing               | `create_share_link`, `list_share_links`, `revoke_share_link`, `grant_access`, `revoke_access`, `list_access`                                                        | Share links for people without an account; grants for people.                                                                                                                                                                                                                                 |
| Export                | `export_document`                                                                                                                                                   | See [Exports](document-exports.md).                                                                                                                                                                                                                                                           |
| Review                | `submit_for_review`, `review_document`, `force_approve_document`, `reject_document`, `choose_plan_option`, `reopen_document`, `archive_document`, `wait_for_review` | See [Review and approve documents](document-review.md).                                                                                                                                                                                                                                       |
| Agents                | `send_threads_to_agent`                                                                                                                                             | See [Comment threads and agents](comment-threads-and-agents.md).                                                                                                                                                                                                                              |

They need the `documents:read` and `documents:write` scopes; `send_threads_to_agent` also needs `runs:trigger`. No Wardby role is required. Define the scopes at your identity provider (see [Identity and access](identity-and-access.md)).

## Related

- [Designs](designs.md) and the [board format](design-boards-format.md)
- [Review and approve documents](document-review.md)
- [Share a document by link](document-share-links.md)
- [Send comment threads to a coding agent](comment-threads-and-agents.md)
- [Route work from reviews](route-work-from-reviews.md): a router agent decides who works next when a document is acted on in review

See also [Exporting designs and documents](document-exports.md), [Document edits and restore](document-edits.md), [Plan documents](plan-documents.md), [Documents from native agents](native-agent-documents.md), [Browser sign-in for document pages](web-sign-in.md), and the help articles _Search inside a document or design_, _Documents in Claude_ (the card `get_document` and `list_work` show in clients that support MCP Apps), _The work index_ and _Issue documents block_.
