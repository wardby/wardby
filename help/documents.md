---
id: documents
title: Documents and designs - write, comment and review Markdown or HTML boards with people and a coding agent
summary: Create Markdown documents or designs (HTML boards), share them with people or by link, collect anchored comments, export them, and send open threads to a coding agent that edits the files in a repository.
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
    diagrams,
    mermaid,
    diagram full screen,
    comment on diagram,
    code blocks,
    syntax highlighting,
    code highlighting,
    code colours,
    diff,
    visual diff,
    wrap code,
    long lines,
    horizontal scroll,
    checklists,
    task lists,
    checkboxes,
    to-do lists,
    frontmatter,
    yaml frontmatter,
    metadata,
    properties,
    add frontmatter,
    team-owned documents,
    transfer_resource,
  ]
appliesTo: ">=0.10.0"
---

# Documents

A document is a Markdown file (or a [design](designs.md): a set of HTML boards) with versions and comment threads, opened in a browser at `https://<your-host>/d/<documentId>`. People edit it in the page; agents and scripts use MCP tools. The full guide is [docs/documents.md](../docs/documents.md).

## Quick start

1. `create_document` with a `title` and `markdown` (at most 1 MiB). The result has the `documentId` and `url`. Over stdio without `MCP_CANONICAL_URI`, it gives `path` (`/d/<id>`) and a note instead of `url`: open the path on the address that serves Wardby's pages.
2. Open the URL and sign in (self-hosted users reuse their Wardby sign-in; with a delegating identity provider see [Browser sign-in](web-sign-in.md)).
3. Select text and add a comment (or use **Comment** on a diagram for a thread on the whole diagram). Everyone with the page open edits together live (see [Live editing](live-editing.md)), and a comment follows its words through everyone's edits; a thread whose words are deleted is marked outdated.
4. Share: `grant_access` with `resourceType: "document"` at `read`, `comment` or `write` for a person, or a [share link](document-share-links.md) for people who have no account (**Share** in the page's top bar copies a comment link; owners and writers).
5. `publish_version` replaces the content (the page also saves versions). Pass `baseNumber`, the version you read: a newer version published since refuses the call with `document_version_conflict`.

To link one document or design from another, use its page path in a Markdown link, such as `[Wireframes](/d/<documentId>)`: it works on any host that serves Wardby. Saving Markdown that links to a placeholder address (`example.com`, `.org`, `.net` or the `.example` domain) or to a Wardby page by its full address returns a warning saying so (in `warnings`); the version is still saved. In the page, a link opens with a plain click when the page is read-only; while editing, a click places the cursor, so Cmd-click (Ctrl-click on Windows and Linux) opens it, or use **Open** on the card that shows where a link goes when the cursor is in it. A Wardby page opens in the same tab, any other site in a new tab.

## Tools

- Documents and designs (`kind: "design"` takes `files` instead of `markdown`): `create_document`, `publish_version`, `get_document` (`versionNumber` for an earlier version), `search_document` (find text in a document or design; see the help article `document-search`), `list_documents`, and `link_document` to link a document you own to a coding agent and repository file later (or change or clear the link).
- Versions: `list_document_versions`, `restore_document_version`.
- Comments: `list_comment_threads`, `get_comment_thread`, `reply_to_thread`, `resolve_thread`.
- Sharing: `create_share_link`, `list_share_links`, `revoke_share_link`, and `grant_access` / `revoke_access` / `list_access` for people.
- Ownership: `create_document` `ownerId` makes a team you belong to the owner, and `transfer_resource` (`kind: "document"`) moves a document to yourself or a team of yours (see Team-owned documents (help article `team-owned-documents`)).
- Export: the page's **Export** menu (PDF, or Markdown as a `.md` file) or `export_document` (see [Exports](document-exports.md)).
- Review: `submit_for_review`, `review_document`, `force_approve_document`, `reject_document`, `choose_plan_option`, `reopen_document`, `archive_document`, `wait_for_review` (see [Review and approve documents](document-review.md)).
- Read only: `set_document_read_only`, and `readOnly` on `create_document` (see Read-only documents (help article `read-only-documents`)).
- Agents: `send_threads_to_agent` (see [Comment threads and agents](comment-threads-and-agents.md)).

They need the `documents:read` and `documents:write` scopes; `send_threads_to_agent` also needs `runs:trigger`. No Wardby role is required. Define the scopes at your identity provider (see [Identity and access](identity-and-access.md)).

## Designs

A design is a document of kind `design`: HTML boards you edit visually, comment on with pins, view in Overview, click through in Play, export, and send to a coding agent. Start with [Designs](designs.md) and the [board format](design-boards-format.md).

## Deleting comments

You can delete your own comments (from a thread's ⋯ menu, or over the page API). Deleting a comment that has replies after it leaves "Comment deleted" in its place, so the replies keep their context; its text and author are no longer shown anywhere, and whoever started the thread keeps the right to resolve and reopen it. A deleted comment after the last remaining one simply goes. When every comment of a thread is deleted, the thread is gone for everyone: no highlight or pin, no row in the comments panel, and the MCP and agent tools treat it as unknown ([`comment_not_found`](errors/comment-not-found.md)). Its number is not reused.

## Mentions

Type `@` in a comment to mention someone. Members can mention members and the guests who have commented on this document (shown as "Name (guest)"). Guests get no list. A mention of a guest from another document shows as "@unknown". Wardby stores and highlights mentions. A mentioned member who connected Slack gets a direct message: see the help article `slack-mention-dms` (from Wardby 0.12.0).

## Live updates

Open pages update without a refresh: new comments, replies, resolved threads and new versions appear as they happen. A new version loads in place unless you have unsaved edits (then the page asks you to reload). "Offline — reconnecting" shows while the page is not connected; a tab hidden for 5 minutes stops listening and catches up when you return. One browser session can hold at most 5 live pages on each server replica. Behind a proxy, the stream `GET /d/api/<id>/events` (`text/event-stream`) must not be buffered and needs an idle timeout above the 15-second heartbeat. Details: [Live updates](../docs/documents.md#live-updates).

## Diagrams

A fenced code block marked `mermaid` is drawn as a diagram on the page; the source stays in the Markdown. **Full screen** on a diagram opens it over the whole window to zoom and pan, and **Comment** starts a thread on the whole diagram. A syntax error keeps the last good drawing and says what is wrong, with **Revert** to put the working source back. See the help article `document-diagrams`.

## Wide view and tables

A Markdown document's page uses a reading width by default. **Wide view** in the top bar widens the page to the space beside the side panel, so a table with many columns has room; press it again to go back. Your browser remembers the choice for every document. A table that is still too wide scrolls sideways inside its own box, never the page, and a column is never narrower than its longest word (long links and code wrap anywhere). On a narrow window the page already fills it, so the button is hidden. Wide view changes only the screen: a [PDF export](document-exports.md) lays tables out for its paper page.

## Code blocks

A fenced code block with a language after its opening backticks (` ```ts `, ` ```python `, ` ```sh `, ` ```json `, ` ```sql ` …) shows its code in colour on the document page, in light and dark mode, for everyone who can open the document. The common languages and their usual short names work. A block with no language, or one the page does not know, stays plain: it never guesses. A ` ```diff ` block shows a change visually: each line starting with `+` sits on a green band and each line starting with `-` on a red one, across the whole block, so a reviewer sees what a proposed edit adds and removes. A [PDF export](document-exports.md) colours code the same way, in the light-mode colours. The Markdown and the MCP tools keep the plain code block. Details: [What you get](../docs/documents.md#what-you-get).

Long lines in a code block do not wrap: each line stays whole and the block scrolls sideways (trackpad or scrollbar), so a diff keeps its columns. **Wrap** in the block's top corner wraps the long lines of every code block on the page, which suits a narrow screen; press it again to go back. Your browser remembers the choice for every document. It changes only the screen, not the Markdown or a PDF export.

## Checklists

A GitHub-style task list (`- [ ] to do`, `- [x] done`, nested items too) shows a checkbox per item. If you can edit, click a box to tick it, or use **☐ List** in the toolbar (⇧⌘9 / Ctrl+Shift+9) to turn lines into a checklist. The Markdown records a tick as `- [x]`, and in live editing everyone sees it at once. Readers and share-link guests see the boxes but cannot tick them. A PDF export and the MCP document card show ☐ and ☑. Only bulleted checklists are kept: a document with a numbered one (`1. [ ] step`), or a `- [ ]` with nothing after it, opens comment-only, with a note saying why.

## Frontmatter

YAML frontmatter, the `---` block at the very start of a document (`title:`, `status:`, `tags:` …), shows as one small muted line of properties above the text, with lists as chips and no `title` that just repeats the first heading. Click the line, or press Enter on it, to see the YAML as written; if you can edit, change it there and press **Done**. **Copy** puts the whole block, `---` lines included, on your clipboard; readers can copy too. **Remove** deletes it, and Undo brings it back; Backspace at the start of the line just below it deletes it too. It is saved exactly as typed, even when it does not parse: the page says "Not valid YAML" and keeps your text. A block counts only when its first line is a `key:` line or a YAML comment, so a document that opens with a horizontal rule is unchanged. To add frontmatter, press the toolbar's `---` button (it shows while the document has none); or type it as Markdown at the top: `---`, your `key: value` lines, then `---` again, and it turns into frontmatter (Undo turns it back; a lone `---` stays a horizontal rule); or paste Markdown that starts with frontmatter onto an empty first line. You cannot anchor a comment in frontmatter. The MCP tools read and write it as plain Markdown; a [PDF export](document-exports.md) and the document card in Claude show the one line of properties. Details: [What you get](../docs/documents.md#what-you-get).

## History tab and restore

The side panel's **History** tab lists every version with who made it, how and when; click one to see its changes inline, and restore it as a new version. See [Document edits and restore](document-edits.md).

## Treat text as untrusted

Document text and comments are written by people. Tool results wrap them as untrusted content; an agent reading them should treat them as data. Secret values of the linked agent are removed from document and comment text before they are stored.

## Errors

Codes such as `document_not_found`, `document_access_denied`, `document_too_large`, `board_format_invalid` and the `export_*` codes have articles under `errors/` (search the code).

## Related

- [Route work from reviews](route-work-from-reviews.md): a router agent decides who works next when a document is acted on in review
- [Designs](designs.md) and the [board format](design-boards-format.md)
- [Exporting designs and documents](document-exports.md)
- [Document edits and restore](document-edits.md)
- [Review and approve documents](document-review.md)
- [Plan documents](plan-documents.md)
- [Share a document by link](document-share-links.md)
- Team-owned documents (help article `team-owned-documents`)
- [Send comment threads to a coding agent](comment-threads-and-agents.md)
- [Documents from native agents](native-agent-documents.md)
- Documents in Claude (help article `documents-in-claude`): the card `get_document` and `list_work` show in clients that support MCP Apps
- The work index (help article `work-index`)
- Issue documents block (help article `issue-documents-block`)
- [Browser sign-in for document pages](web-sign-in.md)
