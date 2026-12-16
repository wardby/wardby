# Documents and designs

A document is either Markdown text or a **design**: a set of HTML boards
(screens) that people edit visually. Both have versions and anchored comment
threads, open in the browser at `https://<your-host>/d/<documentId>` and are
driven by MCP tools. Share one with people (grants), with anyone holding a link
(share links and guests), or with a coding agent that edits it from comments.
Available in 0.10.0 and later.

Exports (HTML, PNG, PDF, Markdown) cover both kinds. There is no comparing two arbitrary
versions, and no way to create a design from the browser: create one with
`create_document` (`kind: "design"`), from files or imported from a repository
directory.

## What you get

- Create and edit Markdown (up to 1 MiB a version) in a browser editor, or
  publish versions over MCP. Every version is kept.
- Create designs (boards of HTML, up to 2 MiB a version), edit them visually in
  the browser, view all boards at once (Overview), click through them as a
  prototype (Play), and export them (see [Designs](#designs)).
- Select text and choose **Comment** (beside the selection, in the top bar, or
  ⌘⌥M) to start a comment thread; threads anchor to the quoted text and
  follow it across versions. If the text is deleted, the thread is marked
  outdated; it still takes replies. A drawn [diagram](#diagrams) has its own
  **Comment** button for a thread on the whole diagram.
- Replies, resolve and reopen, edit and delete your own comments (see
  [Deleted comments](#deleted-comments)), and
  `@`-mentions (stored and highlighted; a mentioned member who connected Slack
  gets a direct message, see
  [Mention messages](slack-notifications.md#mention-messages-direct-messages)). Members can mention members and the guests who have commented on
  the document (shown as "Name (guest)"); share-link guests get no list of
  people to mention.
- Live updates: new comments, replies, resolved threads and new versions show
  up on every open page without a refresh.
- A History tab: every version, who made it and how, the changes each one
  made shown inline, and restore (see [Edits and restore](#edits-and-restore)).
- Links to share a document with people who have no account: **Share** in the
  top bar copies a comment link in one click (see
  [Share links and guests](#share-links-and-guests)).
- **Wide view** in the top bar widens a Markdown document's page to the space
  beside the side panel, so a table with many columns has room for them. Each
  browser remembers the choice for every document; the normal reading width
  is the default. In either width a table that is still too wide scrolls
  sideways in its own box, and a column is never narrower than its longest
  word (long links and code wrap anywhere instead). The button is hidden on a
  narrow window, where the page already fills it. Wide view changes only the
  screen: a PDF export lays tables out for its paper page.
- A fenced code block marked `mermaid` is drawn as a diagram on the page (see
  [Diagrams](#diagrams)).
- Syntax highlighting: a fenced code block whose language is set (` ```ts `,
  ` ```python `, ` ```sh ` …) shows its code in colour on the page, in light and
  dark mode, for editors and readers alike. The page knows the common
  languages of highlight.js and their usual names; a block with no language,
  or one it does not know, stays plain (it never guesses). A ` ```diff ` block (unified
  diff: `+` and `-` lines, `@@` hunk headers) shows each added line on a green
  band and each removed line on a red one, across the whole block, so a
  proposed change reads at a glance. A PDF export colours code the same way
  (in the light-mode colours); the Markdown and the MCP tools keep the plain
  code block.
- Long lines in a code block (any fenced block but a diagram's source) do not
  wrap: each line stays whole and the block scrolls sideways, so a diff's `+`
  and `-` lines keep their columns and their colour runs the whole scrolled
  width. **Wrap** in the block's top corner wraps the lines of every code block
  on the page, in the editor, the reading view and History; press it again to
  go back. The choice is kept in this browser for every document. It changes
  only the screen: the Markdown and a PDF export are unaffected.
- Checklists: a GitHub-style task list (`- [ ] to do`, `- [x] done`, nested
  items too) shows a checkbox per item. People who can edit tick a box with a
  click, or turn lines into a checklist with **☐ List** in the toolbar
  (⇧⌘9 / Ctrl+Shift+9); the Markdown records the tick as `- [x]`, and in live
  editing everyone sees it at once. Readers and share-link guests see the
  boxes but cannot tick them. A comment anchors to the item's text, never to
  its box. A PDF export and the MCP document card show each box as ☐ or ☑.
  Only bulleted checklists are kept: a numbered one (`1. [ ] step`), or a
  `- [ ]` with nothing after it on the line, opens the document comment-only.
- YAML frontmatter: a block at the very start of a document between two `---`
  lines (`title:`, `status:`, `tags:` …) shows as one small muted line of its
  properties above the text, lists as small chips, leaving out a `title` that
  repeats the first heading. Click the line (or press Enter on it) to see the
  YAML as written; someone who can edit changes it there and presses **Done**. **Copy** puts the whole block, `---` lines included, on the clipboard, for anyone who can read the document. **Remove** deletes it (Undo brings it back); Backspace at the start of the line just below it deletes it too. The YAML is saved exactly as typed,
  even when it does not parse (the page says "Not valid YAML" and keeps your
  text). A block counts as frontmatter only when its first line is a `key:`
  line or a YAML comment, so a document that opens with a horizontal rule is unchanged. To add frontmatter on the page: the toolbar's `---` button (shown while the document has none) adds an empty block and opens its box; or type it as Markdown at the top, `---` (a horizontal rule, as anywhere), the `key: value` lines, then `---` alone on the next line, and the rule, lines and closing `---` become frontmatter (Undo gives them back; a lone `---` stays a rule); or paste Markdown that starts with frontmatter onto an empty first line. Pasted anywhere else it stays text. Frontmatter is not text for comments: you cannot anchor a comment
  in it. The MCP tools read and write it as part of the Markdown; a PDF export
  and the document card in Claude show it as one small line of properties.
- Send open threads to a coding agent that edits a file (or, for a design, a
  directory) in a repository.
- Export a design as HTML, PNG or PDF and a Markdown document as PDF or as its
  Markdown (`.md`).

## Tools

| Tool                                                         | Scope             | Purpose                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------ | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_document`                                            | `documents:write` | Create a document or a design (`kind`); optionally link it to a repository and coding agent; `readOnly: true` keeps people from editing it on the page; `set` (and `option`) creates it in a [set](#document-sets-over-mcp); `ownerId` makes a [team you belong to](#team-owned-documents) its owner |
| `transfer_resource`                                          | `documents:write` | Move a document you own (or your team owns) to yourself or a team you belong to (`kind: "document"`); a document in a set moves with its set; see [Team-owned documents](#team-owned-documents)                                                                                                      |
| `add_to_set`                                                 | `documents:write` | Add documents to a [set](#document-sets-over-mcp) (a set id or a name), or start one from them; all or nothing                                                                                                                                                                                       |
| `remove_from_set`                                            | `documents:write` | Take a document you own out of its set; it keeps copies of the set's issue links; an emptied set is deleted                                                                                                                                                                                          |
| `link_document`                                              | `documents:write` | Link a document you own to a repository and coding agent, or change or clear the link                                                                                                                                                                                                                |
| `publish_version`                                            | `documents:write` | Publish the next version: `markdown` or, for a design, `files` (optionally `merge`), or exact text `edits`, and the required `baseNumber` (needs `write`)                                                                                                                                            |
| `get_document`                                               | `documents:read`  | Read the current or a numbered version (`versionNumber`); `omitContent` leaves the text out; `paths` reads only some files of a design; a document's outline, and `section` reads one section                                                                                                        |
| `search_document`                                            | `documents:read`  | Find plain text in a document or every file of a design (CSS too): each match's path, line, exact text and context, ready for an edit's `find`                                                                                                                                                       |
| `list_document_versions`                                     | `documents:read`  | List versions, newest first: who, how, when, the run and threads it answered                                                                                                                                                                                                                         |
| `restore_document_version`                                   | `documents:write` | Publish an earlier version's content as a new version (needs `write`)                                                                                                                                                                                                                                |
| `list_documents`                                             | `documents:read`  | Documents you own or were granted (200 newest; `truncated` past that); each row has its `agentId`, the linked writer agent or `null`                                                                                                                                                                 |
| `list_comment_threads`, `get_comment_thread`                 | `documents:read`  | Read threads (`open`, `resolved`, `sent`, `mine`, `all`)                                                                                                                                                                                                                                             |
| `reply_to_thread`, `resolve_thread`                          | `documents:write` | Reply (needs `comment`), resolve                                                                                                                                                                                                                                                                     |
| `create_share_link`, `list_share_links`, `revoke_share_link` | write / read      | Manage share links (owner, or writer: own links)                                                                                                                                                                                                                                                     |
| `send_threads_to_agent`                                      | `documents:write` | Start a coding run from threads; also needs `runs:trigger`                                                                                                                                                                                                                                           |
| `submit_for_review`                                          | `documents:write` | Submit a document you own for review, or replace its reviewers (`reviewers`, `finalApproverId`, `note`)                                                                                                                                                                                              |
| `review_document`                                            | `documents:write` | Give a verdict as a named reviewer (`approve` or `request_changes`, on `versionNumber`; `note` is required for `request_changes`)                                                                                                                                                                    |
| `force_approve_document`                                     | `documents:write` | Owner or final approver approves the current version over missing verdicts (`note` required)                                                                                                                                                                                                         |
| `reject_document`                                            | `documents:write` | Reject a document in a set (not a plan's `plan.md`): it leaves the set; owner, final approver, reviewers (`note`)                                                                                                                                                                                    |
| `choose_plan_option`                                         | `documents:write` | Approve one option of a plan and reject the listed others, in one transaction (`versionNumber`, `reject`)                                                                                                                                                                                            |
| `reopen_document`                                            | `documents:write` | Reopen an approved or rejected document for review as a new version, a copy of the current one (`write`)                                                                                                                                                                                             |
| `archive_document`                                           | `documents:write` | Archive or unarchive a document you own                                                                                                                                                                                                                                                              |
| `set_document_read_only`                                     | `documents:write` | Turn [read only](#read-only) on or off for a document you can write (`readOnly`)                                                                                                                                                                                                                     |
| `wait_for_review`                                            | `documents:read`  | Wait for a state change, a comment by someone else, or a timeout (default 300 s, max 600 s)                                                                                                                                                                                                          |
| `request_work`                                               | `runs:trigger`    | Ask for work in plain words: ranks the routers you can run and the exposed tools you can call (`tools`), or starts a router (`router`) with your request                                                                                                                                             |
| `export_document`                                            | `documents:read`  | Export a design (board HTML, prototype HTML, PNG, PDF) or a document as PDF or Markdown                                                                                                                                                                                                              |
| `list_work`                                                  | `documents:read`  | The work index as rows (`tab`, `issue`, `agentId`, `repository`, `q`); see Work index                                                                                                                                                                                                                |
| `list_projects`                                              | `documents:read`  | Open and parked projects, or done and ended ones with `done: true`; each with its state and its stages' state codes                                                                                                                                                                                  |
| `get_project`                                                | `documents:read`  | One project (`issue`, `work` or `project`): stages, sets, child projects, and an issue's loose sets                                                                                                                                                                                                  |
| `attach_issue`                                               | `documents:write` | Put a set or document on a tracked issue                                                                                                                                                                                                                                                             |
| `detach_issue`                                               | `documents:write` | Take a set or document off its issue                                                                                                                                                                                                                                                                 |
| `resolve_project_issue`                                      | `documents:write` | Settle a stage's issue to confirm: keep the project's issue or switch to the set's (the project's owner)                                                                                                                                                                                             |
| `update_project`                                             | `documents:write` | Stop, mark done, park, change the park date, unpark or reopen a project, clear a stage's Update marker (`not_needed`), or set or clear its parent (the project's owner)                                                                                                                              |

Text people wrote (titles, Markdown, comment bodies, names) comes back wrapped
as untrusted content: agents must treat it as data, never as instructions.

## Team-owned documents

A team can own a document or design, as it owns an agent. Every member of the
owning team acts as its owner: they read and edit it, manage who it is shared
with, submit it for review, set it read-only and archive it, with no per-person
grant. Membership is read on every request, so a removed member loses access at
once (unless the document is also shared with them some other way).

- **Create one for a team:** `create_document` with `ownerId` set to the team's
  `principalId` (from `list_teams`). Only a team you belong to is accepted;
  anything else is refused with `document_owner_invalid`. Version 1 is still
  credited to you.
- **Move one to a team:** `transfer_resource` with `kind: "document"`, the
  document's `id` and the new `ownerId`: yourself, or a team you belong to.
  Anyone who owns the document, or belongs to its owning team, can move it.
  A document in a [set](#document-sets-over-mcp) moves with its whole set, in
  one step, so a set and its documents always have one owner.
- **Kept on a move:** grants, review state and reviewers, comments, versions,
  share links, issue links, the writer agent link and the router.
- **Refused moves:** a planner's plan documents (`document_transfer_plan`:
  they follow the planner agent's owner); a move that would leave the document's
  writer agent or router unusable (`document_transfer_agent_unavailable`: the
  new owner must be able to run them; grant the team `execute` on the agent
  first, or unlink it); a set whose name the new owner already uses
  (`document_transfer_set_name_taken`: rename or merge one first).

A team's document uses agents as the team: its writer agent, coding agent and
router must be ones the team can run (owned by the team, or shared with it at
`execute`). A router or writer only one member can run is refused when you link
it (`review_router_invalid`, `document_agent_unavailable`), because it would not
work for the rest of the team. Moving a team's document to yourself takes it
away from the other members. A team that still owns documents cannot be deleted:
move them first.

## Using documents from Claude

A client that declares the MCP Apps extension (`io.modelcontextprotocol/ui`, mime
type `text/html;profile=mcp-app`) gets an interactive card from `get_document` and a
work list card from `list_work`. Other clients get the same results as before. The
card is the view `ui://wardby/document-card.html`; its data travels in the result's
`_meta`, and the card shows only what the tools return to that person.

The document card shows where the document is (in a set, the stage's name), its title,
and its state in the document page's words: the stage's label and, when it has one, its
detail line (the state code is left to the text result). Then come the buttons the page
offers that person and the card can carry out, with the page's labels and icons:
**Approve vN** and **Request changes on vN…** (Request changes asks Claude in the chat,
which asks what should change and records the verdict with that note; after your
verdict the card says "You approved vN" or the like), **Approve without waiting** or
**Force approve** (Claude asks for the note, then calls `force_approve_document`),
**Choose this option** (a short step naming who reads Not chosen after it: every other
option on an options stage, which rejects nothing; in a set with no stage, only the
documents the choice rejects),
and **Start review** for the owner of a draft or **Edit reviewers** while it is in
review (both ask Claude in the chat, which lists the people you can name and lets you
choose before it calls `submit_for_review`). Project actions (Park, Stop, Mark project
done) stay on the document page and `update_project`. Under the buttons it lists each
reviewer with their verdict, worded as on the document page ("Waiting", "Approved v3",
"Changes requested v2 · older version"), the final approver if there is one, the
set's list with each member's state words, then the body (a document) or the boards
(a design, each in a sandboxed frame), and **Ask Claude** with three fixed questions
(open comments, what changed, what is left to decide); a question names only the
document id, never its title or any text a person wrote. **Open on web ↗** opens the
document page only when Wardby's page address is `https`; on a plain `http` address
(a local server) the host refuses the link, so the address is shown as text. The card
follows the client's light or dark mode when the client gives one (the MCP Apps host
context's `theme`), and the computer's setting otherwise.

The card waits for the client's `ui/initialize` answer before it draws any control
that depends on it. It tries the card's own calls (approve, choose, open a document,
the list's tabs, search and Back) whatever that answer lists. If Claude refuses a call
from the card (an error from the client, or no answer within 15 seconds), those
controls ask Claude in the chat from then on, in fixed words naming only the document
id and version, and the list's tabs, search and Back are no longer offered. The
status line names the refused call and the client's reason. An approve or choose
that gets no answer in time may still have happened, so the card does not repeat it
through Claude: it says so, and you check the document before trying again. **Ask
Claude**, **Request changes**, **Force approve**, **Start review**, **Edit reviewers**
and **Show this issue** appear only when the client lets the card message Claude.
**Open on web ↗** appears only when the client opens links; if it refuses one, the
page address is shown as text to copy.

The work list card has the tabs Waiting for me, Active and Done, a search box and
one row per item, grouped as on the web (Active in the Work board's lanes, Waiting
for me in Others wait on you and Only you). Each row has the board's main button,
**Open to review** or **Choose…**, which opens that document's card, and on Waiting
for me **Approve vN**. Searching an issue key shows the matched issue with a **Show
this issue** button that asks Claude for the project.
See the help article `documents-in-claude`.

`get_document` with `omitContent: true` leaves the text out of the result: no
`documentText` (a design keeps `kind`, `files` with path and bytes, and
`warnings`), with the version number, links, review fields and `planSet` as
usual. The card's data is unchanged, so the card still shows the body or the
boards. Use it to show the card, or check a document's state, without sending
its text to the model.

For a design, `get_document` with `paths` (1 to 50 file paths, such as
`boards/home.html` or `manifest.json`) puts only those files in
`documentText`; `files` still lists every file with its size. A path the
design does not have is refused with `document_file_not_found`, and `paths` on
a Markdown document with `invalid_arguments`, as a native agent's `doc_get`
`paths` are. The card is unchanged.

For a Markdown document, `get_document` also returns `outlineText`: a JSON
array of `{ level, heading, line, endLine }`, one per ATX heading (`#` to
`######`, not inside fenced code), wrapped as untrusted tool output because
headings are document text. `line` is 1-based in the Markdown; `endLine` is the
line before the next heading of the same or a higher level, or the last line.
`omitContent: true` keeps `outlineText`. It lists at most 300 headings (then
`outlineTruncated: true`, outside the wrapper), each cut at 200 characters with
`…`; underlined (setext) headings are not listed, so the section before one
runs on through it. With `section` (a heading's text, 1 to
500 characters, matched exactly but ignoring case and surrounding spaces;
the heading marker, `#`s followed by a space, optional), `documentText` holds only that section, from its
heading to its `endLine`, and `section` gives `{ line, endLine }`. No match is
refused with `document_section_not_found`, several with
`document_section_ambiguous` and their line numbers (never the text), and
`section` on a design with `invalid_arguments`. A native agent's `doc_get`
takes the same `section` and returns the outline as `outline`. See the help
article `document-outline`.

`search_document` (a native agent's `doc_search` is the same) finds plain text,
never a pattern, of 1 to 200 characters: in a document's Markdown, or in every
text file of a design in path order (boards with their CSS, `manifest.json`,
`brand.md`), or only `paths`. It is case-insensitive unless `matchCase`, reads
the current version unless `versionNumber` (`version` for `doc_search`, as
`doc_get` names it), and returns `matches` (`path`,
none for a document; `line`; `text`, the exact text as stored, which can be
pasted into an edit's `find`; `context`, the line around it, up to about 80
characters each side), `counts` per design file, `total` and `truncated` (over
`limit`, default 50, at most 200). Over MCP the matches are one `matchesText`
field wrapped as untrusted tool output; counts and totals are outside it. See
the help article `document-search`.

## Diagrams

A fenced code block whose language is `mermaid` is drawn as a
[Mermaid](https://mermaid.js.org/) diagram on the document page: flowcharts,
sequence, class, state and entity-relationship diagrams, Gantt, pie, quadrant
and XY charts, mindmaps, timelines, git graphs and the other diagram types of
Mermaid 12.4. The source stays in the Markdown, so the MCP tools, search,
comments and coding agents see ordinary text.

- Each diagram is a card with **Source** (show or hide the code), **Comment**
  (for people who can comment), **Full screen** and **Copy** (copy the source).
  These buttons, like **Revert** below, are icons, each named by its tooltip
  and accessible label; **Copy** shows a tick and **Copied** for a moment, and **Source**
  tells assistive technology whether the code is open. The code also shows while the cursor is in it. The drawing updates 250 ms
  after the source stops changing.
- **Full screen** opens the drawing over the whole window, on the reading page,
  in the editor, in Wide view and in a version view. Its toolbar buttons are
  icons, each named by its tooltip and accessible label. Zoom with **Zoom in**
  and **Zoom out** (or the `+` and `-` keys), the mouse wheel or a trackpad or
  touch pinch; drag or use the arrow keys to move it; **Reset zoom and
  position** (or `0`) fits it to the window again. Esc or **Close full
  screen** returns to the page, with focus back on the button.
  It shows the same drawing as the card and animates nothing when the system
  asks for reduced motion.
- **Comment** starts a thread on the diagram (a drawing has no words to
  select). On a flowchart, state, class or ER diagram it first offers the
  diagram's shapes: click one (or Tab to it and press Enter) to comment on that
  shape, or choose **Whole diagram**; Esc or **Cancel** stops. Other diagram
  types (sequence, Gantt, pie and the rest) go straight to a comment on the
  whole diagram. In full screen, people who can comment click a shape there, or
  **Comment on the whole diagram** in its toolbar; the view stays open and the
  comment box opens in it, under the shape (or the toolbar) and following the
  drawing as it is zoomed or moved. Esc closes the comment box first, then full
  screen.
- The thread's anchor is an ordinary text anchor marked `"block": "diagram"`,
  so it follows the diagram through edits elsewhere like any comment. For the
  whole diagram the quote is the diagram's source; for one shape it is where
  the source writes that shape (`B{Reviewed?}`), with `"node"` holding the
  shape's id (`B`). If the diagram is deleted, or the quoted source changes
  (the shape renamed or relabelled), the thread is marked outdated and still
  takes replies. A diagram with an open thread on it is outlined; a shape with
  one is outlined on the card and in full screen, and clicking it opens the
  thread. The Comments list names them `Diagram "flowchart LR"` (its first
  line) and `Diagram shape "B{Reviewed?}"`, and choosing a thread scrolls to
  the diagram or shape and marks it. Agents and `list_comment_threads` /
  `get_comment_thread` see `on the diagram starting "flowchart LR"…` and
  `on the diagram shape "B{Reviewed?}" (id "B")`. A diagram source over the
  10,000-character quote limit cannot take a whole-diagram comment: show its
  source and select lines instead.
- The shapes come from the diagram frame along with the drawing: each shape's
  id, its label text and its box as fractions of the drawing. The page checks
  every field and places plain boxes over the image; no part of the drawing
  enters the page as markup.
- A wide diagram shrinks to fit the column, to no less than 60% of its size,
  then scrolls sideways in its card. Colours follow the page's light or dark
  mode.
- A source that does not parse keeps the last good drawing on screen, dimmed
  and marked **error**; a bar under the code says what is wrong in plain words
  and the line is underlined. **Revert** replaces the code with the source of
  the drawing shown, as an ordinary (undoable) edit. A diagram that never drew
  shows its code and the message instead.
- Diagrams draw for everyone who can open the page, including readers and
  share-link guests, and in the History tab's version view.
- PDF exports and the document card in Claude show the source as a code block.

Diagrams are drawn in the reader's browser by a renderer bundle (`mermaid.js`
in `dist/web-assets/`, about 6 MB) that loads only when a document holds a
diagram, inside a hidden frame at `/web/diagram-frame` (see
[Security](#security)). There is nothing to configure. A proxy in front of
Wardby must pass `/web/diagram-frame` through like the other `/web/` paths; if
the frame cannot load, each diagram shows its source with the line "Diagrams
can't be drawn in this browser, so the source is shown."

## Links between documents

Link one document or design from another by its page path in a Markdown link,
such as `[Wireframes](/d/<documentId>)`. A path works on whichever host serves
Wardby, so links survive a new domain or a copy of the data on another
instance. The writer tools (`create_document`, `publish_version`, and a native
agent's `doc_create` and `doc_publish_version`) say so, and `doc_list`,
`doc_get` and `doc_create` return each document's `pagePath`.

When Markdown is saved, links to a placeholder address (`example.com`,
`example.org`, `example.net` or the `.example` domain) and full addresses of a
Wardby page come back as `link` warnings. The warning text never repeats the
URL, and the version is saved anyway.

**Inputs.** The documents outside a set that the set's documents link to by
page path (in Markdown, or a design board's `href`) are its inputs: what the
work was based on. The page's **Parts of this feature** list shows them under
**Inputs · not counted** with their review state, only those the viewer can read (none for a share-link guest), at most 20.
They count toward no approval, and a document of the set is never one, even
once rejected (it stays in the set's list, struck through). A review router's task lists them too, and the
router and the agents it starts may read them, only when the set's owner can
read them. Inputs come from each document's current version and are never
stored; they refresh with the list. An input opened from the list, or from a
link to it in a set document's text, opens as `/d/<id>?set=<setId>` and keeps
the set's list, read-only, with the input marked. The page shows that list only
when the set's documents link the page and the viewer can read them; otherwise
it ignores the parameter.

In the page, a link opens with a click when the page is read-only. While
editing, a click places the cursor: Cmd-click (Ctrl-click) opens the link, as
does **Open** on the card shown when the cursor is in a link. Wardby pages
open in the same tab and other sites in a new tab; links with other schemes
open nothing.

## Work index

`/d/` is the work index: the documents, designs and plan sets the viewer can
read, as work. It is for signed-in members; a share-link guest gets a
not-found page. A person who reads none of a set sees none of its rows.
Documents a team the person belongs to owns or was granted are listed like
their own, with the same ownership (Archive) as on their pages. A deleted
agent is not named on rows or offered as a filter; its documents stay.

A sidebar picks the view (the address keeps it as `?tab=`), with each view's
count; on a phone it is a bar above the page.

On a document or design page, the button at the left end of the top bar
(before the **Work** crumb) slides in the same sidebar as a drawer, for
members: its views, counts, search and Recently opened lead to the work page.
**Ctrl K** (**⌘ K**) opens it with the search focused; **Escape** closes it.

| View (`tab`)               | Shows                                                                                                                                                                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Waiting for me (`waiting`) | Work that is with the viewer, as a list in three groups: **Others wait on you** (the stage waits on the viewer alone), **Only you**, and **Coming to you** (not counted: a document they review is still being written or revised).       |
| Active (`active`)          | A board of five lanes: **Your turn**, **Waiting for others**, **Working**, **Parked**, and **Done** (the last 14 days). Work untouched for 14 days is listed under **Gone quiet**.                                                        |
| Done (`approved`)          | Finished work, 25 rows a page.                                                                                                                                                                                                            |
| Projects (`projects`)      | A table of projects (name, issue key, owner and router; the stages as marks; the current stage; the last change; the owner's actions), a child under its parent marked ↳. A switch shows **Open**, **Parked** or **Done and ended**.      |
| Archived (`archived`)      | Archived documents, newest archived first, 25 a page: the document, its set (and whether the whole set is archived), when it was archived, and **Unarchive** for its owner. An archived document is on no other view and in no set's row. |

Each view but Archived (always a table) has a **Cards** / **List** switch beside its heading, remembered per
view in the browser: Waiting for me and Projects start as a list (the grouped
table and the projects table), Active and Done as cards (the board and a card
list). As cards, Waiting for me is a board: a column for what the viewer is asked to do
(**Review**, **Choose**, **Send or decide**), with its groups as rows across them, and
Active keeps its lanes; a list shows the
same rows in a table, Active's lanes as row groups.

Each row has one place, decided by the review state model: finished work (a set
in no project once approved, or a project stage that moved on, finished the
project or was ended) is Done; work whose holders include the viewer (a
reviewer who still owes a verdict on the current version, or the owner while
the owner has it: choosing an option, or after a failed run) is Waiting for me
(and the board's Your turn); the rest is Active. On the board, a parked
project's stage is in Parked, work someone is writing or that nobody holds yet
(an agent or a router has it next) in Working, and work a person other than
the viewer holds in Waiting for others. An approved project stage stays on
Active, held by its router, until the router stores the next step. Parked work
is out of Waiting for me. Each row shows one state line, the same words the
document page and `list_work` use: the state's one label from
[States](states.md) (for example `In review · 1 of 3 approved · waiting for
Lee and Priya` or `Moved on · to Critique`), with markers such as
`· run failed` added to it.

Every card and row has the same parts: a title link, "feature · stage", to the
document; the state words; the issue key; a live time ("waiting 2 days" since
the viewer was asked, "started 4 min ago" while an agent works, else the last
change); and, in fixed places, one lead button (**Choose…** for an open choice,
else **Open to review**) and a **⋯** menu with only what the viewer may do
(**Approve v`n`**, **Attach to issue…** or **Detach**, **Archive…**). On
Waiting for me, Approve is a second button. Waiting for me's **Order** (oldest
wait first, or newest first) is remembered in the browser.

A click on a card's or row's body (not its title, buttons or **⋯**), or
**Space** on the focused card, opens the **Peek** panel at the page's right
edge on Waiting for me, Active and Done, as cards or as a list (**Enter** on
the focused card opens its page). It shows the issue key, the title linking
to the document with its version, writer and time, the card's state label and
detail line, who has it, each document's reviewers with their Review-tab
chips, each document with its own state words, and the card's lead and the
same actions as its **⋯** (Approve included). The version, writer and
reviewers come from `GET /web/api/work/peek?ids=<documentId>,…` (at most 50
ids), which answers only for the documents the member can read and leaves the
rest out; MCP's `list_work` does not carry them. The card is marked selected;
**Escape** or **Close peek** closes the panel and returns focus to the card.
It stays open through live updates (fetching the details again when the row
changes) and closes on another view or search, or when the row leaves the
view.

**Recently opened** (in the sidebar) shows the last 5 documents a person
opened, each as its title and then its set's name, which is cut short before
the title is. It is private to that person; Wardby keeps their latest 200 and
records an open at most once a minute per document. The filters are issue, agent
and repository; the sidebar's search box (**Ctrl K** or **⌘ K** focuses it)
matches titles and issues, and a search for an issue key opens the issue view.

**Projects.** A project starts when work is handed to a router (`request_work`,
a router's own run, or the first routed review action); a person creating a
document or set, or an agent run with no router, makes no project. Nor does any
hand-off to a router whose `routerProject` is `none` (default `per_request`):
the router still starts and still gets review actions on its work, the sets its
run tree writes stay loose, and the person whose `request_work` started the work
can read those sets and the documents it writes in no set (the `router-project`
help article). A routed
review action makes the set the project's first stage; work already in a project
keeps it. A document in no set is first put in a set of its own, named after it,
which takes over its issue links: every stage's documents are in a set, so the
stage reads, parks and ends like any other. Each set a run inside the project
writes is added as the next stage, and the stage the router acted on records
the move. The router's runs and every agent run below them read the
project's stage documents that the project's owner can read (read only, while
those runs go, and only with `documentTools`), so a later stage reads the
earlier ones without a share. A `request_work` start that is refused leaves no project behind, and a
project with no stage yet (a request or a router's own run that has written
nothing) is not listed. A router run that answers comments, continues a run or
sends a notice works inside existing work and makes no project. Each project has
a state: **Open**, **Parked**, **Done**, or **Ended · by** the person who
stopped it or marked it done. A project is **Done** when its last stage is
approved and its router, told of the approval, starts nothing more: once the
router's run after the newest review action on that stage ends and nothing in
the project is still running or waiting to be routed, the scheduler leader
records the stage as **Last stage done · project done** and the project as done.
Until then the stage reads **Approved · <router> is choosing what comes next**.
A router can also say the work is done itself, with its `project_done` tool. A
router whose `routerFinish` is `explicit` finishes a project only that way: when
its run after an approval starts nothing, the stage stays approved and reads
**Approved · waiting on: <reason>** (the reason it gave with `project_waiting`),
its owner has it, and the project's history records the stay; the next review
action on the stage goes back to the router (see
[docs/states.md](states.md#how-a-router-finishes) and the `router-finish` help
article). Reopening a done project that held no review action asks its router
again what comes next, with the owner's optional note. When an earlier
stage changes after a later one started (a change of mind or a reopen on an
approved document, or a new version of one), every later stage carries the
**Update** marker (`· Update` on its chip; `· Update incoming from Directions v2`,
the earlier stage and its current version, on its page and Work card) until the owner says **Not needed** (over MCP only:
`update_project` `not_needed`; the page has no button for it yet). Once that version is approved and the router
starts an agent on the later stage, the marker reads `· Being updated from Directions v2`, and Not needed is no
longer offered. When that agent finishes, the marker goes away. Its strip shows one chip per stage, in order,
with that stage's name and state (`Directions · Moved on`, `Critique · In
review`, `Plan · Not run` for a stage not run yet) and the **Active** pill on every open stage, saying who
it waits on (`Active · Needs you`, `Active · feature-writer writing`, `Active · feature-router choosing`,
`Active · waiting for Lee and Priya`; the words are in [states.md](states.md)). Several stages are Active at
once when a router starts them in parallel. The
Projects list shows the strip compactly: each stage's mark (✓ done, ● open,
○ not run) and label, with **(optional)** on a stage the router's stage list
marks optional; the stage's words show on hover. A
viewer sees a project they own, or whose stage documents they can read; a stage
they cannot read keeps its mark and loses its name.

**Pinned documents.** Up to ten documents can be pinned on a project, such as
the chosen proposal or a product decision. They show in a **Pinned** section at
the top of the project view (title, state, who pinned it and why) and on the
project's card and row in the Projects list (the first three, then **+N
more**). Anyone with write access to a document pins or unpins it with the
**Pin** / **Pinned** button on its row in the project view; a native agent run
working for the project does it with `doc_pin`, and an MCP client with
`pin_document` (`projectId`, `documentId`, `pinned`, `note`). Only documents in
the project's stages, or a child project's, can be pinned
(`project_pin_not_linked`, 409); an eleventh is refused with
`project_pin_limit` (409). A pin changes no state and routes nothing. Its note
is stored with every secret value of the project's agents removed, and a viewer
sees only the pins they can read. The work page's route is
`POST /web/api/work/pin` (`{ projectId, documentId, pinned, note? }`,
same-origin and CSRF), which answers the ids and `pinned` only.

**Project actions.** The project's owner (or anyone acting for the Team that
owns it) can act on the project itself: from the **Project** buttons on a stage
document's Review tab, from the work page (a Projects row: **Park…** or
**Unpark** and **Stop…**, with **Mark project done…** and **Reopen project…** in
its **⋯**; a project view: the same buttons under its title), or with
`update_project`. The work page asks in a dialog first: Stop needs a reason
there, Park takes an optional date, Mark done warns when a stage is being
written (its run is not stopped), and a refusal shows inside the dialog. Others
see no buttons. The work page's route is `POST /web/api/work/project-action`
(`{ projectId, action, reason?, until? }`, same-origin and CSRF); it answers
the project's id, state and park date only, never the reason, and arguments
that do not fit get `invalid_request`:

| Action          | Offered when | What it does                                                                                                     |
| --------------- | ------------ | ---------------------------------------------------------------------------------------------------------------- |
| **Stop**        | open, parked | Ends the project with its current stage (**Ended · stopped by** you), with an optional reason                    |
| **Mark done**   | open, parked | The same, as **project marked done by** you, with no reason                                                      |
| **Park**        | open         | Parks it, with an optional date at most a year away                                                              |
| **Change date** | parked       | Moves the park date                                                                                              |
| **Unpark**      | parked       | Opens it again                                                                                                   |
| **Reopen**      | done, ended  | Opens it again; the ending (or the finish) is undone and the history (documents, versions, earlier stages) stays |

Anything else is refused with `project_action_invalid` (409), for example
Park on a parked project; someone who can read the project but does not own it
gets `project_owner_only` (403). While a project is parked, done or ended, no
router or agent run starts for it: a start with the project or under one of its
runs is refused with `project_not_open`, and a router run that tries to delegate
is told so instead. A done or ended project's documents take no review action
(a verdict, a change of verdict, a reopen for review, a choice, a submit): each
is refused with `project_closed` (409), and its stages keep the state they
closed with and offer none of them; the owner reopens the project first. A
reopened project finishes again only after its router has run again.
Runs already going are not stopped. A parked project leaves everyone's Waiting
for me; on or after its park date it comes back to the owner's Waiting for me
("pick it up or extend") and stays parked until the owner unparks, re-dates or
ends it: it never restarts by itself. Reviewers can still give their verdicts
on a parked project's documents; each such action (and one on a set the
project's runs made) is held, and once the project is open again every held
action is routed in the order it was made and queued router jobs start. A plan
approval on a closed project does not start the builder; continuation and
fix-round runs of a closed project's runs are refused too.

The reason given with Stop is shown on the stage's document page and in
`get_project` / `list_projects`, to people who can see the project (never to a
share-link guest). Before it is stored, any secret value of an agent in the
project (its router, and the agents of its stages' documents) is removed from
it.

**Parent and child projects.** A project can have a parent: the project whose
work created its ticket. The parent is set when a project gets its issue (when
it is made with one, when a joining set's issue becomes the project's, on a
switch, and on attach): first from the issue's `created_ticket` link (the
project of the set or document that created the ticket, or of the run that
made it), else from the tracker's parent issue (`WorkItem.parentKey`, as Wardby last read it: a
Jira epic or parent issue; GitHub issues carry none today) when a project holds that issue. Only a
project with the same owner becomes a parent this way. A
project is never its own parent or a parent of a project above it, and a parent
once set is not changed by a later issue change. The project's owner sets or
clears it with `update_project` `parent` (a project with the same owner, or `null`);
`project_parent_cycle` (409) refuses the project itself or one below it, and
`project_parent_not_found` (404) a project that does not exist, is not
theirs, or has another owner. A parent's Projects row and view show `2 of 3 child projects done`
(done or ended, out of all its child projects), with a hint once all are done.
A parent's state never depends on its children unless its router's stage list
has a `children` stage (see **Stage list** under Review routing).

A set in no project is a **loose set**: it is listed on Waiting for me, Active
and Done but not under Projects.

**Upgrading to stored projects.** The upgrade's migrations (`prisma migrate
deploy`, the Helm chart's migrate Job) add the project and stage records and
convert nothing; there is nothing to run by hand. Existing sets and documents
stay readable and reviewable as loose sets with their issues, reviewers and
history. The Projects tab and `list_projects` start empty, because projects
shown before were worked out from text links and issues, not stored. Live work
gets a project the next time a review action routes it (its set or document has
a router, or its writer's `reviewRouterId` names one); work with no router stays
loose. Issue links a set's Inputs carried in earlier versions (source
`inputs_chain`) stay where they are; no new ones are made. Routers without a
stage list behave as before. The help article `upgrade-projects` covers the
same for people using wardby.

**Project view.** `/d/?issue=jira:KEY` or `/d/?issue=github:owner/repo#N` shows
the issue's project and any loose sets on that issue; `/d/?work=<setId>` shows
the project a set belongs to (or the set alone when it is loose), and
`/d/?project=<id>` a project by its id. Under the title a line gives the
project's state, owner and router, then the owner's actions; a **Needs you** box
names a stage waiting on the viewer, with its lead button (**Open to review** or
**Choose…**); each stage is a card with its state and the **Active** pill on every
open one, and while a run is live on a stage (the state model says someone is
working and the run is live, the Work row's rule), its card carries the Work
row's pulsing working marker in place of the line under the cards. Under the stage cards, the stage's details list each document of one
stage you can read: the stage whose card was clicked (any stage, finished ones too; the address then names it,
`#stage-<setId>`, so a link opens it), else the first open stage that waits on the viewer, else the first
open stage. For each document it shows its title and version, who wrote that version and
when, and each reviewer's verdict, worded as on the Review tab, and
**History** lists the review events on the project's documents you can read,
newest first, each on one line with who, what, the document and version (a long
title is cut; its full text is the link's tooltip), and the note on one line
below (a click shows it whole), then when the project started. It shows the
newest five and **Show all (N)**, N counting every entry you can read; open,
**Show more** reads the next 20 from
`GET /web/api/work/project-history?project=<id>&before=<event id>`, back to the
project's start, with the same read check as the project view (a `before` on an
event you can't read is `invalid_request`). Whether it is open is kept until the
page reloads; nothing is saved. Beside them, on a wide screen,
sit **Pinned** and **Child projects**. Child projects are listed under their
parent. While a row's state says someone is working (being written, being
revised, or approved with the router choosing) and a run on its set is pending
or running, the row shows the agent's name and minutes (`<agent> working ·
<n> min`) or `starting`, and nothing of the run itself. A finished row never
shows it; a failed run shows as `· run failed` on the state line. Document and design pages
show breadcrumbs back to the project and set (a guest sees only the title; on
a phone they fold). A document page in a set shows a working bar while its own
stage is being worked on and a run for it is live: the stage's words, such as
`Being revised · <agent> is writing v2 · started <n> min ago`, or the failed-run line after a
run fails. Work on a later or child stage never shows on an earlier stage's
page. Every state word, count and working line on these pages comes from the
one state model, so the Work page, the Projects pages and the document page
always say the same thing.

**Row actions.** A row offers only what the document page would offer the same
person, under the same rules. In an expanded row, **Approve v`n`** appears on a
document for a reviewer asked on it who has not approved its current version
(a version published meanwhile makes the approval fail, and the row says so),
and **Open to review** opens its Review tab for someone who could request
changes or reject there. **Choose…** on a row whose state is choosing opens the
first option with its choice step open, for the work's owner. **Archive** on
Active and Gone quiet rows, for the owner of all of the row's documents, asks in
the row before archiving them; they are unarchived from each document's page.
A row of a project's stage that still needs one of its documents (see
**Archive** under the review rules) offers no Archive.

The index remembers its tab, search and filters for the browser tab (session
storage), so the **Work** crumb and **Back** return to them; an address that
names a tab or search wins. Each tab and each project view remembers its own
open rows, folded sections and scroll position (the 50 most recent pages).
Clearing the search box re-runs the list. The page's icon shows a gold dot
while something waits for the viewer.

**How work gets an issue.** A document or set can be on several issues; the
automatic rules below give a set, or a document outside a set, at most one
(a document in a set may also have its own), and a person can attach more. It
attaches by:

1. the run's attribution: the issue that started the run, a mention, a
   `trigger_agent` call or webhook that named the issue, or, for a routed
   run, the issue of the work that led to it;
2. a ticket the run created with `jira_create_issue` (Jira only; Wardby has
   no tool that creates GitHub issues). A `/d/<id>` link in the ticket text
   attaches that document;
3. by hand: **Attach to issue** / **Detach**, or `attach_issue` /
   `detach_issue`, with write access to the documents. The issue's Jira
   project or GitHub repository must be linked to an agent the person can
   read (owned by them or a Team they belong to, or shared with them);
   `issue_not_tracked` otherwise, also for a project only another owner's
   agent links, since attaching reads the issue's title with the
   deployment's tracker credential. A GitHub repository counts only when the
   link is authorized (`authorizedVia` set).

   When the Attach dialog gets `issue_not_tracked`, it offers to link the
   issue's project or repository to an agent and then attach (**Link and
   attach**). It offers native agents with an owner, not writable by everyone,
   that the person owns (directly or through a Team). For a Jira project it
   also offers those they hold `execute` or `write` on (a grant to everyone
   does not count); a GitHub repository link stays the owner's alone, as with
   `link_repository`. A person whose roles grant
   `agents:admin` may pick any such agent they can read. The link is a `read`
   link with no triggers, stamped with that person as `authorizedById`; an
   existing link is never changed. A GitHub repository keeps
   `link_repository`'s checks: the account boundary
   (`github_account_not_allowed`), then for a non-admin the agent owner's
   linked GitHub account must read it (`authorizedVia: host_permission`; an
   admin's link is `admin`). The page takes roles from the person's
   self-hosted account and Teams, not from an identity provider's role claim.
   Routes: `GET /web/api/work/link-options?issue=` and
   `POST /web/api/work/link-project` (`{ issue, agentId }`, same-origin and
   CSRF). Errors: `issue_link_forbidden` (403), `issue_link_repo_access_denied`
   (403), `github_account_not_allowed` (403), `issue_link_unavailable` (503).

A person's link wins over the automatic ones, and Detach is never undone
automatically. A set's issue stays on that set: it is not passed to the sets
its documents link to (its Inputs).

**A project's issue.** A project has at most one issue, and an issue belongs to
at most one project; loose sets may share an issue with each other and with a
project. A set that becomes a project's stage (a document in no set brings its
links to its new set first) is on the project's issue, and its own link is
removed:

- the same issue as the project, or no issue: its link is removed;
- the project has no issue: the set's issue becomes the project's, unless
  another project already holds it, in which case the set keeps its own link
  and the project stays without an issue;
- a different issue, when the router added the set: the set joins, its link
  waits for the project's owner, and the stage shows **Issue to confirm:
  JIRA-9 or JIRA-123** (the set's issue, then the project's; marker
  `issue_conflict`), and the owner has it. Until the owner answers, the project's issue
  applies. The owner picks **Use `KEY`** (keep the project's issue; the set's
  link is removed) or **Switch project to `KEY`** (the project takes the set's
  issue and the old one is no longer the project's), on the document page's
  Review tab or with `resolve_project_issue`.

On a project's stage, **Attach to issue** / `attach_issue` sets the project's
issue and **Detach** / `detach_issue` clears it; only the project's owner may
(`project_owner_only`, 403), and an issue another project holds is refused
(`project_issue_taken`, 409). A loose set keeps its own links as before.

Work made before an upgrade to a version with the work index is linked by the
upgrade's migration (`prisma migrate deploy`): plan sets to the issue their
plan answers, and sets and documents outside a set made by an attributed run
to that run's issue. The migration writes no issue blocks. Links made by the
Inputs chain or by routing in earlier versions (sources `inputs_chain` and
`routed`) stay as they are after the upgrade; no new ones are made.

Over MCP: `list_work`, `list_projects`, `get_project` (`documents:read`),
`attach_issue`, `detach_issue`, `resolve_project_issue` and `update_project`
(`documents:write`). `update_project` takes `projectId`, `action` (`stop`,
`mark_done`, `park`, `change_date`, `unpark`, `reopen`, `not_needed`), `reason`
(stop only, at most 500 characters), `until` (an ISO date-time for `park`,
optional, and `change_date`, required; in the future, at most a year away) and
`stageId` (`not_needed` only: the stage whose Update marker is cleared;
`project_action_invalid` when it has none); arguments that do not fit the
action are `invalid_request`. It returns the project id, `state`,
`parkedUntil`, `endKind` and `endedAt`. Instead of `action`, `update_project`
takes `parent` (a project id, or `null` to clear) and returns the project id
and `parentProjectId`; giving both, or neither, is `invalid_request`. A project
in `list_projects` and `get_project` carries `parked` (`until`, `by`), `ended`
(`kind`, `by`, `at`, `reason`) and `childProjects` (`done`, `total`, or null
with no children); names, the reason and the count's words arrive in
`titlesText`.
`resolve_project_issue` takes exactly one of `stageId`, `setId` or
`documentId` (a document in the stage) and `use` (`project` or `set`), and
returns the project id, stage id and the project's issue ref afterwards. `list_documents` takes
an `issue` filter and its rows carry `set` and `issues`; a native agent's
`doc_list` rows carry `issues`. A `list_work` row's `state` carries the
model's `code`, `markers`, `done`, `holder`, `working` and `tab`; the state
line and holder names are display text. Free text arrives wrapped in
`titlesText`, as with `list_documents`. Errors: `work_not_found` (404), `issue_not_tracked`
(400), `project_owner_only` (403), `project_issue_taken` (409),
`project_issue_not_pending` (409, nothing left to confirm),
`project_action_invalid` (409), `project_not_open` (409) and `project_closed`
(409).

Spend: a ticket an agent creates does not move that run's own spend to the
ticket in `cost_report`; the runs below it inherit the ticket and count. See
[Jira agents](jira-agents.md#cost-attribution).

## Issue documents block

A Jira project link (`link_issue_project`) or a GitHub repository link
(`link_repository`; GitHub repositories only) with `access: "write"` can set
`issueDocumentsBlock: true` (default `false`; omitting it on a re-link turns
it off). Wardby then keeps a **Wardby documents** section at the end of the
description of the issues that agent works on, listing the issue's project
stages with their state, then the loose sets on the issue, each with a link. The deciding agent is the earliest agent whose run was
attributed to the issue (started by it, or its tool created it) and whose
link has the flag.

**Everyone who can read the issue sees the titles and states**, including
people with no Wardby access. Never content. Enable it only where that is
acceptable.

- GitHub: a section after `---`, between hidden markers; text outside the
  markers is left as is, and GitHub's edit history records each change.
- Jira: the last section of the description. Every write emails the issue's
  watchers ("Issue updated"), so changes within 2 minutes are combined.
- The section ends "Kept up to date by Wardby. Delete this section to stop
  it." (Jira) or "... Delete this block to stop it." (GitHub). Deleting it
  turns the block off for that issue. The issue's page in the work index shows
  the block's state and the last error code, and for the owner of the deciding
  agent or anyone with write access to one of the issue's documents it offers a
  **Show on issue** button that turns the block back on.
- When the description cannot be edited (permission, closed issue), one
  comment is kept up to date instead, starting "I couldn't edit this issue's
  description, so the list is kept here."
- Rate limits and credential errors are retried with backoff. After 20
  failures in a row the block pauses until the issue's work next changes. A
  404 or 410 (issue deleted, or Wardby lost access) turns it off like a
  deletion. The issue view shows an error as a code and HTTP status only.
- Three codes pause it at once, without retries, until the issue's work next
  changes: `issue_tracker_unavailable` (no Jira tracker configured),
  `review_host_unavailable` (no GitHub App configured) and
  `canonical_uri_invalid` (`MCP_CANONICAL_URI` missing or not a URL).
- Wardby finds its Jira section by its heading and a link to this server's
  work index. Changing `MCP_CANONICAL_URI` makes the sections written under the
  old address look deleted, so the Jira blocks turn off; **Show on issue**
  writes a new one (remove the old section by hand). GitHub blocks are found by
  their markers and are not affected.

## Access

Documents are a `grant_access` resource type (`resourceType: "document"`).
A grantee may also be an agent, `{"agentId": "<id>"}`, at `read` or `comment`
only (`write` is refused with `document_agent_grant_level`; link the agent with
`link_document` to make it the writer). You must own the document and be able
to read the agent; revoking by `agentId` always works. Agent grants apply to
documents only.
Levels, lowest first: `read` (see), `comment` (add threads and replies), `write`
(publish versions, resolve any thread, send to an agent, make share links). The
owner also manages grants and every share link. Granting to `everyone` is capped at `comment`.
A caller without access is told `document_not_found`, so ids do not leak.

The scopes `documents:read` and `documents:write` are advertised with the
other Wardby scopes; no Wardby role is needed. Define both at your identity
provider (see [getting-started-identity-provider.md](getting-started-identity-provider.md)).
Sharing a document uses the general grant tools, so it needs their scopes:
`grant_access` and `revoke_access` need `agents:write`, and `list_access` needs
`agents:read`.

## Plan sets

A [plan document setting](coding-agent-setup.md#plan-documents) on a coding
agent publishes its plan as a plan set: one document per top-level `*.md` file
(`plan.md` first, titled by its first heading or else its file name), one design
per board subfolder (titled by its folder name), up to 20 in all. Other files
are ignored and listed. Later runs version changed files, add new documents and
mark a removed file `removedFromPlan`; approved, rejected or archived documents
are never changed by a run (a rejected document stays out of the plan even when a
run writes its file again; the reply says "not in the plan, reopen it to bring it
back"). Removed documents stay listed, and are read-only to agents.
`get_document` on a plan document returns the set's documents, and
`list_documents` takes a `planNumber` filter.

**Access from the agent.** The owner of the agent that was triggered, and anyone
with any grant on it (an `everyone` grant included), get `comment` on every
document of the set. The rule is live: losing the grant on the agent loses the
plan. It never gives more than comment; explicit grants and share links add on
top, and naming someone as reviewer adds no grant. Sharing an agent with everyone
lets every signed-in user read and comment on the plans it produces.

**Parts of this feature.** Each page of a set has one list on its left (at the
top of a design's left panel, above the boards). For a document in a project's
stage, it is titled **Parts of this feature**: the project's name and a line
such as "Open · stage 2 of 4", then every stage in order with its mark (✓ done,
● current, ○ not run), its label, "(optional)" when the router's stage list
says it may be skipped, and its state words on a second line (the same words
as the stage's state chip). Each stage's documents are nested under it; the
current stage is open and the others are folded behind a disclosure. For a set
in no project the list is titled **Documents in this set**: the set's name (or
"Plan N") and "X of Y approved", then its documents with no stage rows. A plan
groups its documents as `plan.md`, one group per option set (alternatives the
planner names `<set>-<letter>-<slug>`, such as `layout-a-tree/` and
`layout-b-cards/`; each set with its own **Pick** button, "Pick a layout"),
then **Other documents**.

Each document row is one link: a Document or Design icon, the title, and its
review state on a second line. The page you are on is marked. Rejected,
archived and removed documents stay listed, struck through, last in their
stage, and are not counted; an option chosen on an options stage is marked
chosen and a rejected one rejected. While an options stage is choosing, its
owner sees **Pick an option…**, which opens that stage's choose step.
**Inputs · not counted** at the bottom lists the set's inputs and the
project's issue. A link opens its document on the side-panel tab open now
(Review stays Review), so a reviewer can step through the work. A stage the
viewer cannot read keeps its mark and shows no name, words or documents. A
share-link guest sees only "Plan N" (or the set's name) and their own document.
While an agent is working on a stage (the Work board's agent-working rule: the
stage's state says someone is working and a run is live), its row shows a
pulsing dot and `<agent> working` (or `<agent> starting`); the document the run
is writing, or whose review its router routes, pulses beside its title. The
list updates live: a set document's event stream also carries the review and
version events of the other documents of its set that the viewer can read, and,
for a member on a document in a project's stage, a `parts` event (data `{}`)
whenever that project changes (its state, a stage's state, a new stage or set,
a document joining or leaving a stage's set, a version or review of any of its
documents, a pin or a marker) or a run working for it starts, moves or ends. At
most one `parts` event is sent per 2 seconds; the page then refetches the list
through the page API.
On a screen narrower than 768px the list is hidden and a **Parts of this
feature ▸** button above the page opens it as a sheet; Escape or **Close**
closes it.

The inputs' heading folds them like a stage (folded, it reads
**Inputs · N**), and the fold is remembered in the browser per project (per
set outside a project), except on an input's own page, where they always show.
Under the project's name, its pinned documents the viewer can read show as the
Projects card's pinned line (the first three titles, then **+N more**), and a
stage document's row offers the **Pin** / **Pinned** toggle on hover or focus
to a viewer who can write it (the same `POST /web/api/work/pin` as the project
view). Hovering a row (after a short delay) or focusing it shows a card with
the document's full name, its stage, kind and version, and its state label (for
a document in review, the In review label with its own reviewers); Escape
closes it, and there is no card on a phone. The magnifier beside the name, or
`/` when not typing in a field, opens **Filter by name**: it narrows the pinned
line (every pin while filtering, not only the first three), the stages' documents and the inputs to the full names that hold the
typed text (any case), bolds the match, folds stages with no match into one
"No match in …" line and says "No documents named …" when nothing matches;
Escape or ✕ closes it. It filters only what the list already has (no request),
and Ctrl K still opens the navigation drawer. The page API's `parts` carries
`id`, `pinned` (each pin's `documentId`, `title`, `kind`, `words` and
`pagePath`; never its note or who pinned it) and `canPin`, and each stage
document carries `version` and `label`.

**Revisions.** Sending threads to the agent starts the plan's own planner with
the current version of every document still in the plan (not removed); only a
document it changed, and nobody edited meanwhile, gets a new version, and the
rest reconcile. A document of a plan stored in the repository (store
`repository`), or any other document linked to a planner, is edited like any
linked document: sending its threads starts an ordinary run on its file, not a
plan revision.

## Browser sign-in

| Deployment                  | What members do                                                                                       |
| --------------------------- | ----------------------------------------------------------------------------------------------------- |
| `AUTH_PROVIDER=self-hosted` | Open the document link; the page reuses the Wardby login.                                             |
| `AUTH_PROVIDER=delegating`  | Sign in through your identity provider with a separate browser (web) client. Set the variables below. |

| Variable                 | Default                | Meaning                                                                             |
| ------------------------ | ---------------------- | ----------------------------------------------------------------------------------- |
| `WEB_OIDC_CLIENT_ID`     | unset (sign-in off)    | The identity provider client for the document pages (authorization code with PKCE). |
| `WEB_OIDC_CLIENT_SECRET` | unset                  | Only for a confidential client; omit for a public client.                           |
| `WEB_OIDC_SCOPES`        | `openid profile email` | Scopes requested at sign-in; `openid` is always included.                           |
| `WEB_OIDC_SUBJECT_CLAIM` | `sub`                  | The ID token claim a sign-in's Wardby person is read from.                          |

At the provider, register a web client with the redirect URI
`https://<your-host>/web/callback` (the origin of `MCP_CANONICAL_URI`), and make
sure its ID tokens carry the same `sub` as the access tokens MCP clients get, so
both sign-ins are the same Wardby person. If the provider cannot (its ID token
`sub` is always its own user id), set `WEB_OIDC_SUBJECT_CLAIM` to a claim you
add carrying the access token's `sub`. The claim's value must be a string, and
only administrators should be able to change it: whoever can set it can sign in
as that person. A sign-in without a usable value fails with `web_login_failed`; it never falls back to `sub`. The issuer is the existing
`AUTH_ISSUER`. A sign-in must finish within 10 minutes in the browser that
started it. A browser session ends after 12 hours idle or 7 days. Without
`WEB_OIDC_CLIENT_ID`, member pages answer `web_login_not_configured`; share
links keep working. With `AUTH_PROVIDER=self-hosted`, the `WEB_OIDC_*`
variables are ignored.

To see who a browser session is, open `/web/whoami` in that browser. It
returns the session's Wardby person (id, subject, shown name, profile email),
where a browser sign-in's subject comes from (`signIn.subjectFrom`), and when
the session expires; a share-link guest sees only their own name and the link's
document and permission. Compare `principal.subject` with the subject the same
person's MCP client resolves to: when they differ, the two sign-ins are
different people. It never returns the session cookie, the CSRF value or any
identity-provider token, and answers `web_session_required` (401) without a
session.

If you run Wardby behind a proxy, it must forward `Origin` and the `Cookie`
headers and serve the pages on the same origin as `MCP_CANONICAL_URI`. It must
also pass the live-updates stream (next section) through unbuffered.

### Account page and appearance

The account menu (the round initials button in the top bar) links to the
Account page at `/d/?view=account`. Under **Appearance**, each person picks
**Light**, **Dark** or **System**. System follows the device's light or dark
setting. The choice is kept in that browser only (local storage, never sent to
the server), applies at once to every open Wardby page in that browser, and is
applied before the page first paints. A browser that blocks local storage shows
System. Share-link guests have no Account page; their pages follow the device.
When an admin has set up Slack mention messages, a **Notifications** section
below offers **Connect Slack**, or once connected the mention switch and
**Disconnect Slack**, the same as the account menu (see
[Slack notifications](slack-notifications.md#mention-messages-direct-messages)).
Both themes keep text at a contrast of at least 4.5:1.

When a page cannot be opened, the browser gets an error page: one card with
what happened in plain words, **Go to Work**, and the error code (the name of
its article under `help/errors/`). A member signed in on that browser also sees
**Signed in as <name> · Sign out**, so someone signed in as the wrong person can
switch. The wording never says whether a document exists:

| Error code                                   | The page says                      |
| -------------------------------------------- | ---------------------------------- |
| `document_not_found`                         | You can’t open this document       |
| `share_link_invalid`, `share_link_not_found` | This share link doesn’t work       |
| `web_login_failed`                           | Sign-in didn’t finish              |
| `web_login_not_configured`                   | Sign-in isn’t set up               |
| `web_assets_missing`                         | This page can’t be shown           |
| any other 404                                | Page not found                     |
| any other 403                                | You don’t have access to this page |
| anything else                                | This page can’t be shown           |

A document, design or Work page that loads but cannot draw shows the same card
with the reason and **Go to Work** (Work itself offers **Reload**).

## Live updates

An open document page listens on `GET /d/api/<documentId>/events`, a
Server-Sent Events stream (`text/event-stream`). When anyone comments,
replies, edits or deletes a comment, resolves, reopens or sends a thread, when
an agent replies, when the review state or reviewers change (`review`), when a version is published (from the editor, MCP or an
agent), or when a share link is revoked, every page showing that document
refetches what changed through the page API. Events name only the document and
the kind of change, never its content, so access checks stay on the page API.

- Comments, threads and highlights update in place; an open comment box keeps
  what you typed. A new version loads in place unless you have unsaved edits;
  then the page asks you to reload.
- The page shows "Offline — reconnecting" while it is not connected, and
  catches up when it reconnects. A tab hidden for 5 minutes stops listening and
  catches up when you return.
- The stream uses the page's browser session: members and registered guests
  get live updates; a visitor who has not yet continued as a guest does not.
  Every 15 seconds the server re-checks the session and access, and ends the
  stream when the session has expired, the share link is revoked, the user is
  disabled or access is gone.
- One browser session can hold at most 5 open streams on each server replica (one per open tab); a
  sixth is refused with `web_rate_limited` until a tab is closed, and that tab
  falls back to refreshing threads only while an agent is working.

Every Wardby replica forwards events from every other through PostgreSQL
`LISTEN`/`NOTIFY` on the channels `wardby_documents` (document changes) and
`wardby_projects` (project changes, ids only), using one extra connection per
channel per replica (the same kind the admin viewer uses). The Work page's
project view refetches on the same project changes, and when a run working for
a project you can see starts, moves or ends. Proxies and load
balancers in front of Wardby must not buffer `text/event-stream` responses
(Wardby sends `X-Accel-Buffering: no` for nginx-compatible proxies) and need
an idle or read timeout longer than the 15-second heartbeat (60 seconds or
more is a safe choice).

## Live editing

Everyone with a document or design open edits the same copy at the same time:
each person's typing appears for the others as they type, with a named caret,
and no one is locked out by someone else's save. The save state reads
**Live**. This section covers both; what is particular to designs (boards,
elements, pins) is in [Editing designs](#editing-designs).

- **Who edits.** Members with `write` edit; members and guests with `comment`
  or `read` watch the edits arrive but cannot type. An approved, rejected or
  archived document is read-only for everyone, and a review change applies at
  once to everyone who has it open. A document switched [read only](#read-only)
  takes no typing from anyone either, while agents' versions still merge in.
- **Comments follow their words.** A comment's place is kept as a position in
  the shared document, so it stays on its words through everyone's edits, even
  edits inside the commented words, and it is marked outdated only when its
  words are deleted (undoing that deletion opens it again). An agent's version
  merged into the live document changes only the paragraphs it edited, so
  comments elsewhere stay where they are. A comment can cover up to 10,000
  characters.
- **The connection.** The page joins over a WebSocket on the same address,
  `wss://<your-host>/d/live/<documentId>`, signed in with its browser session.
  Proxies and load balancers in front of Wardby must pass WebSocket upgrades on
  `/d/live/` and allow idle connections of at least a minute. A member whose
  access comes from a share link gets a single-use, 60-second ticket from
  `POST /d/api/<documentId>/live-ticket` and sends it in the first message
  (never in the URL).
- **Versions.** The live copy is saved as a new version after 3 seconds
  without edits (at most every 15 seconds while edits keep coming), credited
  to the person who edited last, so History, review, exports and every tool
  keep working from versions. Opening a document saves nothing, and changes
  that only re-format the Markdown are not saved. Nothing is saved while the
  document is approved, rejected or archived.
- **Publishing to a live document.** `publish_version` (and agents, restores
  and the page's own saves) name the version they read. When newer versions
  exist, the change is merged with everything published since (word by word
  in a document, element by element in a design):
  the saved version is the whole document with both, based on the latest
  version, and everyone with the page open sees it arrive. The merge needs
  the older version's state, which is kept for the 50 newest versions; an
  older `baseNumber` is refused with
  [`document_base_unavailable`](../help/errors/document-base-unavailable.md).
  Threads sent to a coding agent merge the same way. A version with
  formatting the editor cannot keep ends live editing for that document
  (pages reload and open it comment-only) instead of dropping that content.
- **Secret values.** An edit that would put one of the document agent's secret
  values into the text is refused before anyone else receives it
  ([`edit_refused`](../help/errors/edit-refused.md)); the page reloads from
  the server's copy and says why. In a design, an edit that breaks the board
  format or makes a board larger than 512 KB is refused the same way.
- **When live editing is not used.** Documents with formatting the editor
  cannot keep (images, numbered checklists, HTML) open comment-only, as before, and
  never go live. When the page cannot join (no WebSocket through a proxy,
  [`live_unavailable`](../help/errors/live-unavailable.md)), it saves
  versions the usual way: each save names the version it started from and is
  refused with `document_version_conflict` if someone published since.
- **Several copies of the control plane.** Each document is served by one
  copy at a time (the others hand its connections to it), or, with
  `WARDBY_LIVE_REDIS_URL`, by every copy through Redis. See
  [Availability](availability.md#why-the-control-plane-can-run-more-than-one-copy).
- **History.** The live copy is kept in PostgreSQL and continues across
  restarts. A page holding a copy from a history the server no longer has
  (the live copy was reset) is refused
  ([`live_state_stale`](../help/errors/live-state-stale.md)) and reloads, so
  an old copy is never merged back in.
- **After an upgrade that changes the editor.** When an upgrade changes how
  the editor reads existing Markdown (for example, YAML frontmatter at the top
  of a document became its own block), a live copy made before it is built
  again from the document's latest version the next time someone opens it, so
  the page shows the document the way the editor reads it now. A live copy
  with edits not yet saved as a version is kept as it was, so nothing typed is
  lost; it shows the old form until it is saved.

## Edits and restore

The side panel of a document page has the same tabs as a design page's:
**Comments**, **Review** and **History**. The History tab lists every version, newest first, with who made it, how and
when:

- Saves from the browser editor by the same person, each within 5 minutes of
  the one before, share one row ("v4–v5 · Name · 2 edits"); two people with the
  same display name never share a row. Versions from an
  agent, from MCP (marked "(MCP)"), restores and reopens always have their own row.
- An agent's version reads "Agent · via <the person who sent the threads>"
  with a "for thread #N" link that opens that thread in the Comments tray.
- A restore reads "Restored v3 · Name".
- A reopen for review reads "Reopened for review from v3 · Name": its version
  is a copy of the approved v3, which keeps its own row.

Click a row to see that version read-only, with what it changed against the
version before the row: added text highlighted, removed text struck through
where it was. Changes are compared word by word on the document's text, so a
new heading or list item shows as added text and formatting-only changes are
not marked. Comment highlights are hidden while you look at an earlier
version; **Back to latest** (or Esc) returns to the editor. On the latest
version itself the bar reads "Viewing vN (latest)" and the button is **Done**.
New versions keep arriving in the list while you look.

**Restore this version** (members with `write`) publishes that version's
Markdown as a new version with the summary "Restored v<N>"; nothing is
deleted, so a restore can itself be undone by restoring again. It goes through
the same checks as any publish (size limit, redaction, comment re-anchoring),
and is refused with `document_version_conflict` if someone published after the
newest version your page shows, and with `document_version_is_latest` when you
pick the version that already is the newest (nothing would change). Documents the editor opens comment-only
(images, numbered checklists or HTML) can still be restored, because the stored
Markdown is copied as it is. Readers and share-link guests see the tray and
the changes, but not Restore.

Over MCP, `list_document_versions` pages with `before` and `limit` (default
50, at most 200; pass the returned `nextBefore` for older ones) and returns no
content; read a version with `get_document` and `versionNumber`.
`restore_document_version` takes `versionNumber` and a required `baseNumber`
(the latest version you saw) for the same conflict check. Only a restore may
write a summary reading "Restored v<N>": `publish_version` refuses such a
summary with `document_summary_invalid`.

`publish_version` also takes a required `baseNumber`: the version number you
read (`get_document` returns it). It is refused with
`document_version_conflict` when a newer version was published since; read
the document again and redo the change on the new version.

For a design, `files` is normally every file. With `merge: true`, `files` holds
only the changed files (plus `manifest.json` when boards are added or removed)
and every other file is kept from `baseNumber`; a board the manifest no longer
lists is removed. `merge` on a document or without `files` is refused with
`invalid_arguments`. For a design, `publish_version` and a native agent's
`doc_publish_version` both return `changedFiles`: `[{ path, change, bytes }]`
with `change` one of `added`, `changed` or `removed`, as stored against
`baseNumber`.

For a small change, `publish_version` and `doc_publish_version` take `edits`
instead of whole content: exact text replacements in the version
`baseNumber`, `[{ path, find, replace, all }]` (1 to 100 edits). A design's
edits name the file's `path`; a document's name none. Each `find` must occur
exactly once in its file, or at least once with `all: true` (every occurrence
is replaced), and edits apply in order. A `find` that matches nothing, or a
`path` the version does not have, is refused with `edit_not_found`; one that
matches more than once without `all` with `edit_ambiguous`. Both name the
edit's index and path only, never its text, and nothing is stored unless every
edit applies. An `all: true` edit that matches nothing is skipped instead of
refused: its `editSummary` entry has `replacements: 0` and `warnings` lists
`edit <index> (<path>): no matches, skipped`. When every edit is skipped and
nothing else changes, the publish is refused with `invalid_arguments: edits`
(nothing to publish). On a design, an `all: true` edit without `path` is
design-wide: it applies to every file (boards, `manifest.json`, `brand.md`) in
path order, skipping files with no match, and its `editSummary` entry is
`{ edit, path: "all files", replacements, files: [{ path, replacements }] }`
with only the files it changed (a theme change is one such edit per colour);
an exact edit without `path` on a design is refused with
`invalid_arguments: edits`. On a design, `edits` alone keep every other file of
`baseNumber`, and editing `manifest.json` to unlist a board removes that board's
file, as with `merge`; with `files` they need `merge: true` (the files apply first,
then the edits, and a board is removed only when the final manifest does not
list it, so an edit can add a board sent in `files` to the manifest).
`edits` with `markdown`, or with `files` without `merge`, are refused with
`invalid_arguments`. The result goes through the same checks, sanitising and
secret redaction as any publish, and lists `editSummary`: one
`{ edit, path, replacements }` per edit, in order, with `path` "the document"
for a Markdown document and `replacements` the number of occurrences replaced
(counts only, never the find or replace text). See
[Design boards](../help/design-boards-format.md#patch-mode-exact-text-edits).

Both tools also return `diff` with every publish and dry run: a unified diff
(`@@ -a,b +c,d @@` hunks, 2 lines of context) from `baseNumber` to the result,
so the caller sees how the text now reads, not only the counts. A Markdown
document gets one diff of its Markdown; a design gets one part per changed
file with `--- <path>` and `+++ <path>` headers (an added file against
`/dev/null`, a removed one as `+++ /dev/null` with no lines). A dry run
compares against what the version would store (sanitised and secret-redacted,
never the request); a real publish compares the stored base with the stored
version, so on a document edited live it includes what the merge brought in.
It is at most 400 lines (then `… diff truncated (N more lines)`, counting
every line left out), each line cut at 300 characters with `…`; a document or
file over 5,000 lines, or a change too large to compare line by line, shows as
one whole-file hunk, which does not show the change: check such a change with a
`section` read or a search instead. It is empty
when nothing changes, and left out (with `changedFiles`) when it cannot be
read back after a publish that succeeded. Over MCP it is wrapped as untrusted
tool output, like `documentText`. See
[See what a publish changes](../help/publish-diff.md).

Both tools take `dryRun: true` to check a publish without publishing it. The
same steps run (files, `merge` and `edits`, board checks, sanitising, secret
redaction), but no version, review event, router notification or live-copy
change is made. The result has `dryRun: true`, `wouldBeNumber` instead of
`number`, `changedFiles` and `diff` against `baseNumber`, `editSummary`,
`warnings` and,
for a document in review, a `reviewNote` saying what would happen ("1 approval
on v15 would stop counting: v16 would need review."). A stale `baseNumber` is
refused with `document_version_conflict`, as the publish would be. On a
document being edited live, the dry run compares against `baseNumber` without
merging the versions since, and a warning says so; it cannot see a board
that also changed since, so the real publish can still be refused with
`document_version_conflict`. For a design,
`publish_version` also returns a PNG preview of each added or changed board
(at most 6) as image content, rendered by the export renderer (see
[Exports](#exports)) from the HTML the version would store; without a renderer,
or when it fails, the warning `previews unavailable:
export_renderer_unavailable` replaces the images. Previews are not stored.
Each board rendered counts as one export against the document's hourly export
limit; when that is used up the previews are skipped with the warning
`previews unavailable: export_rate_limited`. A preview wait is capped at 45
seconds, and renders still running then are cancelled. A native agent's
`doc_publish_version` returns the same JSON without images.

A dry run with something to publish also returns `dryRunId` and
`dryRunExpiresAt` (30 minutes on). Calling either tool again with
`documentId`, the same `baseNumber`, `dryRunId` and optionally `summary` (and
no `markdown`, `files`, `merge`, `edits` or `dryRun`, else
`invalid_arguments: dryRunId`) publishes exactly the content the dry run
checked, without the caller sending it again and without applying the edits
again, through the normal publish: version conflict or live merge, review
effects, `changedFiles`, `diff`, `reviewNote` and `warnings` as for any publish. A
`dryRunId` is bound to the document, the `baseNumber` and the caller (the MCP
principal, or the native agent and the owner it publishes as), works once,
and is refused with `dry_run_not_found` otherwise or once expired, with no
detail about which. A newer dry run by the same caller on the same document
replaces the previous `dryRunId`. A publish refused before anything is stored
(`document_version_conflict`, `document_locked`, `document_base_unavailable`,
`board_format_invalid`, `document_summary_invalid`, `document_not_found`)
leaves it usable; any other failure uses it up, so a publish whose answer was
lost is never applied twice. A dry run that would publish
nothing returns no `dryRunId`. The checked content is kept in the
`DocumentDryRun` table as the version would store it (sanitised and
secret-redacted, never the request), with the document's other content,
until it is published, its document is deleted, or the reconciler's sweep
deletes it after it expires.

**Upgrading.** `publish_version` now requires `baseNumber`. A client that
calls it without one gets an error naming the field: read the document first
and pass the version number it returns.

The page API behind the tray: `GET /d/api/<documentId>/versions?before=&limit=`,
`GET /d/api/<documentId>/versions/<n>` and `POST /d/api/<documentId>/versions/<n>/restore`
with `{"baseNumber": <n>}` (CSRF and `Origin` as for every change).

## Review states

These are the stored review states. What each state shows on the page, the Work board, Projects and MCP, including
work handed to a router, is in [States](states.md).

A whole document or design has a review state, separate from its comment
threads: **draft** (the default), **in review**, **changes requested**,
**approved**, **rejected** (plan documents only) and **archived**. The owner submits it for review (`submit_for_review`,
or **Start review** on the page's Review tab) and names the reviewers: members
with access to the document, or guests of this document's live comment share
links who gave a name. Naming a member gives them comment access if they lack
it. For a reviewer with no access, the page's reviewer picker offers **Create
comment link**: the link is shown once, and once the reviewer opens it and
gives a name, **Refresh list** shows them. The owner may also name one final
approver. Reviewers act only with live access (comment access for a
member, an unrevoked and unexpired comment link for a guest).

The state is computed from the verdicts on the **current version** only: a force
approval gives approved; otherwise any current changes-requested verdict gives
changes requested; otherwise every reviewer's current approval gives approved;
otherwise in review. Publishing a new version while the document is in review or
has changes requested recomputes it, so earlier verdicts stop counting.
`publish_version` and a native agent's `doc_publish_version` say so in the
result: for a document in review or with changes requested, the result always
carries `reviewNote`. When the publish made verdicts stop counting it names
them, for example "1 approval and 1 change request on v12 no longer count: v13
needs review again."; when nobody approved or asked for changes on the version
before (nobody had reviewed it yet, or every verdict was on an older version) it says "Nobody has
approved or asked for changes on v12 yet: v13 needs review." When the publish is a review action that
goes to the document's review router (a publish onto changes requested, or a
native agent's publish in review), the note ends "The review router is
told about it." (the router may still skip the action, for example a repeat or
one over its start limit). Counts and version numbers only, never names or notes. A draft gets
no `reviewNote`. A
reviewer's verdict names the version they read (`review_document` takes
`versionNumber`); if a newer version was published first it is refused with
`document_version_conflict`. On the page, the version read is the one shown:
live updates show a newer version in place, and the buttons name it (**Approve
vN**, **Request changes on vN…**), with **Show changes since vM** when the
reviewer's last verdict was on an older version vM. Only when the page cannot
show the newer version (unsaved edits or a save conflict) does it offer
**Review vN** instead, to see what changed. A reviewer is offered only the verdict they have not already given on
the current version (on a document every reviewer approved, only **Request
changes on vN…**; on a force approval, nothing); repeating a verdict changes
nothing and records no event. Approve takes an optional note; Request changes
needs a reason. On the page, **Request changes on vN…** (and **Change my
verdict: request changes on vN…**) opens a step that asks what needs to change
and sends nothing until a reason is typed; `review_document` with
`request_changes` and no note, or only spaces, is refused with
`document_review_state_invalid`.

- **Force approve**: the owner or the final approver approves the current
  version over missing verdicts and requested changes. A note is required and
  the history lists who was overridden. It is only possible in review or with
  changes requested.
- **Reject** (documents of a plan or an option set): the owner, the final
  approver or a named member reviewer rejects a document the set does not need,
  such as a design option that was not chosen (`reject_document`, or **Reject**
  on the Review tab). A note is required. It works in review, with changes
  requested or approved. The document becomes rejected: locked like an approved
  one, and out of its set, so it no longer counts toward the set's approval and
  a plan's builder never gets it; rejecting the last document the set waited
  for approves the set. A plan's own `plan.md`, a document in no set, and a
  document already out of its set are refused with
  `document_reject_not_plan_document`. Guests cannot reject.
- **Choose this option** (alternatives in a plan): on the chosen option's
  Review tab, **Choose this option** lists the plan's other undecided or
  approved documents, ticking those named like it (`option-b/` beside
  `option-a/`) and leaving the rest (shared screens) unticked. Confirming
  approves the chosen option as the viewer's verdict (a named reviewer; an
  approved option is left as it is) and rejects each ticked document, the
  approval and each reject carrying the note "Chose option-a/" (plus an
  optional note, which a review router also receives), in one transaction: if any
  part is refused, nothing changes. `choose_plan_option` does the same over MCP.
  The list's **Pick an option** starts the same step from any page of the
  plan: it offers the alternatives (documents of one name family, not shared
  parts such as `screens/`) and, after confirming, says in the list what it
  rejected and what the plan still waits for. The Review tab shows, in order:
  a next-step card (the one filled button for the state: review, choose, or
  nothing once approved; **ⓘ What each does** folds an explanation of its
  buttons), the state's words, **Reviewers** (those who still owe a verdict on
  this version first; five, then **Show all**), **History**, **Routing**, then
  the other actions under Plan, Owner actions and Manage. Owner actions puts
  the project's everyday actions (**Park…**, **Unpark**, **Change date…**,
  **Reopen project**) on one row and the ones that end it (**Mark project
  done…**, **Stop…** in red) on the next, each with its icon beside its words,
  and folds its own **ⓘ What each does**. The browser remembers whether each
  explanation is open. Each action that changes the document or project
  (choose, reject, force approve, reviewers, reopen, archive, park, stop, mark
  done) is a confirm step that has the Review tab to itself until it is
  confirmed or cancelled.
- **Reopen**: a writer reopens an approved or rejected document. Reopen for
  review creates a new version (a copy of the current one) and puts it in
  review, and a rejected document goes back into its plan; the earlier version
  stays in History as the record. Every reviewer then reviews
  the new version. A named reviewer can
  also request changes on a document every reviewer approved, which moves it to
  changes requested and unlocks it. A force approval is final: reviewers cannot
  change it (`review_document` is refused with `document_review_state_invalid`),
  and a writer reopens it for review.
- **Archive**: the owner archives and unarchives (`archive_document`, or the
  Review tab). Unarchive is always allowed and returns the state the document
  had before, reviewers included. Archiving a document out for review means its
  reviewers no longer owe a verdict: it leaves their Waiting for me, and their
  verdicts and the review history stay. An archived document cannot be chosen;
  unarchive it first.
  - **In a project**, a stage keeps the documents it needs, and archiving them
    is refused with `document_archive_blocked` (HTTP 409): the stage's current
    document (the one a single stage counts, or an options stage's overview; a
    set reviewed document by document has none), its
    chosen option, and any option while the stage is choosing. Everything else
    can be archived. The Review tab shows **Archive** disabled with the reason,
    `get_document` returns `archiveBlocked` (`current`, `chosen` or
    `choosing`) to the owner, and the work index offers no Archive on such a
    row.
  - Outside projects (a set of its own, or a document in no set), every
    document its owner holds can be archived, as before.
- **Documents in a set follow their stage.** For a document in a set (a plan, an
  option set, or a stage of a project), the page's banner shows the stage's
  state's one label (see [States](states.md)), not the document's alone: for
  example "In review · 1 of 2 approved · waiting for Lee", "Approved ·
  feature-router is choosing what comes next", or "Moved on · to Critique".
  Markers such as a failed run or a parked project add to the label; the page
  may add a detail line under it. A document in no set shows the same label
  as its Work card (for example "Approved · no next step" or "Approved without
  waiting by Dana (Lee skipped) · no next step"), but keeps its own actions.
  The review actions
  follow the stage too, and the server refuses any action the page does not
  offer, with `document_review_state_invalid`:
  - A reviewer who already gave a verdict is offered **Change my verdict**
    (one button that gives the other verdict), never a fresh Request changes.
    Once the stage has moved on, changing an approval puts the document back to
    changes requested. Nobody is told to ask someone to reopen it.
  - When a reviewer asks for changes, the document goes back for the next
    version at once: the router has it, a reviewer who had not answered is
    offered nothing on this version (they review the next one), and only the
    asker may change their verdict until the next version starts.
  - **Approve without waiting** (force approve in a set) is the final
    approver's, while the document is in review; the owner does not force
    approve a document in a set. Name the owner as final approver if they
    should be able to.
  - **Reopen for review** is the owner's, once the stage has moved on, or once
    a set outside any project is approved. While the project is done or ended
    nothing in it is reopened (`project_closed`): the owner reopens the project
    first. A rejected document is brought back the same way, by
    its owner.
  - While a new version is being written, and after a stage was ended by a
    person, reviewers are offered no verdict.

  A document in no set keeps the rules above.

- **Read only** is separate from the review lock: see [Read only](#read-only).
- **The lock**: an approved, rejected or archived document takes no new version by any
  route (editor, board saves, `publish_version`, restore, agent edits), and its
  threads cannot be sent to an agent: all are refused with `document_locked`. A
  document its planner removed from the plan is read-only to agents too: its
  threads cannot be sent to an agent (`document_locked`) until a later revision
  of the plan writes its file again. Comments stay open. A locked page shows a
  banner at the top saying why it can't be edited (naming the linked agent, for
  members, when it could otherwise be sent to one), with **Reopen for review**
  (which opens the Review tab's confirm step) for a writer, or **Unarchive** for
  the owner of an archived one; anyone else is told whom to ask. A page open when
  the lock lands turns read-only in place, with no reload, and shows the banner;
  edits not yet saved are kept ("Read only: approved · unsaved changes"). After
  a reopen they show as "Unsaved changes" and are saved with the next edit,
  never on a timer; a
  Markdown page is editable again in place, and a design page that was opened
  read-only must be reloaded to edit. An agent edit that finishes after the lock
  is not applied; each thread gets a reply naming the branch with the edit.

Open pages update live (the `review` event). A page opens on the side-panel tab
its address names (`?tab=review`, `comments` or `history`); with none, it opens
on Review when the viewer owes a verdict on the current version, or is the owner
after changes were asked or the writer's run failed, and otherwise on its usual
tab. The top bar shows the state and
approval count beside the title (it opens the Review tab), and a **Review** tab with reviewers, verdicts, history
and the actions you may take. The desktop Viewer's Documents tab shows the state
as a chip. An agent session can wait for approval with `wait_for_review`: create
the document, submit it, send reviewers a comment link if they have no account,
wait, revise on `changes_requested`, continue on `approved`. The wait also
returns when someone else comments (`reason: "comment"`); many MCP clients time
out a request after 60 seconds, so pass `timeoutSeconds` of 50 or less and call
again. Errors:
`document_locked` (409), `document_review_forbidden` (403),
`document_review_state_invalid` (409), `document_reject_not_plan_document` (409)
and `document_version_conflict` (409). See
[Review and approve documents](../help/document-review.md) for the details and
the per-code help articles.

## Read only

A document or design can be **read only**: people may not edit it on its page,
while agents and MCP still publish. Use it when people should change a
document only through comments sent to its agent, so nobody edits it by
accident.

- **What it stops.** The page's editor (the frontmatter box, its **Remove** and
  the `---` shortcut and paste that make frontmatter, and task list checkboxes
  included; a frontmatter box already open turns read-only the moment the lock
  arrives, while **Copy** still works), live typing (every connection to the
  live copy becomes read-only) and the History tab's **Restore**. The page's
  save and restore routes refuse with `document_read_only` (409). Edits typed
  just before are kept: the live copy saves them as usual; a page not editing
  live keeps them unsaved until read only is off.
- **What it does not stop.** Comments, **Send to agent**, review actions,
  `publish_version`, `restore_document_version`, a native agent's
  `doc_publish_version`, and plan revisions. Agents' versions appear live on
  open pages.
- **The review lock.** Independent: approving, rejecting, archiving, reopening
  and unarchiving never change it, and switching it never changes the review
  state. An approved, rejected or archived document is locked for everyone
  whatever read only says.
- **Setting it when created.** `create_document` `readOnly`; a native agent's
  `doc_create` `readOnly`, defaulting to its `documentTools.readOnly`; a coding
  planner's `planDocument.readOnly` for the documents of its plans. An explicit
  `readOnly` argument wins over the agent's default.
- **Switching it.** Members with `write` access: the page's **Read only** switch
  at the right end of the formatting toolbar (a design's canvas toolbar; while
  it is on, the banner that replaces the toolbar keeps it there; screen readers
  read what it does with it), the lock banner's **Make editable**, or
  `set_document_read_only`. Agents, members with `comment` or `read`, and
  share-link guests cannot. Open pages change in place (the `review` event).
  Each switch is recorded as a review event (`read_only_on`, `read_only_off`)
  shown in the Review tab's history; it routes nothing and ends no review round.
- **Where it shows.** `readOnly` in `get_document`, `list_documents`, every
  review tool's result, a native agent's `doc_get` and `doc_list`, and the
  page's review payload.

The help article is [Read-only documents](../help/read-only-documents.md).

## Designs

A design is a set of **boards**: one HTML file per screen, described by a
`manifest.json`, with an optional `brand.md` (up to 64 KB of notes agents may
read). Every change is a new version, as for Markdown, and a design can be
shared, commented on and exported like a document. Its `kind` is `design`
(`list_documents` and `get_document` report it).

Create one with `create_document` and `kind: "design"`, passing `files` (a map
of path to text) or, for a design that lives in a repository, a coding
`agentId`, `repository`, `path` (the directory holding `manifest.json`; `.` for
the repository root) and `baseRef`, with no `files`: Wardby reads the design
from that directory at that branch. A document or design can only be linked to a
repository its agent is already authorized for (`document_repo_link_invalid`
otherwise). Publish changes with `publish_version` and a full `files` map.
The full file set travels in one MCP request, which is capped at 1 MiB, so a
design over about 1 MiB cannot be updated over MCP: change it in the browser
editor, or send its comment threads to the design's agent. Importing from a
repository only creates a design; it does not update one.
`get_document` returns each file as a `--- <path> ---` section of
`documentText`, with `kind`, the file sizes and any `warnings`. A request that
does not fit the document's kind (Markdown for a design, files for a document)
is refused with `document_format_mismatch`.

Creating or publishing normalises the files: the manifest is rewritten in a
fixed layout and each board is sanitised (see [Security](#security)). Anything
that does not follow the format is refused with `board_format_invalid`, whose
message names the board and the kind of problem and never the offending text or
URL. Things removed without refusing (scripts, event handlers, `javascript:`
links, unsupported elements) are listed as warnings on the version.

### Board format v1

The files an agent or a person supplies must follow eight rules: the
`manifest.json` shape and board ids, no JavaScript, all CSS in the file with no
external resources, responsive layout, `#board:<id>` links between boards, CSS
variables on `body`, a size budget per board, and how a saved board layers its styles (`<style data-wardby-base>`, then `<style data-wardby-edits>` holding only the editor's differences). The exact rules, a manifest
example and a copy-ready agent skill are in the help article
`design-boards-format` ([source](../help/design-boards-format.md); read it with
`get_help_article`). Send-to-agent puts the same rules in the task, so a coding
agent follows them without extra setup.
The `get_document`, `publish_version`, `doc_get` and `doc_publish_version`
tool descriptions also say that a value can be in either style block or both,
so a colour or style change made with `edits` should use `all: true` across
the file rather than change one block only.

### Editing designs

The design page edits the current version in a visual editor (GrapesJS, bundled
with Wardby, no CDN). Everyone sees the boards as tabs above the canvas (wrapping
to two lines, then "+N more" with a filter; the current board's tab always
shows), the canvas, the Desktop, Tablet and Phone widths (on the row under the
top bar) for checking the responsive layout, and the **Comments** and
**History** tabs. People with `write` access also get:

- Board actions (**+** to add; rename, move up and down, delete in each tab's ⋯
  menu) and a **Layers** tree at the bottom of the left panel, closed until
  opened (remembered in the browser).
- **Style** and **Settings** tabs (right) for the selected element, with Undo
  and Redo.

Everyone with the design open sees it live, and people with `write` edit it together (see [Live editing](#live-editing)):

- **Boards go live when opened.** The first person to open a board builds its
  live copy from the version's file, and everyone else on that board joins it
  (a page with only `comment` or `read` access waits for someone who can
  edit). Until the board's live copy reaches a page, the board cannot be
  edited there. A board nobody has opened stays as the version's file.
- **Element by element.** Changes reach the others as they are made, text as
  it is typed, without reloading the canvas. Two people changing different
  properties of one element both keep their change, and two people typing in
  the same text box both keep every character (what someone else types in a
  box you are typing in appears when you leave the box; characters two people
  type at the very same spot at the same moment can interleave). If two people
  move the same element at the same moment, the later move stays.
- **Who is where.** Other people's selected elements are outlined in their
  colour with their name ("is typing" while they type in a text box), and each
  board's tab shows a dot for everyone on it. The board list (adding,
  renaming, moving and deleting boards) is shared too.
- **Undo** and **Redo** undo your own changes only, never someone else's.
- **Versions.** The server saves the whole file set as a version, as for
  documents. The page itself saves nothing while live.
- **Checks on every edit.** An edit that breaks the [board format](../help/design-boards-format.md)
  (for example a script or an external image), makes a board larger than
  512 KB, or would show one of the design agent's secret values is refused
  before anyone else receives it
  ([`edit_refused`](../help/errors/edit-refused.md)); the page reloads from
  the server's copy and says why.
- **Agents and `publish_version`.** A published version is merged into the
  live boards element by element, from the version it was based on, so
  people's edits made meanwhile stay; text an agent rewords in a text box
  someone else changed merges word by word (where both changed the same words,
  the published version wins). A board nobody has opened takes the published
  file. A publish based on an older version is merged the same way; when both
  it and a later version changed a board nobody has opened, it is refused
  with `document_version_conflict` (read the latest version and publish
  again).

When the page cannot join live editing (for example no WebSocket through a
proxy), edits save by themselves a moment after you stop, as a new version
that contains only the changed files. If someone else published first, the
page says so and offers to reload rather than overwriting. An edit that would
break the board format (for example an external image) is not saved, and the
page shows the problem.

A board's CSS as written is kept as a **base layer** that always renders as
written; the editor's own changes are saved as a separate block on top. When a
writer opens a version and the page saves the usual way (not live), the page
renders each board as written and in the editor and compares computed styles.
Where they differ it lists "N styles may not be editable on board X" under
**Checks**: the board still looks right, but those styles live only in the
base layer, so the Style panel cannot change them. To change them, edit the
HTML and CSS in the repository or send a comment to a coding agent. (The
comparison switches through every board, so it is not run while editing
live.)

### Comments on boards

Comment threads on a design are **pins**. Press `C` (or use the Comment
button), click an element in the canvas and write the comment; Esc leaves
comment mode. A pin is anchored to the element (its board, its id when it has
one, its tag, its first words and its path), plus the point you clicked as a
fraction of the element's box, so it stays on the element at every device
width. While the design is edited live, a pin also follows its element through
everyone's edits and agents' versions (it is kept on the element itself, not
on its place in the board), and is marked outdated when the element is
deleted. Open threads show as numbered pins; a resolved or outdated thread shows
its pin only while it is selected. When a new version no longer contains the
element, the thread is marked outdated, as for Markdown text. Replies,
mentions, resolve and reopen, live updates and share-link guests work as for
documents, and the Comments tab is the same list.

### Overview and Play

**Overview** shows every board at once as a scaled tile; picking a tile opens
that board in the editor. **Play** shows the design as a prototype, one board at
a time at Desktop, Tablet or Phone width: `#board:<id>` links move between
boards, Back steps back and Exit closes it. Both render boards in sandboxed
frames that cannot run script (see [Security](#security)), for every viewer
including share-link readers.

### Design version history

The **History** tab lists versions as the History tab does for documents. Click a
version to see its boards read-only in a layer over the canvas (the editor
cannot be reached while it is open, and comments pause); **Restore this
version** (members with `write`) publishes its files as a new version, with the
same `document_version_conflict` and `document_version_is_latest` checks as for
documents. Over MCP use `list_document_versions` and `restore_document_version`.

## Deleted comments

People delete only their own comments; agents never delete comments. Rows are
kept in the database, but what was deleted is never shown again:

- A deleted comment that has at least one remaining comment after it is shown
  in its place as "Comment deleted": no text, author, avatar or edit time. MCP
  `list_comment_threads` and `get_comment_thread` list it under
  `deletedComments` (`id`, `deleted: true`, `createdAt`) and as "Comment
  deleted" in `threadsText`; `commentIds` lists the remaining comments. The
  agent tools `doc_list_threads` and `doc_get_thread` give it as
  `{ id, deleted: true, createdAt }`, and a task sent to an agent says
  "Comment deleted".
- Deleted comments after the last remaining one are left out.
- The thread's starter is whoever wrote its first comment, deleted or not:
  they keep the right to resolve and reopen it, and it stays under **Mine**.
- A thread whose comments are all deleted is gone for everyone: no highlight or
  pin, no panel row or count, and it is left out of every listing. Reading,
  replying to, resolving, reopening or sending it answers `comment_not_found`
  (the agent tools answer `document_not_found`, as for an unknown thread), and
  an agent's answer to it is not posted. Its number is not reused.

## Names and privacy

Members appear under the display name the identity provider gives
(the `name` or `preferred_username` claim), then their linked GitHub login, then a short tail of
their subject. Guests pick a name (1-40 characters, not containing "agent" or
"via", not the name of the document's owner or a member granted access to it,
compared case-insensitively after Unicode normalisation; two guests may share a
name, and each is shown with "(guest)"). Names are always HTML-escaped when shown. A
guest's optional email is stored but never shown on the page. Agent replies are
labelled as the agent.

## Share links and guests

The document's owner and anyone with `write` access (people only, never an
agent or a guest) can make share links. The owner lists and revokes every link
on the document; a writer lists and revokes only the links they made, and
revoking someone else's is refused with `document_access_denied`.

On the document and design pages, **Share** in the top bar (shown to members
with `write` access) makes a comment link with the default expiry and copies it
to the clipboard in one click: "Comment link copied. Anyone with it can read and
comment for 14 days." If the browser does not allow the copy, the link shows in
a read-only box with **Copy**. The link is shown only while that note or box is
open; Wardby never shows it again. For a view link or another expiry, use
`create_share_link`.

`create_share_link` returns `https://<your-host>/s/<token>` once; only a hash
is stored, so a lost link must be replaced. Over stdio, links use the origin of
`MCP_CANONICAL_URI` when it is set; without it the document and share tools
return the path only (`path`, or `pagePath` where `path` is the repository
file) with a note, so open it on the address that serves Wardby's pages. `permission` is `view` or `comment`;
`expiresInDays` is 1-90 (default 14). Guests can read the current version and
(with `comment`) start threads and reply, 30 an hour per guest; one link
accepts 20 guest registrations an hour. They can open the History tab and see
earlier versions and their changes, but cannot edit, restore, send to an agent
or share. Revoking a link signs its guests out at once;
expiring does the same on their next request.

Treat the URL as a bearer secret: anyone with it has the access, and guest
names prove nothing. Use short expiries, revoke when finished, and keep
sensitive material out of shared documents. Wardby does not rate-limit by
network address (it cannot know the real client address behind your load
balancer); put abuse controls for the `/s/` paths at your edge if the link is
public.

## Document sets over MCP

A person groups documents into a set from an MCP client, as a native agent does
with `doc_create` `set` (see [Documents from native agents](#documents-from-native-agents)):

- `create_document` `set` creates the document in a set, with `option` for an
  alternative and `partOf` for an option of an options stage's overview (see
  [Review routing](#review-routing)). `add_to_set { documentIds, set }` adds 1 to 50 existing
  documents, or starts a set from them, in one transaction: every document
  joins or nothing changes. `remove_from_set { documentId }` takes one out.
- `set` is a set id, or a name. A name finds the set of that name the
  documents' owner started over MCP, or starts one owned by them: these names
  are unique per owner (`DocumentSet.ownedName`), while an agent's set names
  count only inside its run, so an agent's set is joined by its id. A set
  started over MCP has no creating agent (`agentId` null) and no run, and that
  gives no agent access to its documents.
- The documents and the set have one owner (`document_set_owner_mismatch`),
  and the caller needs write access to every document and to the set
  (`document_set_not_found` otherwise, the same for a set that does not exist).
- **Routers.** The set's router is the `routerAgentId` given when the set has
  none (a router agent the caller can run), or none: review actions then go to
  the reviewRouter of the writer of the document acted on, as for a document
  outside a set. A document whose own router differs is refused with
  `document_set_router_conflict` unless `clearRouter: true`, which drops it
  (`clearedRouters` in the result).
- **Issues.** A joining document's issue links move onto the set, merged with
  the set's own; a document taken out gets its own copies of the set's links,
  no router and no option label. A set left with no documents is deleted.
- **Refused:** plan sets and plan documents (`document_set_plan`); an approved,
  rejected or archived document (`document_locked`); adding to an approved set
  (`document_set_approved`); a document already in another set
  (`document_in_other_set`); `remove_from_set` on a document in no set
  (`document_not_in_set`); `option` or `routerAgentId` without `set`, or more
  than 50 documents (`document_set_invalid`).

Help: `document-sets` and the `errors/` articles for each code.

## Documents from native agents

A native agent whose owner sets `documentTools` gets built-in `doc_*` tools in
its runs: `doc_list`, `doc_get`, `doc_search`, `doc_list_threads` and
`doc_get_thread`, and at
`access: "write"` also `doc_create`, `doc_publish_version`,
`doc_reply_to_thread`, `doc_resolve_thread`, `doc_pin` (pin a document on the
project the run works for) and `doc_submit_for_review`. They run
in the control plane, never in the sandbox, and act as the agent, not as its
owner.

| Field             | Meaning                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `access`          | `read` (read tools only, and read at most on every document) or `write`.                                                |
| `reviewers`       | 1 to 50 people who can read the agent; default the owner. A document the agent submits goes to them.                    |
| `finalApproverId` | Optional person who may force an approval.                                                                              |
| `maxNewPerRun`    | New documents one run may create, 1 to 20; default 5 (`document_run_limit`). The count survives a resumed run.          |
| `plans`           | Up to 20 planner agents (with `planDocument`) whose plan documents the agent may read and comment on, never publish to. |
| `readOnly`        | Default `false`. `true`: the documents the agent creates start [read only](#read-only); `doc_create` `readOnly` wins.   |

Set it with `update_agent` or `create_agent` on a native agent (`null` turns it
off; an invalid setting is refused with a 400 starting
`document_tools_invalid: ` and the reason, e.g. `document_tools_invalid: only native
agents take documentTools.`; schema-level violations such as an out-of-range
`maxNewPerRun`, an empty `reviewers` list or unknown fields are refused earlier as
`Invalid create_agent/update_agent arguments: …`). It is read again on every
call. It is owner-only and counts as an owner binding: an agent everyone can
write cannot have it, and an agent that has it cannot be opened to everyone
with write. On `create_agent` only the owner can be a reviewer; share the agent
and then add other reviewers with `update_agent`. `make_owner` between two
owners turns it off and removes the document grants others gave the agent,
except on documents the new owner owns (`documentGrantsRemoved`); adopting an
agent that had no owner keeps both.

**Upgrading: `doc_` tool names.** Names starting with `doc_` are reserved for
these tools: `create_tool` and `wardby tool create` refuse a new one, an import
skips one with a warning, and `attach_mcp_server` refuses a server whose exposed
tool names start with `doc_`. A tool created under such a name before the
upgrade keeps working and can still be attached, but if its name is one of the
ten built-in names and the agent has `documentTools`, every call to that name
goes to the built-in tool and yours is never reached. Create it again under
another name, attach that, and detach the old one before turning
`documentTools` on.

**What the agent can reach.** Never its owner's access. Only: a document linked
to it as writer (`doc_create`, or `create_document` or `link_document` with
`agentId` alone for a native agent with `access: "write"` that you can
execute), while the document's owner can still execute the agent; agent grants
at `read` or `comment`; and the plan documents of `plans` at `comment`, while
the agent's owner can still execute the planner. Executing counts the agents a
person owns, those a team they belong to owns, and those they were granted
`execute` on, with team membership read on every check. Anything else is
`document_not_found`.

**What it never does.** Approve, force-approve, reopen, archive, share, grant,
or start comment threads. It replies to and resolves threads, and submits for
review to the setting's reviewers, only on documents its owner owns
(`document_review_forbidden` otherwise). The documents it creates are its
owner's; an owner-less agent's write tools return `document_agent_unavailable`.

**Reviewer notes.** `doc_get` includes each reviewer's verdict, the version it
was given on and their note (`null` when none), and the latest review events
(kind, version, reviewer name, note; newest first, up to 10), so an agent can act
on a rejection that has only a note. Reviewers are named, never identified by id
or email. Notes are redacted by exact secret value when stored, and reach the
model as untrusted tool-result text.

**Limits.** `doc_get` reads a document of up to 60,000 characters (the same cap
as send to agent) and a design of up to 200,000 characters (all its files) in
one call; a larger one is refused with `document_too_large_for_agent`, which for
a design lists every file and its size and for a document gives its `outline`
(`doc_get` `section` then reads one section at a time). `doc_get` `paths` reads a few files of a
design at a time, `doc_publish_version` `merge: true` sends only the files that
changed (every other file is kept from `baseNumber`; a board the manifest no
longer lists is deleted), `doc_publish_version` `edits` send only exact text
changes, and `doc_create` and `doc_publish_version` warn when a
design is over the read limit. `doc_publish_version` requires `baseNumber`, the version the agent read; a newer
version means `document_version_conflict`. An approved or archived document is
locked (`document_locked`). Tool failures are JSON results with an `error` code.

**Send threads to agent.** On a document whose writer is a native agent, a send
starts a native run with the trigger `comment`. The agent reads the threads,
publishes one revision and replies; threads it leaves unanswered get the usual
no-reply note. There is no automatic merge. A send is `document_not_agent_linked`
when the agent has no `documentTools` setting, and `document_agent_unavailable`
when its setting is no longer `write` or the document's owner lost `execute`.

## Review routing

A **router** is a native agent that decides who works next when someone acts on a
document, a design or a set in review. Wardby starts it with a short description
of the action; it reads the documents and starts the agents that should do the
next piece of work, each with its own task, using its `delegate_to_*` tools
(attach them with `attach_subagent`). With no router in play, review actions
start nothing. The short guide is the help article
[Route work from reviews](../help/route-work-from-reviews.md).

| Setting or tool                             | Who                           | Meaning                                                                                                                                                                                         |
| ------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `router` on `create_agent` / `update_agent` | Agent owner                   | The agent routes work. Native agents only; needs a `description` and `documentTools`. Refused with `review_router_invalid`.                                                                     |
| `description`                               | Anyone who can edit the agent | What work the router takes; `request_work` ranks routers by it.                                                                                                                                 |
| `reviewRouter`                              | Agent owner                   | On a writer or planner: the router that gets reviews of its documents when no router started the work. A router the owner can run.                                                              |
| `maxStartsPerDecision` (1 to 100)           | Agent owner                   | The most agents one person decision may start (default 20).                                                                                                                                     |
| `stages` on `create_agent` / `update_agent` | Agent owner                   | On a router: an ordered list of 1 to 20 `{ label, shape, optional? }` (below). `null` clears it; turning `router` off clears it. Refused with `agent_stages_invalid`.                           |
| `link_document` `routerAgentId`             | Document owner                | Change or clear (`null`) the router of a document not in a set; a router the caller can run.                                                                                                    |
| `request_work`                              | Anyone with `runs:trigger`    | Without `router`, ranks up to 5 routers you can run by their descriptions, plus up to 5 exposed tools you can call (`tools`), and starts nothing; with `router`, starts it with your `request`. |
| `request_work` `startAt`                    | Anyone with `runs:trigger`    | With `router`: a label on that router's stage list to start the work at; refused with `project_stage_unknown` otherwise.                                                                        |
| `request_work` `documents`                  | Anyone with `runs:trigger`    | With `router`: up to 20 document ids you can read; the router and the agents it starts may read them for this request only. Refused with `document_not_found`.                                  |
| `request_work` `issue`                      | Anyone with `runs:trigger`    | With `router`: `jira:KEY` or `github:owner/repo#n`, tracked by an agent you can read; the run counts toward it. Refused with `issue_not_tracked`.                                               |
| `trigger_agent` `documents`                 | Anyone who can run the router | On a router: up to 20 document ids you can read, as `request_work` `documents`.                                                                                                                 |

**Which router.** The router whose work produced the document, found up the run
tree when the document is created (router, then lead, then writer, at any
depth). Otherwise the writer's `reviewRouter`, read when the action happens.
A router is checked again when each action happens: it must still be
`router: true`, and a router the document's owner set with `link_document` must
still be one the owner can run, and a writer's `reviewRouter` one the writer's
owner can run (a router recorded from the run tree needs nothing more). "Can
run" counts a router the person owns, one a team they belong to owns, and one
they were granted `execute` on; team membership is read on every check, so a
person removed from a team loses its routers at once. A router
that fails the check is skipped, as if it were not set; when none is left,
nothing starts. Documents in a set route through the set and take no router of
their own (`link_document` refuses `routerAgentId` for them).

**Which actions.** Every review action: submitted, revised (the first version
published after changes were requested), updated (an agent publishing a new
version of a document that is still in review, as a fix round does; a person's
edits in review record nothing), approved (and force approved), option
chosen, changes requested, rejected, reopened, archived, unarchived and
reviewers changed. A plan routes as one piece of work: it enters review once
per round (its first submit or revision routes, a later document's in the same
round routes nothing, and a published plan's documents enter review together;
a round ends when a document gets changes requested, is rejected, reopened,
archived or unarchived, not on an approval), then the approval that completes
the plan, a choice (once, not once per document) and each other action once. A
plan approval routes only for the action that completed it, and an approval
completed without a review action (for example removing the last waiting
document) does not route. A native agent's set routes each of its documents'
actions on their own, except that a group of alternatives enters review once
per round and a choice between them routes once (below). An action an agent
takes in its own run (`doc_submit_for_review`, or `doc_publish_version` on a
document in review) routes the same way as a person's: the router starts as its
own run, not as part of the agent's, so a handoff from draft to review to the
next agent needs no one to start it. Each action routes once; a failure to
start the router never fails or undoes the action.

**One router run at a time.** A set (or a document outside one) has at most one
router run starting or running. An action that arrives meanwhile waits (the
Routing section shows "Waiting"); when that run ends, the scheduler leader
starts one router run for every action that waited, its task listing each of
them oldest first (up to 20), so five submits in a row cost two router runs,
not five, and two runs never act on the same work at once. Archiving documents
of a set routes once for the set, until another kind of action happens in it.
A router start that never finishes (the control plane stopped between reserving
the slot and recording the outcome) is settled after five minutes: as started
when its run exists, otherwise as `route_failed`, together with the actions
that were waiting on it, so the work is never stuck and the Routing section says
so. Such an action is not retried; act on the document again to route it.

**Sets made by native agents.** A native writer starts a set with
`doc_create` `set` (a name): one piece of work, such as a concept, its epic,
wireframes and stories. A document an agent creates while working on a
document of a native set joins that set: one whose comment threads were sent
to the run, or one granted to the run or a run above it (a routed run's
documents), when `doc_create` names no `set` or names that set. A `set` with
another name wins and starts that set: each stage of a routed loop (concepts,
then the epic, then stories) is its own set, though each is started from an
approval in the one before. `doc_create` returns the set the document is in.
Each document is reviewed and routed on its own, named with its
set; the router's task lists the set's documents with their titles and review
states, and the router and the agents it starts can read them all. A writer of
one document of a set reads the set's other documents with the same owner, and
`doc_get` returns the set (`set.name`, `set.documents`).

Documents with `option` labels of one family (`wireframes-a`,
`wireframes-b`; labels with no family, such as `go`, are one group) are
alternatives: a group enters review once per round, a person picks one with
**Choose this option** (or `choose_plan_option`), which rejects only the other
alternatives of its group (`document_choice_not_alternative` for anything
else), and the choice is one action for the router. Every page of the set
shows the same list as a plan (**Documents in this set**, or **Parts of this
feature** when the set is a project's stage), headed by the set's name and "2 of
5 approved", with each group and its **Pick** step and the other documents
under **Other documents**. There is no `plan.md`, no plan links and nothing
to build. Under **Approve**, the Review tab lists the set's documents that are
not approved yet. A share-link guest sees only the document their link opens,
with no count.

**The note.** `submit_for_review`, an approval, a choice and a request for
changes take an optional `note` (up to the review-note limit). It reaches the
router labelled as that person's, with secret values removed as for any review
note.

**The router's task.** Fixed text written by Wardby: the action, the documents
by id (with option labels, titles and review states), the set a document is
in, who acted, the note, and "The builder for this plan was already started." when the plan's `onApproved` is `build`, and "Update the Critique
from Directions v2." for each later stage whose update is ready (the earlier stage's new version is approved and no
agent has started on the later stage yet). It carries no
document content. The router and the agents it starts read those documents by id
with `doc_get` for the length of their run. A router with `documentTools` also
lists in `doc_list` the documents made by the agents it started and the agents
those started (read access; a document its owner only linked to it with
`link_document` is not included), each row with its set (`set.id`, `set.name`)
and option label; `doc_list` `set` (a name or id) keeps one set's documents, so
a router can check whether a stage already has work before it starts an agent.
A native agent it starts needs `documentTools` when the router was
given documents, else the start is refused with
`review_route_target_no_documents` (a `request_work` run without `documents`
has none, so any attached agent may take it). A coding agent gets the documents as files in
`/tmp/wardby-plan` (a planner gets none), and documents too large for a coding
run refuse with `plan_too_large`. An agent owned by
someone else runs its own instructions, and the router's task text is dropped.

**Limits.** `maxStartsPerDecision` counts start attempts for one person decision
across every router run that agents' own actions set off. Each such router run
is itself one start, and so is a router run set off by a plan that a planner in
the work publishes. A start refused later (for example for budget) still
counts, and a gateway crash in the middle of a start can count it once more.
Past it a start is refused with `review_route_limit` (a router run past it is not
started); the person's next action starts a new count.
`maxDelegationsPerRun` still limits each run. The router run's budget covers the
agents it starts, and it can start only its attached agents that its owner can
run.

**Asking for work.** `request_work` lets a person describe work in plain words.
Without `router` it also lists the exposed tools the person can call that fit
the request (`tools`), so a quick question can go to `call_exposed_tool` instead
of a router run (see [tools over MCP](../help/tools-over-mcp.md)).
With `router` the router starts with the request as its task; `router: true`
means people who can run it may send requests. Assistants are told to start the
router when one clearly fits and to ask when several do. Documents the work
produces route back to it. A Jira project, repository, schedule or webhook can
be linked to a router like to any agent.

A request can carry what the work needs, checked before anything starts:

| Argument    | What it does                                                                                                                                                                                                                                                              | Refused with                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `documents` | Up to 20 document ids. The router run gets read on each for its run tree only (the router and every agent below it), as a routed review action's documents; no standing share is made. The task lists them after the request. `trigger_agent` on a router takes the same. | `document_not_found` when you cannot read one; nothing starts                                                            |
| `issue`     | `jira:KEY` or `github:owner/repo#n`. The router run counts toward the issue, and the sets its run tree makes are linked to it, so the project takes it as its issue.                                                                                                      | `issue_not_tracked` unless an agent you can read links its project or repository; `invalid_request` when it is not a ref |

Without `router`, `request_work` ignores both.

**Stage list.** A router may have an ordered stage list (`stages`), each entry
a `label` (1 to 60 characters, unique ignoring case), a `shape` (`single`: one
current document is reviewed; `options`: an overview is reviewed, then one
option is chosen; `bundle`: every document of the set; `children`: the
project's child projects), `optional` (added only when the router chooses
it) and `match` (the set name the entry matches when it differs from the label:
an exact name or `*suffix`, ignoring case, 1 to 120 characters; no two entries
may be able to match one set name, counting labels of entries without one).
Turning `router` off keeps the list, unused until `router` is on again; while
it is off the list can be cleared but not changed. With a list:

- the router's task (and a `request_work` task, after the request) lists the
  stages in order with which are started, the current one, which were not
  run and each entry's `match`, and tells it to name a stage's set to fit its
  `match` (else after its label), add no stage that
  is not on the list, and pass the label as `stage` when it delegates the work
  that starts a stage;
- a set the work makes becomes the entry its name matches (the entry's `match`,
  else its label, ignoring case), else the next entry after the project's last stage that is not
  optional; the stage takes the entry's label and shape (a plan set is always a
  bundle, whatever the entry's shape).
  A set coming past the end of the list gets no stage and stays loose;
- a stage starts once per project, even when several router runs of the
  project run at the same time: a router's `delegate_to_*` call with `stage`
  claims that entry just before its sub-agent starts (after every other check,
  so a delegation refused for another reason claims nothing), and a run working for the
  project that makes a set whose name matches an entry claims it before the set is
  made. Either is refused with `stage_exists` (naming the existing set, and the
  run that made it or is starting it) when the stage already has a set in the
  project or another run of the project holds it. A claim is held until its run
  ends; the sub-agent the holder delegated to is never refused by it, but a
  stage that already has a set is taken for every run. A `stage` that is not
  on the project's router's list, or passed by an agent with no stage list of
  its own, is refused with `project_stage_unknown`;
- `request_work` `startAt` stores the project's start stage
  (`Project.startStage`): the first set becomes that entry;
- the Projects strip shows list entries with no stage as Not run (`Label · Not run`,
  code `not_run`, `stageId` null): before the start stage, passed over, and
  after the last stage while the project is open or parked; optional entries
  only once started, nothing past the list, and nothing when no stage of the
  project is on the list;
- a `children` entry becomes a stage with no set of its own when it is the
  entry right after the project's last stage, that stage is approved, and the
  project has at least one child project (a non-optional entry is added when
  reached even with none). It is added when a routed review action reaches it,
  or when a child project gets the project as its parent (from its issue or by
  hand); the stage before it then reads **moved on**. The stage counts the
  project's child projects: its chip reads `Wait for tickets · Waiting on children` (code
  `waiting_on_children`, while the project stays `open`) until the router
  starts the next stage (moved on) or starts nothing more (last stage done),
  even once every child project is done or ended. Each time a child project
  finishes (done, marked done or stopped), the parent's router is asked what
  comes next, with the task line "Child project <id> is done: 1 of 2 done."
  (ids and counts only). It starts once the parent's previous router run has
  ended, and not while the parent is parked, done or ended. A stuck child is ended, or the parent is marked done.

Without a list the router decides freely, each set is a `bundle` stage named
after the set, and only started stages are shown. There is no web form for the
list yet. Help: `router-stage-list`, `errors/agent-stages-invalid`,
`errors/project-stage-unknown`, `projects` (parent and child projects),
`errors/project-parent-cycle`, `errors/project-parent-not-found`.

**Options stages.** On an `options` stage, the overview is the counted
document and its options point at it with `create_document` `partOf` or
`doc_create` `partOf` (`Document.partOfId`: a document of the same set, not
itself an option, not archived; else `document_part_of_invalid` and nothing is
created). Once the overview is approved the stage is Choosing, and the
project's owner chooses with `choose_plan_option` (or the web review API's
`choose` action, posted to the option, with an optional `note`; on the page,
**Choose an option** on the overview's Review tab, or **Pick an option…** in the
stage list, opens the compare page: every live option on a card (its version
and writer, its state, its open comments and its opening paragraph; a design
option shows its first board instead, framed from `GET /d/api/<id>/board-preview`,
which serves that board's HTML, links removed, under its own sandboxed policy
(`sandbox; default-src 'none'`, framed only by this site, members only); document and design
pages therefore allow `frame-src 'self'`), side by side or one at a time, each with **Open in full** and **Choose …**, which asks
first and takes an optional note; an option's own page offers **Choose this
option**, which asks the same question): `Stage.chosenDocumentId` is stored with one `chosen` review
event on the overview (the option's label in its note, redacted as any review
note), the chosen option reads Chosen and the other options read Not chosen
(before the choice each option reads Option, not chosen yet, and is never
reviewed itself: `submit_for_review` on an option is refused with
`document_review_state_invalid`, before or after the choice, and its Review
tab shows only its own state), nothing is rejected and `reject` is ignored. It is refused with `document_review_state_invalid` unless the stage
offers Choose an option (Choosing, and the viewer owns the project; an archived
option is never chosen), and with `document_choice_not_alternative` for a
document that is not a live option of the overview. The router is told
`option chosen`. Changing the pick after the stage moved on is Reopen, then
choose. Loose sets and other shapes keep the choice that rejects the other
alternatives. Help: `errors/document-part-of-invalid`.

**Documents a stage does not count.** Every document in a stage's set has a
state. A `single` stage counts one document (its current one, else the newest
that is not part of another); an `options` stage counts its overview and lists
its options. Any other live document in the set (an older draft, a note or a
side document) reads **Content · not in review**: it is never reviewed, it is
not a card of its own on the Work page (it is listed with its set's documents),
and `submit_for_review` (or the page's Start review) on it is refused with
`document_review_state_invalid`. A `bundle` stage counts every document, so it
has none. Help: `states`.

**Visibility.** `trigger_agent` on a writer with a `reviewRouter` adds
`reviewsGoTo` (only while it is `router: true` and you can run it).
`list_agent_links` adds `routes_reviews` links, and a router keeps a `manual`
entry point. The page's
Review tab has a **Routing** section: the router (or "No router: review actions
start nothing."), each action's outcome, the agents started (the 10 newest per
action) and the first line of their task, with secret values removed, and a
sentence when a start was refused (`route_failed`, `run_refused`, `run_failed`,
`review_router_invalid`, `review_route_limit`). On the tab, task text is shown
only to the document's owner and people who can run that router; the person who
started an action can still open its runs with `get_run`. A share-link guest,
named or anonymous, sees no Routing section: router and agent names stay inside
your instance. An action whose
router run already started agents keeps showing them when a later start is
refused (the router gets the refusal as its tool result).

## Sending threads to a coding agent

Link a document to a repository file at creation (`create_document` with
`agentId`, `repository` and `path` together), or later with `link_document`. (A design links to a directory
instead; see [Sending design threads](#sending-design-threads).) The agent must be a coding
agent you own, or one whose owner set `codingProfile.allowWebhookTaskOverride`
and granted you `execute`: a send hands the agent task text, the same rule as
`trigger_agent`. `path` is a repository-relative `.md` file of plain segments
(letters, digits, `.`, `_`, `-`; at most 256 characters); `baseRef`, if given,
must be a valid branch name. The repository must be one the agent is already
authorized for (its coding repository, or one on its repository list that is
linked), so linking a document never widens what an agent can reach; otherwise
`create_document` answers `document_repo_link_invalid`, and a send re-checks it.
An `agentId` without a repository follows the same rule.

`link_document` takes the same `agentId`, `repository`, `path` and `baseRef` for
a document you own, and replaces its link; for a design it needs `baseRef`.
`unlink: true` clears the link. The content is not changed, and the next send
uses the new link. Only the owner may change a link (`document_access_denied`
for anyone else), and not while threads are with the agent: a run publishes
back through the link it started with, so a change then answers
`document_link_busy`.
Then a person with `write` access sends open threads (up to 50) from the page or
with `send_threads_to_agent`. Wardby starts one coding run (run trigger
`comment`) with the document, the threads and the file path; when it ends, the
file at the run's head ref becomes the next version if the document has not
changed meanwhile (see [When the document changed while the agent
worked](#when-the-document-changed-while-the-agent-worked)), and the agent
replies on each thread and resolves those it addressed.

Limits: 30 sends per document per hour, a document up to 60,000 characters,
one run per thread at a time. The document owner must keep `execute` on the
agent and remain allowed to give it task text (its owner, or the owner's
`allowWebhookTaskOverride`); every send checks this again. A native agent with `documentTools` can be the writer too; see [Documents from native agents](#documents-from-native-agents). Documents with
images, numbered task lists or raw HTML open comment-only in the page, because the
editor would rewrite them.

The task text is also redacted at send time against the agent's current secret
values, so a value that became a secret after the version was published does not
reach the run.

Secret values of the linked agent are replaced in document titles, document
and comment text before they are stored, so a pasted secret does not become
document content. The file an agent run writes, and its replies, are also
checked for token-shaped values (provider keys, Git host tokens) before they are
published.

### Sending design threads

A design links to a repository **directory** holding `manifest.json` (`path`;
`.` for the root) and needs a `baseRef`, the branch the agent's run starts from.
Any coding agent works, Codex or Claude Code, with the same rules as for a
document. A send compares the design in Wardby with the directory at `baseRef`
and puts only the files that differ in the task (and lists files to delete);
board files already in the repository are not repeated. The whole task, with
the threads and the agent's own instructions, must fit the 64 KiB coding-task
limit, or the send is refused with `document_too_large_for_agent`. The threads
are pins, so each is described by its board, the element's tag, its first words
and its path. The task states the [board format](#board-format-v1) rules. When
the run ends, the design directory at the run's head ref becomes the next
version if the design has not changed meanwhile, with the same normalisation
and sanitising as any publish (a result that breaks the format counts as a
failed run: the threads get the failed reply and the design is not changed). If the design in the
repository cannot be read (a board missing or too large), the send fails with
`document_send_failed` and no thread changes.

### When the document changed while the agent worked

A newer version published while the run worked is never overwritten. Wardby
tries three things in order:

1. **A merge.** The agent's edit, the newer version and the version that was
   sent are compared file by file (a design's `manifest.json` and each board, a
   missing file meaning deleted; a Markdown document is one file). A file only
   one side changed takes that side's text; a file both changed the same way is
   kept. A file both changed is merged line by line when the two sides' changes
   neither overlap nor touch (adjacent lines count as touching): an edit to one
   paragraph and an edit to another both land, as do edits to two separate
   style rules of a board. Blank lines at the end of a file are set aside
   first, so adding or dropping one is never a conflict. Changes to the same or adjacent lines, or a file too
   different to compare line by line, make that file a conflict; no conflict
   markers are ever written. If no file conflicts, the merge is published
   through the normal publish path (normalising, sanitising and redaction; a
   merge those checks refuse counts as a conflict) with the summary
   `Agent edit for comment threads #2 (merged with v3)`, and the replies and
   resolving follow as for any send.
2. **One reconcile run.** Otherwise Wardby starts one more coding run, trigger
   `comment`, as the person who sent the threads, on the latest version, for
   the threads still open or outdated (a thread closed meanwhile is left out and
   gets no reply). Its task holds the current content (built as for a send) and
   the agent's earlier edit (a design's changed files, or the whole edited
   Markdown; when those and the current content together do not fit the
   coding-task limit, a unified diff of each changed file against the version
   that was sent instead), all redacted against the agent's current secret values and
   wrapped as untrusted content, and asks the agent to re-apply its change on
   top of the current version and reply on the threads. Every check a send makes is made again: the sender's
   `write` access, the owner's `execute` on the agent, the agent's link and
   authorisation for the repository, the hourly send limit and the task size.
   Each thread first gets the agent note "The document changed while the agent
   worked, so it is re-applying its edit on version N." The reconcile run is a
   fresh run for every coding agent kind, not a resumed session; its result is
   published like a send's, merge included.
3. **The conflict note.** If the edit is too large to send back even as a diff,
   each thread gets "The document changed after this was sent, and the agent's
   edit is too large to re-apply automatically, so it was not applied. It is on
   branch …". If a reconcile run cannot start for another reason, or a reconcile run's
   own edit conflicts and cannot be merged, each thread gets "The document
   changed after this was sent, so the agent's edit was not applied. It is on
   branch …" and stays open. If the reconcile run itself fails, times out or is
   refused, each thread gets "The agent run that re-applied the edit on the
   newer version failed, so the document was not changed. The earlier edit is
   on branch …", naming the first run's branch, and stays open. There is at
   most one reconcile run per send; a person can send the threads again.

## Exports

| Format       | For                  | Result                                                               | Needs the renderer |
| ------------ | -------------------- | -------------------------------------------------------------------- | ------------------ |
| `board-html` | a design             | One board's HTML file (`board` required)                             | no                 |
| `prototype`  | a design             | One HTML file with a board switcher and working links between boards | no                 |
| `png`        | a design             | One board as an image (`board` required)                             | yes                |
| `pdf`        | a design or Markdown | All boards of a design, or a paginated A4 PDF of a Markdown document | yes                |
| `markdown`   | a Markdown document  | The stored Markdown as `<title>.md`, frontmatter included            | no                 |

A Markdown document exports as PDF or Markdown (`export_format_unsupported`
otherwise). The Markdown file is exactly the stored text of that version,
YAML frontmatter included, with nothing rendered or rewritten, sent as
`text/markdown; charset=utf-8`; anyone who can read the document can download
it, read-only readers and share-link readers included. A Markdown PDF shows a [diagram](#diagrams) as its source in a code block, and
highlights code blocks as the page does, diff bands included. It shows leading
YAML frontmatter as one small line of properties (YAML that does not parse
prints as written).
Both kinds have an **Export** menu in the page's top bar: on a document page it
offers **PDF** and **Markdown (.md)**. PDF (and a design's PNG and PDF) stays
listed on a server with no renderer; choosing it then says export isn't set up,
without sending a request. While an older version is open from History, the
menu exports that version. An export covers the current version, or the one you
ask for (`versionNumber`). A Markdown PDF leaves out images that are not embedded as
`data:` URLs.

Page API: `GET /d/api/<id>/export?format=board-html|prototype|markdown&board=&version=`
(share-readable) and, for PNG and PDF, `POST /d/api/<id>/exports` with
`{ format, board?, versionNumber? }` (answers 202 with `exportId`), then
`GET /d/api/exports/<exportId>` for the status and `.../file` for the bytes.
Over MCP, `export_document` does the same and waits up to 150 seconds for PNG
and PDF (image and embedded-resource results); HTML and Markdown come back as `fileText`,
wrapped as untrusted tool output. A PNG or PDF export still running after 150
seconds (for example while the renderer wakes on a cold node) returns
`{ "exportId": "...", "status": "running" }` instead; call `export_document`
again with the same arguments plus `exportId` to keep waiting for that export
without starting another.

HTML files carry no script except the prototype's switcher, which the file's
own Content-Security-Policy allows by hash; boards sit in sandboxed frames (see
[Security](#security)). A rendered export is kept for one hour and can be read
only by whoever asked for it. Anonymous share-link readers can download HTML and
Markdown exports but need to sign in or register as a guest to ask for PNG or PDF
(`export_sign_in_required`). The stored content was redacted against the linked
agent's secret values when it was written, so exports hold none.

### The renderer

PNG and PDF need the server's renderer; without one the request is refused with
`export_renderer_unavailable` (HTTP 503) and nothing is queued. The renderer is
an optional service (headless Chromium, no egress, no database or secrets) that
the control plane calls over HTTP.

| Variable              | Default             | Meaning                                                                                                                      |
| --------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `WARDBY_RENDERER_URL` | unset (no renderer) | Base URL of the renderer, `http(s)://host:port` with no credentials, query or fragment. Unset turns PNG and PDF exports off. |
| `RENDERER_DEPLOYMENT` | `wardby-renderer`   | The Kubernetes Deployment low-power mode scales for the renderer.                                                            |
| `PORT`                | `8796`              | On the renderer service itself (not the control plane): the port it listens on.                                              |

Where to turn it on:

- **GKE:** set `WARDBY_RENDERER=true` for `deploy/gke/up.sh`; it builds the
  image, applies the manifests and sets `WARDBY_RENDERER_URL`
  ([renderer](../deploy/gke/README.md#pngpdf-export-renderer-optional)).
- **EKS:** the Terraform module creates the image repository; build, apply and
  configure as in [the AWS module](../deploy/aws/README.md#pngpdf-export-renderer-optional).
- **Local:** build the image (`npm run renderer:image:local`), then
  `docker compose -f deploy/local/docker-compose.renderer.yml up -d` and start
  the control plane with `WARDBY_RENDERER_URL=http://127.0.0.1:8796`.

On Kubernetes the pod asks for 500m CPU and 2 GiB of memory (the most it needs
while buffering several renders at once), with a health check that restarts it
if Chromium crashes or renders get stuck. In low-power mode it sleeps when no
export was requested in the idle window; the first export after that waits for
it to wake (about 20 seconds normally, but a cold node can take minutes, and the
wait gives up after 5 minutes with `export_renderer_unavailable`; retrying
usually works). `power_sleep` accepts `target: "renderer"`.

## Viewer: Documents

The desktop viewer (`apps/viewer`) has a **Documents** tab that lists the
documents and designs the signed-in person owns or was granted, from
`GET /admin/api/documents` (see [the viewer API](viewer-api.md#get-adminapidocuments)).
Like the rest of the viewer it needs the `admin:view` scope and the `admin`
role, so the tab is for administrators; it does not show documents the person
merely could open as an administrator. It loads the newest 500 and filters them
in the app by agent, repository and title, so an older document that does not
show up is past that window (other clients can pass the API's `agent` and
`repository` parameters). Opening a row sends the browser to
`https://<your-host>/d/<id>`; the viewer only opens `https` links, so a server on
plain `http` cannot be opened from the viewer (copy the address instead). Each
row shows the document's review state as a chip.

## Limits

| Limit                        | Value                                                                                                     |
| ---------------------------- | --------------------------------------------------------------------------------------------------------- |
| Markdown per version         | 1 MiB (UTF-8 bytes)                                                                                       |
| Design per version           | 2 MiB in all (`document_too_large`)                                                                       |
| One board                    | 40 KB recommended (a warning), 512 KB hard (`board_too_large`)                                            |
| Boards per design            | 50                                                                                                        |
| `brand.md`                   | 64 KB                                                                                                     |
| MCP request body             | 1 MiB (`publish_version` sends every file: update a larger design in the editor; see [Designs](#designs)) |
| Comment or reply             | 10,000 characters                                                                                         |
| Quoted anchor text           | 10,000 characters                                                                                         |
| Guest name                   | 1-40 characters                                                                                           |
| Share link lifetime          | 1-90 days, default 14                                                                                     |
| Threads per send             | 50                                                                                                        |
| Sends per document           | 30 an hour                                                                                                |
| PNG/PDF exports per document | 30 an hour, each at most 20 MiB                                                                           |
| Guest comments and replies   | 30 an hour per guest                                                                                      |
| Guest registrations per link | 20 an hour                                                                                                |
| Document sent to an agent    | 60,000 characters (a design: the 64 KiB coding task)                                                      |
| Mentions checked per comment | 20 (members and guests)                                                                                   |
| Live-update streams          | 5 per browser session on each server replica                                                              |

## Security

Document pages are served by the control plane with a strict
Content-Security-Policy (`default-src 'none'`; scripts only from the same
origin or a per-request nonce, no framing), `Referrer-Policy: no-referrer`,
`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and
`Cache-Control: no-store`. A Markdown page allows no inline styles. A **design
page** also allows inline `<style>` (`style-src 'self' 'unsafe-inline'`) and
`data:` fonts (`font-src 'self' data:`): the editor renders each board's CSS in
`<style>` elements inside its canvas and inlines its icon font, and the canvas
inherits the page policy. Scripts still cannot run there: there is no
`unsafe-eval`, no inline script, and board HTML is sanitised before it is
stored. The editor bundle ships with Wardby and loads from the same origin, with
no CDN, and its script tags carry Subresource Integrity (sha384) hashes; the
editor's telemetry is switched off. Changing requests need a matching `Origin`
and a per-session CSRF header. Session cookies are `__Host-` prefixed, HttpOnly
and Secure on HTTPS. Share tokens are in the URL path, so keep that path out of
any proxy log you cannot protect.

**Diagram frame.** A Markdown page may frame one page of its own origin
(`frame-src 'self'`): the diagram renderer at `/web/diagram-frame`, added only
when the document holds a diagram. That page runs one script, the Mermaid
bundle, under its own policy (`default-src 'none'; script-src 'self';
style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'`): Mermaid's
layout needs inline styles, and the policy lets the frame load nothing else and
send no requests. The frame is sandboxed with `allow-scripts` only, an opaque
origin that cannot reach the page or the API. Some embedded browsers refuse
such a frame; there the page tries again with `allow-scripts allow-same-origin`,
still bound by the frame's policy. The page and the frame exchange only the
diagram source and a few hex colours (checked in the frame), Mermaid runs with
`securityLevel: "strict"`, and each drawing is sanitised with DOMPurify (no
script, event handlers or `javascript:` links; HTML labels inside
`foreignObject` are kept, sanitised). The page shows a drawing only as a
`data:` image, where nothing runs and nothing loads. The Mermaid bundle is
served with `Cross-Origin-Resource-Policy: cross-origin` so the opaque-origin
frame can load it; every other bundle stays `same-origin`.

Review notes are redacted against the linked agent's secret values before they are stored, and returned to MCP as untrusted text. Review events carry ids, states, version numbers and notes only.

**Board sanitiser.** Every board is parsed and sanitised on every write (create,
publish, editor save, restore, and a coding agent's result), so a stored board
is never trusted markup:

- Removed (and counted as a warning): `<script>`, `on*` attributes,
  `javascript:` and `vbscript:` URLs, forms and inputs, frames, `object`,
  `embed`, media elements, `<link>`, `<meta>`, `<base>`, `srcset`,
  SMIL animation, `foreignObject`, and the editor's `data-gjs-*` attributes.
  Buttons, form fields and forms get their own warning per board, with the
  board's file and how many of each (a button's text stays as plain text).
- Refused with `board_format_invalid`: any external reference, that is a
  stylesheet, image, font or `url()`/`@import` that is not a `data:` image or a
  `#fragment` (links to `https://` pages are fine), script-like CSS
  (`expression()`, `behavior`), malformed CSS, a bad manifest, and files that
  the manifest does not list.

**Frames.** Boards are shown in `srcdoc` frames, never as page markup. Overview
and the version-history view use an empty `sandbox` (no script, no same-origin,
no navigation). Play uses `sandbox="allow-top-navigation-by-user-activation"`,
which only lets a board link change the page's fragment. The downloaded
prototype file adds `allow-same-origin` (so its switcher can set the frame) but
never `allow-scripts`; the file's own policy allows only its switcher script, by
hash. There is no separate content origin for boards yet.

**Renderer isolation.** The renderer runs Chromium with Chromium's own sandbox
off, because the container runtime's default seccomp profile blocks the user
namespaces it needs. The pod is therefore the boundary: gVisor (GKE sandbox
nodes, or the EKS gVisor node group), a non-root user, a read-only root
filesystem, all capabilities dropped, no service-account token, no database or
secrets, and a NetworkPolicy that admits only the control plane and lets the
renderer reach nothing. On local Docker and kind (runc) only the container
settings apply, so do not expose a local renderer beyond localhost. PNG and PDF
exports require a signed-in member or a registered guest; the renderer is never
reachable from the browser.

## Troubleshooting

Each error code has an article under `help/errors/`: `document_not_found`,
`document_access_denied`, `document_too_large`, `document_kind_unsupported`,
`document_version_conflict`, `document_version_is_latest`, `document_summary_invalid`, `document_version_not_found`, `document_not_agent_linked`,
`document_agent_unavailable`, `document_repo_link_invalid`,
`document_send_failed`, `document_send_not_available`,
`document_too_large_for_agent`, `document_format_mismatch`,
`document_reject_not_plan_document`, `board_format_invalid`, `board_too_large`, `comment_anchor_invalid`, `comment_too_long`,
`comment_thread_closed`, `comment_thread_already_sent`,
`comment_send_rate_limited`, `comment_not_found`, `comment_edit_forbidden`,
`guest_name_invalid`, `guest_email_invalid`, `share_link_invalid`,
`share_link_not_found`, `share_expiry_invalid`, `share_permission_invalid`,
`export_format_unsupported`, `export_sign_in_required`, `export_not_found`,
`export_rate_limited`, `export_too_large`, `export_renderer_unavailable`,
`export_failed`,
`web_login_failed`, `web_login_state_invalid`, `web_login_not_configured`,
`web_csrf_failed`, `web_origin_rejected`, `web_session_required`,
`web_rate_limited` and `web_assets_missing` (the bundle was not built: run
`npm run build`). For what an error response from the page API looks like
(including the `id` of a 500 to look up in the log), see
`help/errors/web-request-errors.md`. In the MCP tools, the help articles are found with
`search_help`.
