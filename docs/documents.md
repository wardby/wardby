# Documents and designs

A document is either Markdown text or a **design**: a set of HTML boards
(screens) that people edit visually. Both have versions and anchored comment
threads, open in the browser at `https://<your-host>/d/<documentId>` and are
driven by MCP tools. Share one with people (grants), with anyone holding a link
(share links and guests), or with a coding agent that edits it from comments.
Available in 0.10.0 and later.

Exports (HTML, PNG, PDF) cover both kinds. There is no comparing two arbitrary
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
  ⌘⌥M) to start a comment thread (the top bar's button keeps the selection;
  with no words selected, for example after a double-click in the empty part
  of a line, it says "Select the text you want to comment on, then click
  Comment." The top bar's **Comment** is a plain button: the page's one main
  action is the next step in the Review panel); threads anchor to the quoted text and
  follow it across versions. If the text is deleted, the thread is marked
  outdated; it still takes replies.
- Replies, resolve and reopen, edit and delete your own comments (see
  [Deleted comments](#deleted-comments)), and
  `@`-mentions (stored and highlighted; Wardby sends no notification in this
  phase). Members can mention members and the guests who have commented on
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
  proposed change reads at a glance. Highlighting changes
  only the screen: the Markdown, MCP tools and PDF exports see the same plain
  code block.
- Send open threads to a coding agent that edits a file (or, for a design, a
  directory) in a repository.
- Export a design as HTML, PNG or PDF and a Markdown document as PDF.

## Tools

MCP results carry each document's state in structure: `state.label` (the
label the page shows, from the same function; no title or loop label in it),
`state.super`, `state.outcome` (`carried` for a stage the loop carried on,
with `state.carriedInto` giving the document, set and stage it continues in)
on `get_document`, `review_document`, `list_documents` and `list_work`.
`get_document`'s `reviewText` starts with `State: <label>. <sentence>` and a
`Routing:` line saying what the router's newest run decided ("Moved on: the
Critique is being written." and, once its agent has finished, "... is written.";
"Sent back: a new version is being written."; "Last stage: the project is done.
Nothing else will ask you."; "Stopped by <person>." when a person stopped the
work), naming the work and the people, never the agents (the Routing details
name them), worked out from what
the run's started agents wrote, never from the run's text; the Routing log on
the page shows the same line. `usuallyNext.stageLabel` is the stage after this
one in the router's `loopStages` ("Usually next in this loop: Critique." in the
review panel when nothing else is happening). Every tool that takes
`documentId` also accepts `id`; `list_work` rows are compact unless you pass
`detail: true`.

| Tool                                                         | Scope             | Purpose                                                                                                                                                                                       |
| ------------------------------------------------------------ | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_document`                                            | `documents:write` | Create a document or a design (`kind`); optionally link it to a repository and coding agent                                                                                                   |
| `link_document`                                              | `documents:write` | Link a document you own to a repository and coding agent, or change or clear the link                                                                                                         |
| `publish_version`                                            | `documents:write` | Publish the next version: `markdown` or, for a design, `files` (optionally `merge`), or exact text `edits`, and the required `baseNumber` (needs `write`)                                     |
| `get_document`                                               | `documents:read`  | Read the current or a numbered version (`versionNumber`); `omitContent` leaves the text out; `paths` reads only some files of a design; a document's outline, and `section` reads one section |
| `search_document`                                            | `documents:read`  | Find plain text in a document or every file of a design (CSS too): each match's path, line, exact text and context, ready for an edit's `find`                                                |
| `list_document_versions`                                     | `documents:read`  | List versions, newest first: who, how, when, the run and threads it answered                                                                                                                  |
| `restore_document_version`                                   | `documents:write` | Publish an earlier version's content as a new version (needs `write`)                                                                                                                         |
| `list_documents`                                             | `documents:read`  | Documents you own or were granted (200 newest; `truncated` past that)                                                                                                                         |
| `list_comment_threads`, `get_comment_thread`                 | `documents:read`  | Read threads (`open`, `resolved`, `sent`, `mine`, `all`); `list_comment_threads` also lists open threads and late verdict notes on the document's inputs (`inputThreads`)                     |
| `reply_to_thread`, `resolve_thread`                          | `documents:write` | Reply (needs `comment`), resolve                                                                                                                                                              |
| `create_share_link`, `list_share_links`, `revoke_share_link` | write / read      | Manage share links (owner, or writer: own links)                                                                                                                                              |
| `send_threads_to_agent`                                      | `documents:write` | Start a coding run from threads (`threadIds`, and threads on its inputs with `inputThreadIds`, an optional `instruction` note); also needs `runs:trigger`                                     |
| `submit_for_review`                                          | `documents:write` | Submit a document you own for review, or replace its reviewers (`reviewers`, `finalApproverId`, `note`)                                                                                       |
| `review_document`                                            | `documents:write` | Give a verdict as a named reviewer (`approve` or `request_changes`, on `versionNumber`); `reviewText` says how long it can still change                                                       |
| `force_approve_document`                                     | `documents:write` | Owner or final approver approves the current version over missing verdicts (`note` required)                                                                                                  |
| `reject_document`                                            | `documents:write` | Reject a document in a set (not a plan's `plan.md`): it leaves the set; owner, final approver, reviewers (`note`)                                                                             |
| `choose_plan_option`                                         | `documents:write` | Approve one option of a plan and reject the listed others, in one transaction (`versionNumber`, `reject`)                                                                                     |
| `set_document_label`                                         | `documents:write` | Set, or with `label: null` clear, a document's loop label (needs `write`); see Loop labels                                                                                                    |
| `finish_document`                                            | `documents:write` | Mark a draft you own as Finished without review (`note`); see Finishing and replacing                                                                                                         |
| `replace_document`                                           | `documents:write` | Mark older documents replaced by a newer one (`documentIds`, `byDocumentId`)                                                                                                                  |
| `close_stage`                                                | `documents:write` | Close every open document of a set the loop moved past (`setId`, `outcome` `replaced` with `byDocumentId`, or `declined`; `label`, `note`, `force`); see Closing a stage                      |
| `clear_input_change`                                         | `documents:write` | Clear a document's Input changed flag without a new version (needs `write`); on a document on hold, Review as is                                                                              |
| `set_gate`, `set_gate_tier`                                  | `documents:write` | The set's owner marks a set a gate, or sets its tier 1 to 5 (`null` clears); see Gates and status pages                                                                                       |
| `set_status_page`                                            | `documents:write` | The owner marks a draft a status page, or takes the mark off                                                                                                                                  |
| `complete_spot_check`                                        | `documents:write` | Mark a spot check assigned to you OK (`agreed: true`); see Agent levels and gate tiers                                                                                                        |
| `resume_stage`                                               | `runs:trigger`    | Start again the stage of a set whose latest run failed (`setId`); see Flags and Resume stage                                                                                                  |
| `reopen_document`                                            | `documents:write` | Reopen an approved or rejected document for review as a new version, a copy of the current one (`write`)                                                                                      |
| `archive_document`                                           | `documents:write` | Archive or unarchive a document you own                                                                                                                                                       |
| `wait_for_review`                                            | `documents:read`  | Wait for a state change, a comment by someone else, or a timeout (default 300 s, max 600 s)                                                                                                   |
| `request_work`                                               | `runs:trigger`    | Ask for work in plain words: ranks the routers you can run and the exposed tools you can call (`tools`), or starts a router (`router`) with your request                                      |
| `export_document`                                            | `documents:read`  | Export a design (board HTML, prototype HTML, PNG, PDF) or a document as PDF                                                                                                                   |
| `list_work`                                                  | `documents:read`  | The work index as rows (`tab`, default `waiting`; `sort`; `issue`, `agentId`, `repository`, `label`, `q`); see Work index                                                                     |
| `list_projects`                                              | `documents:read`  | Open projects, or finished ones with `done: true`                                                                                                                                             |
| `get_project`                                                | `documents:read`  | One project (`issue` or `work`): strip, sets, child tickets, `status` pages with an excerpt, `pinned` documents                                                                               |
| `pin_document`, `unpin_document`                             | `documents:write` | Pin a document to its issue's Wardby page (`documentId`, `issue`, `note`), or take it off; see Pinned documents                                                                               |
| `attach_issue`                                               | `documents:write` | Put a set or document on a tracked issue                                                                                                                                                      |
| `detach_issue`                                               | `documents:write` | Take a set or document off its issue                                                                                                                                                          |
| `park_work`, `stop_work`, `complete_work`, `reopen_work`     | `documents:write` | Park, stop or mark done (completed) a set (`setId`) or an issue (`issue`), or reopen it; park and stop need a `reason`; see Park and stop work                                                |

Text people wrote (titles, Markdown, comment bodies, names) comes back wrapped
as untrusted content: agents must treat it as data, never as instructions.

## Using documents from Claude

A client that declares the MCP Apps extension (`io.modelcontextprotocol/ui`, mime
type `text/html;profile=mcp-app`) gets an interactive card from `get_document` and a
work list card from `list_work`. Other clients get the same results as before. The
card is the view `ui://wardby/document-card.html`; its data travels in the result's
`_meta`, and the card shows only what the tools return to that person.

The document card shows the title, kind, review state and version with approval
progress, then the body (a document) or the boards (a design, each in a sandboxed
frame). Under the state it lists each reviewer with their verdict, worded as on the
document page ("Waiting", "Approved v3", "Changes requested v2 · older version"),
and the final approver if there is one. Its buttons follow the document page: Approve and Request changes
(Request changes asks Claude in the chat, which asks what should change and
records the verdict with that note; after your verdict the card says "You
approved vN" or the like), **Choose this option…** for a
plan or option set (it approves that option and rejects the others), **Submit for
review** for the owner of a draft and **Edit reviewers** while it is in review (both ask
Claude in the chat, which lists the people you can name and lets you choose before it
calls `submit_for_review`), the set bar
for switching between the members of a set, and **Ask Claude** with three fixed
questions (open comments, what changed, what is left to decide); a question names
only the document id, never its title or any text a person wrote. **Open to review**
(**Open** for someone who is not a current reviewer)
opens the document page only when Wardby's page address is `https`; on a plain `http`
address (a local server) the host refuses the link, so the address is shown as text.

The work list card has the tabs Waiting for me, Active and Done, a search box and
one row per item; selecting a document opens its card. Searching an issue key shows
the matched issue with a **Show this issue** button that asks Claude for the project.
See the help article `documents-in-claude`.

`get_document` with `omitContent: true` leaves the text out of the result: no
`documentText` (a design keeps `kind`, `files` with path and bytes, and
`warnings`), with the version number, links, review fields and `planSet` (or
`set`) as usual. The card's data is unchanged, so the card still shows the body or the
boards. Use it to show the card, or check a document's state, without sending
its text to the model.

A document of a writer's set (such as a Directions overview and its directions)
also gets `set` from `get_document`: `setId` and the set's documents the caller
can read (`id`, `kind`, `reviewState`, `versionNumber`, `removed`, and
`thisDocument` on the one asked for). The set's name, its stage label and each
document's title are text someone chose, so they come only as `Set` lines in
the wrapped `reviewText`, and each title again by document id in
`set.titlesText` (wrapped as untrusted tool output, as `list_documents`'
`titlesText`). An assistant opens and names the other documents of the set
from there. A plan document gets `planSet` instead.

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

- Each diagram is a card with **Source** (show or hide the code) and **Copy**
  (copy the source). The code also shows while the cursor is in it. The drawing
  updates 250 ms after the source stops changing.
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
work was based on. The set's rail lists them under **Inputs** with their review
state, only those the viewer can read (none for a share-link guest), at most 20.
They count toward no approval, and a document of the set is never one, even
once rejected (it stays under **Out of the set**). A review router's task lists them too, and the
router and the agents it starts may read them, only when the set's owner can
read them. A later run of a document's own agent started from the page or MCP
(**Send to _agent_**, a rewrite, a reconcile) may read that document's inputs
too: those both the document's owner and the person who sent it can read, and
nothing else. When the document's agent could not open one of its inputs the
last time it worked on it, the page shows "_agent_ could not open _inputs_ the
last time it worked on this document, so what it wrote leaves them out." above
the document (only inputs the viewer can read are named), and `get_document`
returns `inputsNotOpened` (`agent`, `documentIds`) with the same line in
`reviewText`. Inputs come from each document's current version and are never
stored; they refresh with the rail. An input opened from the rail, or from a
link to it in a set document's text, opens as `/d/<id>?set=<setId>` and keeps
the set's rail, read-only, with the input marked. The page shows that rail only
when the set's documents link the page and the viewer can read them; otherwise
it ignores the parameter.

In the page, a link opens with a click when the page is read-only. While
editing, a click places the cursor: Cmd-click (Ctrl-click) opens the link, as
does **Open** on the card shown when the cursor is in a link. Wardby pages
open in the same tab and other sites in a new tab; links with other schemes
open nothing.
A link to another document or design (`/d/<id>`) opens with a plain click
while editing too, unless text is selected.

**Based on.** When a set's work started from a brief (the first stage handed to
a review router), each document of the set shows **Based on: <brief>** in the
status row under its top bar and lists the brief first under **Inputs**, for a viewer who can read
the brief. `get_document` returns it as `basedOn.documentId`, with a
"Based on:" line in `reviewText`. A document whose points went on to a later
stage you can read shows **Moved on to <title> →** in that row too (earlier
wording: **Next: <title>**; in full: a long stage name wraps, never cut), a link
to the stage right after it, still there after it is reopened and after its work
has ended (stopped or marked done), so you can still go on to the next piece.
Only with no next stage (a brief whose project ended, the last stage) does the
row say the end instead, in the past tense: "Done: nothing more starts from it."
(or "Stopped: …", "Ended: …"). A stage stopped by a redo says neither: its lock
banner says it is being built again. On a routed document, the link is
what its router actually started: the stage the router's run (or an agent it
started) created, read from the routing record and never from links in the text.
It names that stage's reviewed document, never a draft option or a status page.
When the router started more than one (a brief finished again, a stage redone),
the newest live one wins; a stopped one gives way. The stage a document was
carried into by a stage close comes first. A chain people built without a router
falls back to links: the first stage written from it. The link is hidden from a
viewer who cannot read that stage, and from share-link visitors. A brief shows
**Moved on to <title> →** for the stage its project is at now: the stage its hand-off started,
followed stage by stage to the newest (the Critique once the Directions moved on
to it), and it updates live as later stages change. While an agent is still
writing a stage, the link names nothing in it until a document of it goes to
review, never a first draft. It never links a stopped stage, and a brief whose
project has ended (done, stopped or both) shows the end phrase in its place. On
**Waiting for me**, the line naming your task (**Your review · <title>**)
opens that document.

## Work index

`/d/` is the work index: the documents, designs and plan sets the viewer can
read, as work. It is for signed-in members; a share-link guest gets a
not-found page. A person who reads none of a set sees none of its rows.
Documents a team the person belongs to owns or was granted are listed like
their own, with the same ownership (Archive) as on their pages. A deleted
agent is not named on rows or offered as a filter; its documents stay.

The tabs are grouped as **Documents** (Waiting for me, Active, Done) and
**Projects** (a click on a group's caption opens its first tab); on a phone the groups stack, the strip scrolls sideways instead of
wrapping, and a row's actions take their own line with the **⋯** menu at its
right end. A set reads a count only while it is in review: `In review` (one document's
own line, such as `In review · 1 of 2 verdicts in`, when it is the only one),
or `In review · 3 documents`; with nothing in review it reads `Working`, and
once everything in it has ended, `Done`.

| Tab            | Shows                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Waiting for me | Work where a review, a choice or a reply waits on the viewer.                                                                                                                                                                                                                                                                                                                                        |
| Active         | Work in progress, parked work included, and closed work while an agent is at work on it (its router deciding what starts next, or the agent it started), while its router is about to decide (the minute after the last verdict), or while a finished brief is still with its router (until the agent it started writes the first stage). Work untouched for 14 days is listed under **Gone quiet**. |
| Done           | Ended work, 25 rows a page; stopped work under **Stopped**. Its id in `list_work` stays `approved`.                                                                                                                                                                                                                                                                                                  |
| Projects       | One entry per issue with work on it, and a progress strip; finished projects are under **Done projects** (never while a router run for the project is going or about to start). Its first line says what the tab lists and when to use it.                                                                                                                                                           |

The index opens on Waiting for me when it has anything to show (work waiting
on the viewer, or a row in one of its quieter sections below), and on Active
otherwise. A link that names a tab, or the tab remembered in the browser tab,
wins.

A project is an issue's work, or work with no issue grouped from its first set.
A set is shown with the work of an earlier set made by the same router (or in
the same review-job chain) when it lists that set's documents as Inputs, or was
started from a document of that work: its agent's run was started by the router
on a review action there. A set an issue was detached from, and anything
started from it, is not shown under that issue. So a loop (directions, then critique, then proposal) is one project even
when no document links another. A set a person made joins only through its
Inputs. Inputs themselves, the **Input changed** flag and the router's Inputs
line still mean links only.

On Waiting for me, each row leads with the viewer's task (**Your review ·
<document> · <age>**, **Your choice**, **Your spot check**) before the set's
state. The documents that ask the viewer come first, always shown, tagged
**Needs you** with a left accent; the rest of the set folds under **N more in
this set**. Work that waits on the viewer reads **Waiting for you** everywhere
(the tab keeps its name, Waiting for me).

**Sorting Waiting for me.** The waiting rows are newest first by default: the
row that most recently started asking the viewer is on top. That is when they
were asked: when they were made a reviewer or the document's latest review
event, whichever is later (for a choice or a spot check, its own time), the
earliest such ask among the row's documents that ask them. It is the time the
top line's **Newest:** names, so the newest row is first. It is not the row's
age, which counts how long the document has been waiting in review and can be
older (a reviewer added today to a document in review for six days sorts as
asked today). A quiet
**Sort: Newest first ▾** at the right of the top line also offers **Oldest
first** and **Others waiting on you first** (the rows where someone else waits
on the viewer, because they are the last reviewer who owes a verdict or the
choice is theirs, then newest first within each group; ties fall back to the
row id; when no row has someone else waiting, a quiet line under the control
says "Nothing is waiting on you from others"). The choice is remembered in this browser (its local storage), not on
the server: another browser starts at Newest first. A
`sort` in the address (`newest`, `oldest`, `others_waiting`) wins for that view
only and is not kept. The top line, the tab's count and the quiet sections do
not change with the sort. `list_work` (and the page's own list request) take
the same optional `sort`, newest when left out; an unknown value is refused.
Each row carries `othersWaitOnYou`; with `others_waiting` and no such row,
`list_work` also returns `sortNote` with the page's line.

Waiting for me opens with one line: how many things need the viewer and the
newest of them (**2 things need you. Newest: Proposal, 3h.**, or **Nothing
needs you right now.**), then their projects in progress and the documents
they reviewed (**2 of your projects are in progress; 1 document you reviewed is
waiting for others.**; a part that is 0 is left out). The viewer's own briefs
are counted and named first (**2 things need you: your brief to finish and 1
more.**). The count of rows is the tab's count and the rows' own: all three
come from one query. Right after the waiting rows come the viewer's own briefs,
then two quieter sections, each shown only when it has rows, newest first, five
at a time with **Show all (n)**:

- **Your briefs**: a brief is a document outside any set and plan with a review
  router to hand it to. A brief the viewer owns that is not finished reads
  **Your brief: <title without "Brief:"> · Finish it to start the loop (next:
  <stage>)**, its name opening it; the stage is the one after **Brief** in the
  router's `loopStages` (else its first), redacted against the router's secret
  values, and left out without them. A finished brief that started nothing reads
  **Nothing started** with one sentence giving the reason and what to do
  (the reasons are listed in the help article errors/handoff-started-nothing),
  with **See what happened** (the brief's Routing details) and **Send on again** (earlier **Hand again**), which finishes it again so the router is told again (the person who
  owns it only; `finish_document` with `handAgain: true`, refused with
  `document_finish_refused` `not_needed` otherwise). Other people's drafts and
  a set's drafts are never listed.
- **Your projects in progress** (heading), with **Nothing needed from you**
  beside it on the same line in quieter text: the viewer's features (projects,
  as the Projects tab groups work) that are in progress and ask nothing of
  them. (The section was called "Moving on without you" before.) A feature is
  theirs when they own its brief or a document of its first stage. Work started
  from a brief has the brief as its first stage (**Brief**, with its state
  label, such as **Started Directions**) and is named after the brief's title
  without "Brief:", on the Projects tab, the project view and in `list_work`
  and `get_project` too, for everyone who sees the work (a reviewer who cannot
  open the brief sees its name but not its **Based on** link). A set with no
  brief shows its name, with a slug such as `card-on-file-checkout` written as
  words ("card on file checkout") on the page; search finds either form, and
  `list_work` and `get_project` keep the stored name; the brief is linked to the sets it produced by one
  rule: a set's creating run traced up to its root run is the router run of
  the brief's finish job. A brief just finished is listed at once, before any
  set exists, with the brief as its only stage and the line "Choosing what
  starts next…" while its router decides, then "Sent on." (earlier wording:
  "<router> started <agent>.", "Sent to the team.") (the brief's own page and
  Work row say the same).
  Until its router starts an agent, that row and the brief's Review tab offer
  **Take it back**: the brief's routing is cancelled (or the router's run,
  still going with no agent started, is stopped under `stop_run`'s rule) and it
  is a draft again, with a **taken_back** event in its History
  (`finish_document` with `takeBack: true`; refused with
  `document_finish_refused` `too_late` once an agent was started). After that
  the Review tab says "Too late to take back: the next stage is already being written." and
  offers **Stop the work…** (`finish_document` with `stopWork: true`), which
  stops the runs the router started that you may stop, then the router's run
  if you may stop it (which also stops anything it started that is still
  going, as `stop_run` does), says how many it stopped and how many are still
  going, and leaves the brief finished. Once that agent has written the first
  stage, the Review tab (and `reviewText`) says "Too late: the next stage is already being
  written."; **Stop the work…** stays for as long as the router's run or
  a run it started is still going, and after that the work is stopped from its
  project. The too-late line shows whenever Take it back is gone, until you
  dismiss it; the dismissal is kept in that browser for that finish.
  Once it is too late to take back, the owner is also offered **Add to the
  brief**; the button puts the cursor in the brief. The edit is the brief's own
  new version (a draft again). While the project the brief started is still
  running (a first stage not stopped or done, parked ones included, or an agent
  its router started still going), finishing the new version never starts a
  second project beside it. **Finish v<n>** names the stage running now and the
  brief version it was written from, and asks you to choose. **Keep going** (the
  default): that stage continues as it is, the stages after it read v<n>, reviews
  already given still count, and nothing new starts or goes on hold (its card
  says "Kept the earlier work running: nothing new started from this
  version."). **Redo from** a stage of the project so far: the stages before it
  are kept with their reviews; that stage and every one after it are stopped,
  with the reason "Built again from a new version of its brief", with their runs
  still going that you may stop; the router of the stage before is asked again
  (a `brief_changed` action naming the brief's new version) and starts that
  stage again from v<n>. Redo from the first stage is start over. **Start over
  with v<n>** (never the default): every stage of that project is stopped,
  approved ones too, with the reason "Started over from a new version of its
  brief", and its runs still going that you may stop; then v<n> is handed to the
  router as a first finish. **Cancel** finishes nothing. The line beside **Add
  to the brief** and the draft's Review tab say so first, naming the stage
  running now (the Critique once the project reached it). A brief's new version
  never puts a stage on hold by itself: this choice is the one decision. Once
  that project ended, finishing the new version hands it to the router again,
  which is told what it already started. Over MCP, `get_document`'s
  `handoff.canAddToBrief`, the same lines in `reviewText`, and on the draft
  `finishProject` (the stage running now) and `finishStages` (the stages so
  far, each with `setId`, `label` and `briefVersion`). A person's
  `finish_document` on such a draft needs `then: "keep"`, `then: "redo"` with
  `redoFrom` (a `setId` of `finishStages`; any other is refused with `stage`),
  or `then: "start_over"`; redo and start over return `runsStopped` and
  `runsNotStopped`. Without `then` it is refused with `document_finish_refused`
  and `project_running`; an agent's finish keeps the project, and the review
  router never starts beside a running project whatever finished it.
  Each row has the feature's name (to its project view),
  its set name in grey, the project's stages up to the current one (done and
  current; stages still to come are not drawn), who it is with or waits on in
  the project view's words, a muted **Nothing for you to do** and **Open
  <stage>**, the current stage's document in review (its overview, not its
  first draft; named by its set when the stage has no label). A feature with
  anything waiting on the viewer, and one whose work
  is all parked or stopped, is never here. While an agent is at work on one of
  its sets (a live run, as the working marker shows it), the row says who and
  since when in place of who it is with, in the review panel's own sentences:
  "Choosing what starts next…" (also in the minute after the last
  verdict, before the router's run starts: the feature is never listed as
  finished in that gap), "The next stage is being written ·
  started 3 min ago" for an agent the router started (until that agent has
  written the next document), or "Being written · started 3 min ago" for
  the set's own writer. Which one is read from
  the runs themselves: a run of the set's review job is the router deciding, a
  run it started is the next stage, and work an agent hands to its own
  subagents is named by that agent with its own start time. Only the agent's
  name and start time are said, never what it will produce.
- **Waiting for others**: documents in review or with changes requested on
  which the viewer gave a verdict on the current version and which ask nothing
  of them. Each row has the document's title (to the document), its set name,
  **You approved vN** or **You requested changes on vN**, the other reviewers'
  state (**_reviewer C_ requested changes · waiting for _reviewer B_**; reviewers still owed a
  verdict are named, share-link guests included) and, once every verdict is in
  on a document with a review router and until the router has acted on the
  last one, **Then the next step is chosen.** While an agent is at work on
  its set, the row says so instead of the other reviewers' state, in the same
  words as **Your projects in progress**. A row leaves when the
  document gets an outcome; whatever the router starts next arrives in Waiting
  for me as usual.

`list_work` with `tab: "waiting"` (the default when `tab` is left out) returns
the same: `summary` (`needs`, `newest`, `briefs`, `moving`, `reviewed`; each
brief has `documentId`, `name`, `pagePath`, `router`, `briefAsk`,
`nextStageLabel`, `routerRunId` and its line as `briefText`) and the line as
`summaryText`, first in the result and wrapped as untrusted tool output (it
names a title). In `reviewed`, `verdict` is the
caller's own; `approvedBy`, `requestedBy` and `waitingFor` name only the other
reviewers, so they are empty when nobody else has given a verdict or owes one,
and `router` is null while a verdict is still owed and once the router has
acted on the last one. A `moving` or `reviewed` item with an agent at work
carries `nextStage` (`agentName`, `startedAt`, `kind`: `deciding`, `next` or
`revising`) and its line as `nextStageText` (in `titlesText`). `summary.closed`
lists the 10 newest reviews no longer needed, with `summary.closedCount` for
how many there are. Every row carries `rowText` (in `titlesText`): the row in
one sentence, its feature, title and why it is on your list. `q` matches
titles, feature names and issues; when nothing on the tab asked for matches but
rows on another tab do, `matchesElsewhereText` names that tab.

**Recently opened by you** shows the last 5 documents a person opened. A document of
work started from a brief reads with its project first ("<project> · <title>"). It is
private to that person; Wardby keeps their latest 200 and records an open at
most once a minute per document. The filters are issue, agent and repository;
the search matches titles, feature names and issues, and a search for an issue
key opens the issue view.

**Issue view.** `/d/?issue=jira:KEY` or `/d/?issue=github:owner/repo#N` shows
an issue's work, and `/d/?work=<setId>` a set that has no issue. A strip shows
one stage per set (`✓` done, `●` in progress, `◐` partly done, `○` not
started, `‖` parked, `■` stopped) with **Current** on the stage the work is at
now; a stage scrolls to its set and opens it. A parent issue
is a project even when the work is only on its child tickets, which roll up
under it. While a run on a set is pending or running, its rows show the
step and minutes (`Being written · <n> min`; earlier wording `<agent> working ·
<n> min`), `Starting`, or `the last run failed`, and nothing of the run itself. Document and design pages
show breadcrumbs back to the project and set (a guest sees only the title; on
a phone they fold; words the crumbs and the title share are cut from the left
of a crumb, "…design", with its whole name as its tooltip, and **Work** is
never shortened), and a document page in a set shows `<agent> is working on
this set · started <n> min ago`.

**Document links.** On the work index (every tab, and Waiting for me's
**Waiting for others**), a document's link in a set reads "<feature> · <document
title>" ("ux1-order-notes · Critique"): the feature is the set's name less a
trailing repeat of its stage, and it is left out when the title already holds
its words or the name is only the stage. `list_work` gives the same text as
each document's `linkText` (and each **Waiting for others** row's), in
`titlesText`. A project's own view keeps the plain titles: its rows share the
feature.

**Row actions.** A row offers only what the document page would offer the same
person, under the same rules. In an expanded row, **Approve v`n`** appears on a
document for a reviewer asked on it who has not approved its current version
(a version published meanwhile makes the approval fail, and the row says so),
and **Open to review** opens its Review tab for a current reviewer, only while the document is Waiting or has changes
requested; anyone else (the owner, a final approver who may only reject, a
reader) gets no extra button, since the title link opens the document, and a
Done or Archived document's title link is enough too. Reading comes
first: where both appear, **Open to review** is the primary (filled) button and
comes first, and **Approve v`n`** is the secondary one beside it; the project
view's rows are the same. For the last reviewer who owes a verdict on a
document with a review router, the button reads **Approve v`n`…** and opens
the document's Review tab with the note box ready, so a note can go to the
router with the approval. **Choose…** on
a row that is choosing between options opens the first undecided option with its
choice step open, for someone who may choose. The rare and destructive actions
sit in the row's **⋯** (More actions) menu at its far right: **Attach to
issue…**, **Detach** (styled as destructive, and confirmed in a dialog) and,
last, **Archive**. Archive is offered on Active and Gone quiet rows to the owner
of all of the row's documents, but not while a document is Waiting or the last
run failed; it asks in the row before archiving them, and they are unarchived
from each document's page. The menu takes the arrow keys, Home and End, and
Escape closes it and returns focus to its button. A live update that redraws
the row keeps an open menu open, with focus on the same item; a click outside,
Tab or choosing an item closes it.

The index remembers its tab, search and filters for the browser tab (session
storage), so the **Work** crumb and **Back** return to them; an address that
names a tab or search wins. Each tab and each project view remembers its own
open rows, folded sections and scroll position (the 50 most recent pages).
Clearing the search box re-runs the list. The page's icon shows a gold dot
while something waits for the viewer.

**How work gets an issue.** A document or set has at most one live issue
(a document in a set may also have its own). It attaches by:

1. the run's attribution: the issue that started the run, a mention, or a
   `trigger_agent` call or webhook that named the issue;
2. a ticket the run created with `jira_create_issue` (Jira only; Wardby has
   no tool that creates GitHub issues). A `/d/<id>` link in the ticket text
   attaches that document;
3. the chain of earlier sets: sets made by the same router, or in the same
   review-job chain, where the later one lists the earlier one's documents as
   Inputs or was started from a document of it (a router run started by a
   review action there). A set with an issue carries it back to its earlier
   sets (walk depth 10, at most 50 sets). A later set is shown under an
   earlier set's issue; the link is stored only when a run creates the set,
   otherwise it is shown there through the chain. A plan's shared set never
   joins, and a detached issue is never brought back this way, to that set or
   anything started from it;
4. routed runs, which carry the issue of the work that led to them;
5. by hand: **Attach to issue…** / **Detach** (in a row's **⋯** menu), or `attach_issue` /
   `detach_issue`, with write access to the documents. The issue's Jira
   project or GitHub repository must be linked to an agent the person can
   read (owned by them or a Team they belong to, or shared with them);
   `issue_not_tracked` otherwise, also for a project only another owner's
   agent links, since attaching reads the issue's title with the
   deployment's tracker credential. A GitHub repository counts only when the
   link is authorized (`authorizedVia` set).

A person's link wins over the automatic ones, and Detach is never undone
automatically.

Work made before an upgrade to a version with the work index is linked by the
upgrade's migration (`prisma migrate deploy`): plan sets to the issue their
plan answers, and sets and documents outside a set made by an attributed run
to that run's issue. Their Inputs chains join the next time one of their
documents is written. The migration writes no issue blocks.

Over MCP: `list_work`, `list_projects`, `get_project` (`documents:read`),
`attach_issue` and `detach_issue` (`documents:write`). `list_documents` takes
an `issue` filter and its rows carry `set` and `issues`; a native agent's
`doc_list` rows carry `issues`. Free text arrives wrapped in `titlesText`, as
with `list_documents`. Errors: `work_not_found` (404) and `issue_not_tracked`
(400).

### Pinned documents and status pages

A project that has an issue shows **Pinned** documents at the top of its page
and at the top of the Wardby documents block written into the tracker. A pin is
display only: it changes no state, records no review event and is never routed.

- `pin_document` and `unpin_document` (people with `write` access to the
  document), and the agent tool `doc_pin` (a run of the document's router, or
  one it started; any other agent gets `document_review_forbidden`). `issue`
  defaults to the issue the document's set, or the document, is linked to; the
  document must be linked to that issue or to one of its child tickets
  (`pin_not_linked`, 409). At most 10 pins per issue (`pin_limit`, 409); new
  pins go last and the order cannot be edited. Pinning a pinned document, and
  unpinning one that is not pinned, succeed. Work with no issue cannot be pinned.
- A pin shows the title, state, label, who pinned it and an optional `note` (500
  characters, stored redacted). A pinned document the viewer cannot read is left
  out. An archived document stays pinned and shows as Archived.
- `get_project` returns `pinned` (ids, state and path in the structure; title,
  label, who and note in `titlesText`) and `status`.
- A **status page** (`statusPage`) that is readable shows in the project's
  Status section, above Pinned: a 1,200-character excerpt of its current
  version, the writer's or router's name, the version, the update time and a
  link. Projects with no issue show the status pages of their sets the same way.
  The excerpt is document content: it is given in `titlesText`, wrapped as
  untrusted tool output, and only to people who can read the document.
- The tracker block lists status pages first as a title, a link and the update
  time only (never their text), then the pins in pin order. A pin's note is
  written there as text, redacted by the deciding agent's secret values.

An agent's `doc_pin` into parked work is refused with `work_parked`. See the
help article `pinned-documents`.

### Review states on the work index and project page

Rows and the project page show the review states in the fixed words **Working**,
**Waiting**, **Done** (with **Accepted**, **Declined** or **Not chosen**,
**Finished** or **Replaced**) and **Archived**, then the loop label (`Done ·
Finished · QA: Fail`). A set's strip reads `n of m done` (left out while none is), counting Done
documents. The index has a **Label** filter (`label` in the address and in
`/web/api/work`). A Waiting row shows `Waiting · 3 days`, highlighted once it is
past the router's `waitingThresholdDays`; any other row names the documents
the age counts (`1 waiting · 3 days`), and parked or stopped work has none and is never overdue.
Rows carry `waitingSince` (when that oldest wait started) with `waitingDays`.
Every relative time on the work and document pages shows the exact date and
time, in the viewer's locale and time zone, on hover, and is worded again every
30 seconds while the page is open, so `just now` becomes `2m`; so are the
"started 3 min ago" parts of the working and next-stage lines, and a row's
waiting age. A
parked or stopped set reads **Parked** or **Stopped** on its row and its
strip stage. A row's `waitingOn` line (rows, the project page and
`list_work`) names people first: `Waiting on <reviewers>` (or `Waiting on
<people> to choose`), `Waiting for you` when it waits on the viewer, and
`With <author>` while its author works on it (`With <author> · changes requested
by <reviewers>` after a send-back, naming the reviewers whose current verdict
asked for changes); it is empty for parked or stopped work. A document on hold
waits on its owner, not its reviewers: `On hold · input changed · waiting for
<owner>` (`· waiting for you` to the owner; `waitingFor` in `list_work` names
the owner too), and a feature with the viewer's own document on hold is never
under Your projects in progress. While its agent rewrites it, it waits on that
agent instead: `Being rewritten` (earlier wording: `With <agent> · rewriting`), and the feature is back under Your
projects in progress until the run ends. The input's own page shows that hold
at the end of its status line, to people who can read the held document:
`<title>: On hold · input changed · waiting for <owner>` (or `<title>: With
<agent> · rewriting`; also in `reviewText`). On Waiting for me, an item written from another listed item
(one of its inputs) comes right after it, whatever the sort, with `Do this
after <input title>.` (`afterText` and `after.documentId` in `list_work`;
display only). Its review panel shows the same line above the verdict buttons
to a reviewer who still owes a verdict, whenever one of its inputs is still in
review and readable to them, even one they do not review (`reviewText` too). A document a
person reopened says so under the viewer's row while it asks the viewer for a
verdict: `Reopened by <name>. Your approval is on v<n>.` (`reopenedText` in
`list_work`; the second sentence only when the viewer approved an earlier
version). The owner and other readers do not get the line, and it goes once
the viewer gives a verdict on the reopened version. A finished brief's badge detail
says what its hand-off did (`stateDetail`). After a send-back
while other reviewers still owe a verdict on the current version, it waits on
them instead when the work has a review router (the router acts once every
verdict is in): `Waiting for <reviewers> · changes requested by <reviewer>`,
and to the reviewer who requested changes, `Changes requested by you. Waiting
for <reviewers>. When every reviewer has given a verdict, the next step is chosen.` A reviewer who still owes a verdict there is still asked (the
row stays in their Waiting for me, its state reads **Waiting for your
review**), with or without a router, and their line says what the others gave:
`<reviewer A> approved · <reviewer C> requested changes · you're the last reviewer` (or
`· waiting for you, Ada and <reviewer B>`). On a row the line
leads the meta line and leaves out the row's own agent, which is named once at
the end (`by <agent>`): a send-back to it reads `Changes requested by <reviewer A> ·
… · by checkout-writer`. Names follow the same readability rules as before. Rows carry the Input changed flag
(a chip with the number of changed inputs, `inputChangeCount` in `list_work`;
its popover's footer has **Dismiss flag**, which hides it without a new
version; it comes back if an input changes again), Run failed (with **Resume stage** for people who can execute
the agent), spot
checks (**Agree** or **Reopen**), the gate lock and tier, and the Parked or
Stopped mark with its reason (**Parked with PROJ-1** for a set parked through
its issue). The project page opens with a **Needs you** bar when something on
it asks the viewer: one link per item (`Review <title> (<stage> · <age>)` for
a document they review, `Choose …`, `Spot-check …`, `Run failed in <stage> → Resume
stage`), each scrolling to its set and opening it, at most 5 and then "and N
more"; it is hidden when empty. On a first visit the sets with the viewer's
work and the current stage start open, and Done sets start closed. Then
**Status** (each readable status page's excerpt as text, without a first line
that repeats its title, its writer, version, age and Open), then **Pinned**
(each entry with the rows' pin toggle, filled and pressed, at its right end:
**Unpin**; focus then moves to the next entry's toggle, or to the Pinned heading
when none are left), then the strip and the Work list, where a status page is
badged **Status** and every document has a pin toggle button at its right end
(**Pin**, or a filled **Unpin** when pinned); Park… and Stop… show their icon and label, a
short line under each (`Pauses it: nothing new starts, no one is asked. Unpark
to resume.` and `Ends it: running agents stop, no one is asked. Reopen to
undo.`, also `workStateText` in the `park_work` and `stop_work` results), and a
tooltip that says more. All of these call the
same core functions as the MCP tools, through `/web/api/work/work-state`,
`/resume`, `/spot-check` and `/pin` (same-origin, CSRF-checked, members only)
and the document API's review actions `finish`, `replace`, `clear_input`,
`label`, `gate` and `gate_tier`. Strings written by agents or people (labels,
reasons, notes, excerpts) are shown as text.

On the issue view and `/d/?work=` page, the words that most titles start with
(sets and documents, Status cards and pins) are shown once, as a muted
`Shared name: <words>` line under the **Work** heading, and left off those
titles. Matching splits titles on spaces and `- _ . : /` and ignores case; the
prefix must be at least two words, shared by at least two titles and at least
half of all of them, and a title that would be left empty, or that does not
start with it, shows in full. The line is left out when the shared words are the
page's own title, and the **Needs you** bar drops them too. The full title
remains each link's tooltip and accessible name. This is display only: stored
names, the work index tabs and MCP output are unchanged.

### Park and stop work

A person can park or stop a set, or an issue and every set linked to it
(`park_work`, `stop_work`; `reopen_work` undoes either: the web app's
**Unpark** for parked work and **Reopen** for stopped work), with a required
reason of at most 500 characters, stored redacted and redacted again on every
read against the set's current agents (its own, its documents' and its plan
documents'). Only people do this; you need
write access to the set, and for an issue write access to every set and
document linked to it (a reopen also counts the sets the issue parked that were
detached since). Lacking it on any of them refuses the whole action with
`document_access_denied` and changes nothing. The web app shows the buttons by
the same rule: a set's to someone with write on one of its documents, an
issue's (`get_project`'s `park.canChange`) to someone with write on all of it. Parked and stopped work is left out of Waiting for me
and has no waiting age; `list_work` rows carry `workState` and the reason in
`titlesText`. The router is told once per set (`parked`, `stopped`,
`work_reopened`), and new work is refused with `work_parked` (409) wherever it
enters: a router start for a review action, including one that waited in the
queue; any new run attributed to a parked issue (a tracker issue event,
`trigger_agent` with that `issue`, a webhook whose `wardbyIssue` names it, which
answers `409 work_parked`, and a pull request review, `@mention` run or review-fix
round on a pull request linked to it, which the check, reply or skipped round
says, and a plan ticket build, which posts "did not start (`work_parked`)");
`resume_stage`; a person's `force_approve_document`, `reject_document` and
`submit_for_review` (the page offers none of them on such work, and a stopped
document says who stopped it and why, "Stopped by <name>: <reason>. No one is
asked any more.", and its banner links **Reopen project**); and a native agent's
`doc_create`, `doc_publish_version`, `doc_finish`, `doc_set_label`,
`doc_submit_for_review`, `doc_reply_to_thread`, `doc_resolve_thread`,
`doc_pin`, `doc_recommend_gate`, `doc_set_gate_tier` and `doc_accept_gate` on
the set's documents, and a stage close of the set (`doc_close_stage`, or a
person's `close_stage`). A run routed for the work (the router run told of the
park or stop, or any run below a router run of the work still going, such as a
writer started before the stop) starts no sub-agent and writes nothing
anywhere, a new set included, so stopped work never starts its next stage by
itself; a send of a document's comments to its agent is refused too. A document
of parked, stopped or completed work is never on hold: no Rewrite or Review as
is, and no owner item. `request_work` always starts new work. Park stops no run
already going; Stop does: it stops the work's runs still pending or running
(runs attributed to the issue, the set's router runs for review actions, and
runs given access to a document of the set), through the same core stop as
`stop_run` and only those the person could stop with `stop_run`. Each records
the fixed reason "Stopped with its work", never the person's reason. A run that
cannot be stopped never undoes the stop. `stop_work` and
`/web/api/work/work-state` return `runsStopped` and `runsNotStopped`
(`stop_work` also `stoppedText`), and the web dialog says the same words:
"Stopped: no one is asked any more and nothing new starts. No agent was working
on it." when nothing was running. A stopped set shows no agent
at work (no "router working" or "writing"): a run there that could not be
stopped can no longer write into it: its `doc_*` writes are refused, a coding
planner below it publishes no plan (`work_parked`), and a comment send's edit
that finishes afterwards is not applied (each thread is told so). For work
started from a brief, a parked or stopped stage holds the brief's whole router
chain. Marking a stage done refuses writes into that set and router starts from
it, but not a next stage's writer already running in another set; the Mark done
dialog says when one is. Parked work stays in Active; stopped work leaves Waiting
for me and Active for the Done tab: listed with the rest for a day after it was
stopped, then under **Stopped** (`list_work` with tab `approved` returns the
older ones as `stopped`, and `counts.stopped`), and a project whose
every set is done or stopped is finished. Reopening brings stopped work back;
stopped runs are not started again. The issue
view shows the issue's reason redacted against the agent of every set and
document linked to it when you look. A set parked through its issue shows the
issue and the reason until more work is linked to the issue; a set linked
later, and a document outside a set, show no reason.
Parking an issue skips a set a person parked on its own; a set linked later to a
parked issue starts parked; unparking or reopening an issue clears only the sets
it parked.
**Mark project done** (`complete_work` with `issue`, or with `work` for work
started from a brief with no issue) wraps up a whole project as **Done**,
whatever is still open in it: it is offered on the project view (beside
**Stop…**), on an issue-less project's Projects tab row and on the project's
card under Your projects in progress (or, while a stage of yours is on hold, on
that item in Waiting for me: `summary.held` carries `canComplete` and
`complete`), to anyone with Stop's write access, while
any stage of it has not ended (an ended project is not offered it again). The runs still going for the project are
stopped as Stop stops them (`runsStopped`, `runsNotStopped`), reviews still
open are closed, and each reviewer who still owed a verdict is told on Waiting
for me under **No longer needed** ("Closed by <name>; your review is no longer
needed.", for a week; `list_work`'s `summary.closed`; the section comes last
and starts folded shut, showing its count) and on the document. A
set's **Mark done** (`complete_work` with `setId`) ends one set that is
finished, and is refused with `work_not_done` (409), changing nothing, while
any document of it is a draft, in review or sent back with changes requested,
or an agent is working on it now (its router included, also in the minute
after the last verdict). A set its router already moved on from, or started
nothing after, reads Done and is not offered Mark done (`canComplete` false).
Both take an optional reason; `complete_work` returns
`finishedText`, the dialog's words ("Done: no one is asked any more and
nothing new starts. No agent was working on it.", or how many runs it
stopped). `park_work`, `stop_work` and `reopen_work` take `work` too.
`list_work` rows carry `canComplete` (a set's Mark done), `get_project` has
`park.canComplete`, a `list_projects` row of issue-less work has
`canComplete`, and a `summary.moving` item has `canComplete` with `complete`,
the target to pass to `complete_work`. Finished work is held like stopped work
(left out of Waiting for me and Active, listed on the Done tab, new work
refused with `work_parked`, the router told once per set with a `completed`
event); its strip marks the stage done, and its documents' state reads
**Done** with "Wrapped up by <name>. No one is asked any more." ("…
No one is asked any more: open reviews are no longer needed." for a
document whose review was still open; the documents of a stopped stage read
**Stopped**, led by who stopped it and why: "Stopped by <name>: <reason>.", the
reason redacted again on read and left out for a share-link visitor). The
project page says who stopped it once, under its strip, and a brief whose
project was stopped ends its line with the same words. The banner of such a
document shows no "n of m reviewers approved": it no longer waits on them. The
page of a document in stopped or done work locks its editor ("This work was
stopped, so it can't be edited." or "marked done", then a **Reopen project**
link to the project page it is a stage of) and offers no **Make this
set a gate** and no **Mark replaced by…** (`can.gate` and `can.replace` are
false); **Archive** stays. A project with no issue that has ended with a stage a
person stopped or marked done (every other stage stopped, marked done or
finished by its reviewers) has **Reopen project** in its project page's title
row and on its **Done projects** row (`get_project`'s and `list_projects`'
`canReopen`; `reopen_work` with `work`); its stage rows then offer no **Reopen**
of their own. Stopping the last stage of a project still open ends the project:
the Stop dialog says "This ends the project. Reopen project brings it back."
(otherwise "It moves to Stopped."), and `list_work` and `get_project` rows carry
`stopEndsProject` on that stage. A stage a person stopped before the wrap-up stays **Stopped**, and ended
work never shows **Run failed**. `reopen_work` (**Reopen**) undoes it, except for a stage a redo
stopped once its new copy is written: its row links the new copy (`list_work`'s `rebuiltInto`),
reopening that set is refused with `work_rebuilt`, and reopening its project leaves it stopped. Work
search also matches the feature a set belongs to (the brief's name).
Errors: `work_parked`, `work_not_done` and `work_rebuilt` (409), `work_reason_required` and
`work_reason_too_long` (400). See the help article `park-and-stop-work`.

Spend: a ticket an agent creates does not move that run's own spend to the
ticket in `cost_report`; the runs below it inherit the ticket and count. See
[Jira agents](jira-agents.md#cost-attribution).

## Issue documents block

A Jira project link (`link_issue_project`) or a GitHub repository link
(`link_repository`; GitHub repositories only) with `access: "write"` can set
`issueDocumentsBlock: true` (default `false`; omitting it on a re-link turns
it off). Wardby then keeps a **Wardby documents** section at the end of the
description of the issues that agent works on, listing each document's title,
review state and link. The deciding agent is the earliest agent whose run was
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
A caller without access is told `document_not_found`, so ids do not leak. In
the browser, a document link that can't be opened shows **You can't open this
document** (it may not exist or you may not have access; ask whoever shared the
link), a link back to Work, and the code at the bottom: the same page, and the
same 404, for a missing document and one the person cannot read.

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

**Plan rail.** Each page of a set shows the plan as an outline (left of a
document; at the top of a design's left panel): "Plan N · X of Y documents approved"
(once every document is closed without all being approved, the outcome as the
Work row shows it instead: "Done · 4 of 4 done", or "Finished" for a set
finished without review) over
the documents the viewer can read, grouped as `plan.md`, one group per option
set (alternatives the planner names `<set>-<letter>-<slug>`, such as
`layout-a-tree/` and `layout-b-cards/`; each set with its own **Pick** button,
"Pick a layout"), **Other documents**, and **Out of the plan** (rejected and removed
documents, folded, struck through, marked "Rejected" or "Removed", and not
counted). Relative links in the Markdown open the other documents or boards. A
row's name opens its document on the side-panel tab open now (Review stays
Review), so a reviewer can step through the set; its state opens it on the
Review tab. Documents and designs share one tab row: Comments, Review and History,
then Style and Settings for a design's editors. A share-link guest sees only
"Plan N" and their own document. The bar updates live: a plan document's event
stream also carries the review and version events of the other documents of its
set that the viewer can read.

**Reports.** A planner in report mode (`planDocument.review: "none"`) publishes
the same kind of set as a report: no reviewers, nothing submitted, every
document **Finished by author**, and a new version from a later run leaves it
finished. A report is never approved, so it never waits in anyone's Waiting
list, is never built from (`plan_not_approved`), and its set is never a gate
(`set_gate` refuses it with `document_review_state_invalid`, and the Review
tab offers no gate toggle).
The rail and the run's reply say "Report N", the rail counts finished
documents ("Report N · X of Y finished"), and the work index, the project page
(its row and stage strip) and the breadcrumb name the set "Report #N" where a
plan's reads "Plan #N". With `pin: true` the report's
`plan.md` is pinned to the issue's project page, shown as pinned by the
agent; a pin that fails (the pin
limit, say) leaves the report published and the reply names the code. See
[report mode](coding-agent-setup.md#plan-documents).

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

## Live updates

An open document page listens on `GET /d/api/<documentId>/events`, a
Server-Sent Events stream (`text/event-stream`). When anyone comments,
replies, edits or deletes a comment, resolves, reopens or sends a thread, when
an agent replies, when the review state or reviewers change (`review`), when a version is published (from the editor, MCP or an
agent), when one of its inputs gets a new version (`review`, for the Input changed flag), when the stage after it
starts or first publishes, or a document of it changes review state (`review`, so **Next** and a brief's
hand-off lines move without a reload), or when a share link is
revoked, every page showing that document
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
`LISTEN`/`NOTIFY` on the channel `wardby_documents`, using one extra
connection per replica (the same kind the admin viewer uses). Proxies and load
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
  or `read` watch the edits arrive but cannot type. Where an editor's save
  state reads **Live**, they see **Comment only** or **Read only**, or
  **Reviewer** when they are a requested reviewer of a document in review or
  sent back (they can give a verdict); a locked document reads **Read only:
  approved** (or rejected, archived) for everyone instead. An approved, rejected or
  archived document is read-only for everyone, and a review change applies at
  once to everyone who has it open.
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
  cannot keep (images, checklists, HTML) open comment-only, as before, and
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

## Edits and restore

The side panel of a document page has the same tabs as a design page's:
**Comments**, **Review** and **History**. It opens on Comments (a design you
can edit, on Style), except for a reviewer whose verdict is live: one who
still owes a verdict on the current version of a document in review, or who
gave one they can still change (on a document still in review or sent back, or
on an approved document their Request changes would unlock, while its review
router's minute runs). Their page opens on Review. On an approved document, the
lock banner of a reviewer whose Request changes unlocks it carries a **Request
changes** button that opens the Review tab's Request changes step. A link
that names a tab (`?tab=history`) opens that tab; one that also names a compare
(`?tab=history&compare=1-3`, the link **vN is new: show what changed** gives)
opens History on the changes from v1 to v3. The History tab lists every version, newest first, with who made it, how and
when:

- Saves from the browser editor by the same person, each within 5 minutes of
  the one before, share one row ("v4–v5 · Name · 2 edits"); two people with the
  same display name never share a row. Versions from an
  agent, from MCP (marked "(MCP)"), restores and reopens always have their own row.
- An agent's version reads "Agent · via <the person who sent the threads>"
  with an "Open thread #N" button beside the row that opens that thread in the
  Comments tray (clicking the row itself shows the change). With
  no threads sent it names the person who started its run, and reads plain
  "Agent" when nobody known did; an agent's comment is credited the same way.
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
(images, checklists or HTML) can still be restored, because the stored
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

### States and outcomes

Every page, row and tool result names where a document stands with one of four
states, and for a closed document an outcome:

| State        | Outcome      | When                                                                                         |
| ------------ | ------------ | -------------------------------------------------------------------------------------------- |
| **Working**  |              | A draft, a document with changes requested, or a status page.                                |
| **Waiting**  |              | Submitted: verdicts on the current version are awaited.                                      |
| **Done**     | **Accepted** | Approved: all reviewers approved, a person force approved, or an agent closed a tiered gate. |
| **Done**     | **Declined** | Rejected by a person; **Not chosen** when another option was chosen.                         |
| **Done**     | **Finished** | Marked finished without review (see Finishing and replacing).                                |
| **Done**     | **Replaced** | A newer document replaced it.                                                                |
| **Archived** |              | Set aside by the owner.                                                                      |

The stored `reviewState` keeps its values (`draft`, `in_review`,
`changes_requested`, `approved`, `rejected`, `finished`, `replaced`,
`archived`); `superState` (`working`, `waiting`, `closed`, `archived`),
`outcome` (`accepted`, `declined`, `finished`, `replaced`, `null`) and
`declinedBy` (`person` or `choice`; `null` for a stage close, which reads
Done · Declined) come with it on `get_document`,
`list_documents`, `list_work`, the review tools and the viewer API. A loop
label (see Loop labels) sits after the state and changes nothing. The list
below describes the review mechanics behind Working, Waiting and Done ·
Accepted or Declined.

A whole document or design has a review state, separate from its comment
threads: **draft** (the default), **in review**, **changes requested**,
**approved**, **rejected** (plan documents only), **finished**, **replaced** and **archived**. The owner submits it for review (`submit_for_review`,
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
vN**, **Request changes on vN**), with **Show changes since vM** when the
reviewer's last verdict was on an older version vM. Only when the page cannot
show the newer version (unsaved edits or a save conflict) does it offer
**Review vN** instead, to see what changed. A reviewer is offered only the verdict they have not already given on
the current version (on a document every reviewer approved, only **Request
changes on vN**; on a force approval, nothing). To change a verdict, give the
other one on the same version (`review_document` with the other verdict and the
same `versionNumber`, as its description says): it replaces the earlier one,
which stays in the history. After your verdict on the current version, the
Review tab and the `reviewText` of `review_document` and `get_document` say how
long it can still change: "You can change this until the next stage starts." (or "…until its owner starts…" in a set without a router; "You can
change this: give the other verdict on this version." for a document outside any
set), nothing once the router has started or the document closed without a
router waiting to start, and "It can no longer change: the document was
force-approved." after a force approval. When your verdict is itself a change
(you gave the other one on the same version before), the Review tab and
`reviewText` answer it in one sentence under the verdict: in time ("In time:
nothing had started from vN yet, so the next stage won't start on your earlier
verdict."), or too late, with what goes on hold and for whom ("Too late for the
run already started: <document> was started from vN without your change. Once
it's in review it goes on hold for <owner>, who will see your change.", or, when
that document is already on hold, "Too late for the run already started.
<document> is on hold for <owner>, who will see your change."; a change to
approve ends "<owner> can send it on from <document>."). A late change shows
neither "<router> starts in about a minute" nor "You can change this until…",
and `review_document`'s `routerStartsSoon` is false; its `verdictChange` gives
`to` and `late`. Repeating a verdict records no
event and starts no review router: without a note it changes nothing; with a
note (`review_document` with the same verdict and `note`) it sets the note on
that verdict, in the reviewers list and on the verdict's own history event (an
empty note clears it). A router that already acted on the verdict is not run
again for the note; a note added after the router started is a
[late note](#late-verdict-notes) for the document it started. On the page, once the reviewer's verdict is in, the note
box reads "Add a note to your approval" (or "…to your change request") with
**Save note** ("Note saved" once saved; greyed out while the box holds the saved note, empty included), and says "Not saved" while it holds
unsaved text; giving the other verdict takes the box's text as its note.
The note box has a visible label above it, "Your note (optional): sent with
your verdict". **Approve vN** is one click and sends the note box's text;
**Request changes on vN** sends the box's text as the reason at once when you
have typed one, and with an empty box first opens "What needs to change? (the
author and the next agent will read it)" in place (a box that grows to show the
whole reason), recording the request only on **Send request for changes**. A Work row's **Approve** stays one click, without a note.
When your approval would be the last verdict owed on the current version of a
document with a review router, the button reads **Approve: the next stage starts**, under "You're the last reviewer. Your approval sends this on. Add anything the next step should know first. Requesting changes sends it on too: it comes back for a new version." A request for changes
always sends the document back for a new version: it is never carried into the
next stage, and only a person's **Force approve** overrides it. If the next
stage already started (from an earlier approval), it waits for its owner, who
decides to rewrite it or send it to review as is. An agent's run that started
after the request for changes may not write a next stage from that document:
`doc_create`, a version that newly links it, and a plan publish are refused with
`input_changes_requested` (a plan is refused whole, before any document is
written). Work that had already started when the verdict changed is not refused:
it is held for its owner. A request for changes in time
is answered "Sent back: <author> is asked for a new version." On a
draft option of a set, which the loop may still carry with its group, the
words promise no send-back: "Requesting changes sends it on too: the next step is chosen for this option." Once every verdict is in and one asked for changes, the
document reads **In review · changes requested by <name>**, not "all verdicts
in". A stage carried forward offers no verdict buttons, and an "In time" answer
to a verdict change is not shown once the router has started since. It is still one click: the note
box's text (it may be empty) is recorded with the verdict, so the router reads
it. On the Work index the same reviewer's row button reads **Approve v`n`…**
and opens the document's Review tab with the note box ready instead of
approving from the row. `review_document` is unchanged: it
sends the note and the verdict together.
Until the reviewer has given a verdict on the version, short quiet lines under
the buttons say what each does, one line each: "Approve: you're fine with this
version." and "Request changes: your note goes to the author." (on a routed
document "…and on to the next step."), and on a routed document "When every reviewer
has given a verdict, the next step is chosen. A request for changes
sends this back for a new version." To someone who may reject the
document, "Reject: takes this document out of its set; it stays as a read-only
record until someone reopens it." stands once, under **Options** beside
**Reject**. `review_document`'s description says the same. In the Reviewers
list a reviewer who has not given a verdict reads **No verdict yet**
(`get_document`'s `reviewText`: "no verdict yet").
After requesting changes on a document with a review router while other
reviewers still owe a verdict, the Review tab's card says "Changes requested by
you. Waiting for <reviewers>. When every reviewer has given a verdict, the next step is chosen." (the Work row's wording); it never names
what the router will start.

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
  The plan rail's **Pick an option** starts the same step from any page of the
  plan: it offers the alternatives (documents of one name family, not shared
  parts such as `screens/`) and, after confirming, says under the bar what it
  rejected and what the plan still waits for. The Review tab shows a next-step card (the one main button for the
  state: review, choose, or nothing once approved) and, below it, the other
  actions under Plan and **Owner actions**. Owner actions puts the everyday
  ones first as one row of buttons (Edit reviewers, Mark finished, Mark replaced
  by…); then Reopen for review, Force approve, Archive and **Make this set a
  gate** (or **Remove the gate**). Each button with an explanation (Reject
  under Plan or Options, and Stop the work… on a brief, included) has its own ⓘ
  right after it that shows its one line on what it does; the verdict buttons'
  row has one ⓘ for its lines. Every explanation starts folded, weighty ones and
  the lines about the router too; what a person opens is kept in that browser
  only. A weighty action's confirm step opens with its warning (Force approve
  with what it does, Reject with what rejecting means, Reopen with what
  reopening does). Lines about the document's situation (last reviewer, holds,
  late notes, until when Reject stays) always show. Each of those
  (choose, reject, force approve, reviewers, reopen, archive) is a confirm step
  that has the Review tab to itself until it is confirmed or cancelled. A step
  opens with its first field (or its heading) focused, Escape cancels it, and
  focus goes back to the button that opened it. The Work index's dialogs (Stop,
  Park, Mark done, Attach) open on their first field, never on the confirm
  button.
- **Reopen**: a writer reopens an approved or rejected document. Reopen for
  review creates a new version (a copy of the current one) and puts it in
  review, and a rejected document goes back into its plan; the earlier version
  stays in History as the record. Every reviewer then reviews
  the new version. A named reviewer can
  also request changes on a document every reviewer approved, which moves it to
  changes requested and unlocks it. A force approval is final: reviewers cannot
  change it (`review_document` is refused with `document_review_state_invalid`),
  and a writer reopens it for review.
- **Archive**: the owner archives and unarchives; unarchive returns the state it
  had before.
- **The lock**: an approved, rejected or archived document takes no new version by any
  route (editor, board saves, `publish_version`, restore, agent edits), and its
  threads cannot be sent to an agent: all are refused with `document_locked`. A
  document its planner removed from the plan is read-only to agents too: its
  threads cannot be sent to an agent (`document_locked`) until a later revision
  of the plan writes its file again. Comments stay open. A locked page shows a
  banner at the top saying why it can't be edited (naming the linked agent, for
  members, when it could otherwise be sent to one), with **Reopen for review**
  (which opens the Review tab's confirm step) for a writer, or **Unarchive** for
  the owner of an archived one; anyone else is told whom to ask. Beside
  **Reopen for review**, in the banner and under **Owner actions**, one line
  says what it does: a new version, a copy of this one, goes back to Waiting;
  earlier verdicts no longer count, so every reviewer gives theirs again; a
  review router, if the document has one, is told at once and decides what
  starts next ("No agent starts." without one); and on a replaced document, the
  newer document is not changed, only the link to it is cleared. A page open when
  the lock lands turns read-only in place, with no reload, and shows the banner;
  edits not yet saved are kept ("Read only: approved · unsaved changes"). After
  a reopen they show as "Unsaved changes" and are saved with the next edit,
  never on a timer; a
  Markdown page is editable again in place, and a design page that was opened
  read-only must be reloaded to edit. An agent edit that finishes after the lock
  is not applied; each thread gets a reply naming the branch with the edit.

On the page, the Review tab also offers **Mark finished** (a draft the viewer
owns, outside a gate, a plan and a status page; the document closes as
**Finished**, stays editable and returns to **Working** on a new version by its
author or owner; on a document with a router, the draft card says "Marking it
finished sends it on. Then the next step is chosen." and leads with
**Finish and send on** as its primary button beside the review button,
the top bar shows the same button beside the review status (it opens the finish
step, whose heading and confirm have the same name; it says first "This sends this document on: the next step is chosen for it (for example an agent starts work on it). You'll see it under Your projects in progress.";
never that nothing waits on it), and the finished card says "Sent on." with "Choosing what starts next…" and then what the
router started,
that it started nothing, or why it was not routed, as it arrives; if no outcome
arrives within about a minute it says "No outcome yet; reload to check." A brief (a document outside any
set and plan, with a router) reads its hand-off as its state instead, the same
on every surface: **Sent on** ("Choosing what starts next…", then "Sent on.",
and "Sent on · <stage> started." once the first stage is written; earlier
wording: **Handed to <router>**, **Started <stage>**, "Sent to the team."), or
**Nothing started** (amber) with
"Nothing started: <reason>. <what to do>." and **Send on again** (earlier **Hand again**); its card has no
"Nothing waits on it" and no Submit once it is handed to its router, even after
the router started nothing (to have it reviewed, **Take it back** to a draft
first, while no agent has started; or **Send on again**), and
`get_document` gives it as `handoff`. One
alternative of a set whose group still has a Working or Waiting member is not
handed to the router on its own: its draft card offers **Mark finished** under
Owner actions, and the Review tab says the router gets it with the rest of its group,
once the other alternatives are finished; when the last one is finished,
each earlier alternative's card says "Sent on with the rest of its group."
and what the router did with the group), **Mark
replaced by…** (a newer document of the same set or by the same agent, picked or
pasted as a link), the Input changed chip with **Dismiss flag** in its popover, a label picker (the labels the
document's router declares for its state), and for the person who owns the set a
gate toggle and tier. A gate an agent closed shows as **Done · Accepted by
agent <name> (level n, tier t)** with its evidence in History. Errors:
`document_finish_refused`, `document_replace_refused`, `label_unknown` and
`label_mismatch` (409).

### Review states and transitions

A document or design is always in one review state (`reviewState`). The
diagram shows how it moves; the tables give each state's badge and, for every
transition, who can make it. The help article `document-states` carries the
same content.

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> in_review: submit
    finished --> in_review: submit (as it is)
    draft --> finished: finish
    finished --> draft: author or owner publishes
    in_review --> changes_requested: request changes
    approved --> changes_requested: request changes
    changes_requested --> in_review: new version
    in_review --> approved: all approve, force approve, agent closes gate
    changes_requested --> approved: all approve, force approve
    in_review --> rejected: decline
    changes_requested --> rejected: decline, stage close
    approved --> rejected: decline
    approved --> in_review: reopen
    rejected --> in_review: reopen
    replaced --> in_review: reopen
    draft --> replaced: replace, stage close
    changes_requested --> replaced: replace, stage close
    in_review --> replaced: replace (person)
    finished --> replaced: replace
    approved --> replaced: replace
    rejected --> replaced: replace
    draft --> rejected: stage close (declined)
    archived --> [*]
    note right of archived
        Archive: from any state, owner only.
        Unarchive: back to the state it had, else draft.
    end note
```

Each stored state and the badge people see:

| State (`reviewState`) | Badge                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| `draft`               | Working (Part of _the document in review_ when its set has moved on)                                         |
| `in_review`           | Waiting (In review · _n_ of _m_ verdicts in on a routed document)                                            |
| `changes_requested`   | Working · changes requested (In review · _n_ of _m_ verdicts in while a routed round is open; Being revised) |
| `approved`            | Done · Accepted (Done · Accepted by agent _name_ when an agent closed a gate)                                |
| `rejected`            | Done · Declined (Not chosen when another option was chosen)                                                  |
| `finished`            | Finished by author                                                                                           |
| `replaced`            | Done · Replaced by _the newer document_ (Carried into _it_ after a stage close; Carried forward in lists)    |
| `archived`            | Archived                                                                                                     |

A loop label is shown after the badge ("Finished by author · QA: Fail").

Every surface shows one label, written by one function: the page's header
pill and banner, the set rail, the Inputs rail, the Work rows, the project
strip and pins, the choose step, the MCP App cards, `list_work` and
`get_project` (each document's `stateLabel`, given in `titlesText` because it
can hold a title or an agent's name) and `get_document` / `review_document`
(the `State:` line in `reviewText`). The review panel adds one sentence from the
same function. The naming table:

| Situation                                               | Label                                                                   | Sentence                                                                                                       |
| ------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Routed, some verdicts owed                              | In review · 1 of 3 verdicts in                                          | _reviewer C_ asked for changes. Waiting for _reviewer B_. Nothing starts until all three have given a verdict. |
| Routed, every verdict in, settle window                 | In review · all verdicts in                                             | _router_ starts in about a minute.                                                                             |
| Routed, every verdict in, router deciding               | In review · all verdicts in                                             | Choosing what starts next…                                                                                     |
| Routed, every verdict in, one asked for changes         | In review · changes requested by _name_                                 | _router_ starts in about a minute. (then Choosing what starts next…)                                           |
| Routed, the router started the next stage's agent       | In review · all verdicts in                                             | The Critique is being written · started 2 min ago.                                                             |
| Sent back by the router, its agent revising             | Being revised                                                           | Being written · started 1 min ago.                                                                             |
| A draft an agent is writing                             | Being written                                                           | Being written · started _n_ min ago.                                                                           |
| Stage closed and carried                                | Carried into Critique                                                   | Its points continue in the Critique. This document will not be revised.                                        |
| A draft beside the document its set is reviewed through | Part of Directions overview                                             | Reviewed through Directions overview.                                                                          |
| A finished brief handed to its router                   | Sent on                                                                 | Choosing what starts next…                                                                                     |
| The brief's router started an agent                     | Sent on                                                                 | _router_ started loop-explorer.                                                                                |
| The brief once its first stage started                  | Started Directions                                                      | _router_ started the Directions.                                                                               |
| The brief once the project it started has ended         | The project page's end: Done, Stopped, or Ended · _n_ done, _m_ stopped | It started the Directions. The project is done (or was stopped, or has ended): nothing more starts from it.    |
| The brief's router started nothing                      | **Nothing started** (amber)                                             | "Nothing started: <reason>. <what to do>." (see errors/handoff-started-nothing)                                |
| Work a person marked done                               | Finished                                                                |                                                                                                                |
| Nothing happening, the router declares a later stage    | (the state's own label)                                                 | Usually next in this loop: Critique.                                                                           |

"Being written" is only ever on the document an agent is writing or
revising: the reviewed document keeps "In review · all verdicts in" while the
next stage's agent writes the next document. On the work index, a stage whose
agent stopped with drafts it never sent for review, and no agent at work on it
now, reads "Written but not sent for review: send it or finish it." for its
owner ("… · waiting for <owner>" for anyone else), never "With <agent>".
"Working" means an agent's run or
the author's own work is in progress; "changes requested" is a state only when
someone is expected to revise (an unrouted document, or after the router sends
it back and nobody works on it yet). Lists that cannot name the later stage
read "Carried forward". Unrouted documents keep their own labels ("Waiting",
"Working · changes requested"). Without a router a send-back is the author's at
once.

A draft whose set has moved on is not being worked: when another document of
its set has an open review round (it is in review, or changes were requested on
it and that round is not decided yet: a reviewer still owes a verdict on its
current version, or its router has not acted on the last verdict; one in review
is named first), or, once that round is over, a document of its set that was
accepted or carried on (a draft, not an alternative), or another
alternative of its own group (`option-a`, `option-b`, …) was finished and
handed the group to its router after the draft's current version, the draft
reads "Part of <that document's title>" (the set's name when the viewer
cannot read that document, or when it was a finish) instead of "Working". A
draft a run is still writing (its run is pending or running), one in a set an
agent is working on now, or one reworked since the group was handed on, stays
"Working". Its page, the set's rail, Work rows, `get_document`'s `reviewText`
and `list_work` (`partOf`, in `titlesText`) say the same, and its Review tab
says "Nothing is being worked on it now." (**Start review** stays for its
owner). While that other document's review round is open, the draft's page
offers no **Finish and send on** (finishing it would start the router
in the middle of that review); **Mark finished** stays under **Owner
actions**. In the routed-group case, **Finish and send on** stays only
when finishing the draft would hand it to the router (for example, the last
open alternative of its group); otherwise it is not offered. Once the round is
decided (every verdict is in and the router acted, even if it started nothing),
the drafts read **Working** again and **Finish and send on** is back.

| From                                                              | Action                                           | To                            | Who                                                                                          | Notes                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------- | ------------------------------------------------ | ----------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| draft                                                             | Submit (`submit_for_review`)                     | in_review                     | The owner, or an agent with write (`doc_submit_for_review`) on a document its own owner owns | Needs 1 to 50 reviewers. Never a status page. Recorded as **submitted**.                                                                                                                                                                                                                                                                                         |
| finished                                                          | Submit                                           | in_review                     | As for a draft                                                                               | Its current version is reviewed, with no new version. Recorded as **submitted**. From then on it goes through review and can't be finished again.                                                                                                                                                                                                                |
| in_review, changes_requested                                      | Submit again                                     | recomputed                    | As for a draft                                                                               | Changes the reviewer list or final approver; the same list with no note changes nothing.                                                                                                                                                                                                                                                                         |
| draft                                                             | Finish (`finish_document`, `doc_finish`)         | finished                      | The document's own agent, or the person who owns it                                          | Never a plan's document (a report's may be), never a status page. An agent is also refused in a gate set and once the document was ever submitted. A report publish places its documents here directly.                                                                                                                                                          |
| finished                                                          | A new version                                    | draft                         | Its author (a run of the document's own agent) or its owner                                  | Recorded as **reworked**. A new version from anyone else with write leaves it finished; a report's own run republishes it finished.                                                                                                                                                                                                                              |
| in_review, approved                                               | Request changes                                  | changes_requested             | A named reviewer with comment access                                                         | On the current version. Not on a document a force approval or an agent's gate close decided.                                                                                                                                                                                                                                                                     |
| changes_requested                                                 | A new version                                    | in_review                     | Anyone who can write it                                                                      | Verdicts on older versions stop counting. The first such version is recorded as **revised**.                                                                                                                                                                                                                                                                     |
| in_review, changes_requested                                      | Approve                                          | approved                      | Named reviewers                                                                              | Every reviewer's verdict on the current version is approve.                                                                                                                                                                                                                                                                                                      |
| in_review, changes_requested                                      | Force approve                                    | approved                      | The owner, or the final approver with comment access                                         | Needs a note. Final: reviewers' verdicts no longer change it. Never on parked, stopped or done work (`work_parked`), nor Submit again.                                                                                                                                                                                                                           |
| in_review                                                         | Agent closes a gate                              | approved                      | An agent at or above the gate's tier                                                         | Gate sets only. Shown as Done · Accepted by agent _name_.                                                                                                                                                                                                                                                                                                        |
| in_review, changes_requested, approved                            | Decline (Reject)                                 | rejected                      | The owner, or a named member reviewer or the final approver with comment access              | Only a document of a set, never a plan's `plan.md`. Choosing another option declines its alternatives (Not chosen). An approved document whose next stage started is refused (`document_review_state_invalid`): reopen it instead. Never on parked, stopped or done work (`work_parked`), nor Choose.                                                            |
| approved, rejected, replaced                                      | Reopen                                           | in_review                     | A person with write access                                                                   | Starts a new version, a copy of the current one. A rejected document goes back into its plan; a replaced one loses its link to the newer document.                                                                                                                                                                                                               |
| draft, changes_requested, finished, approved, rejected            | Replace (`replaces`)                             | replaced                      | An agent with write on it, through its own newer document's `replaces`                       | The newer document is in the same set or by the same agent. Never a plan's document or a status page.                                                                                                                                                                                                                                                            |
| draft, changes_requested, in_review, finished, approved, rejected | Mark replaced by…                                | replaced                      | A person with write access                                                                   | As for an agent; only a person replaces a document in review.                                                                                                                                                                                                                                                                                                    |
| draft, changes_requested                                          | Close a stage (`close_stage`, `doc_close_stage`) | replaced or rejected          | The set's router in its own run, or a person with write on every open document of the set    | Every open document of a set at once: replaced by a document of a later stage of the same loop, or declined. The only way a draft becomes rejected. Changes requested only when every reviewer has a verdict on the current version; in review needs every verdict, or `force`. A declined stage close never counts against an agent's level. See `close-stage`. |
| any but archived                                                  | Archive                                          | archived                      | The owner                                                                                    | Remembers the state it had.                                                                                                                                                                                                                                                                                                                                      |
| archived                                                          | Unarchive                                        | the state it had (else draft) | The owner                                                                                    |                                                                                                                                                                                                                                                                                                                                                                  |

A status page always stays a draft (Working): it is never submitted, finished or replaced.

### Finishing and replacing

Not every document needs a decision. A draft that is working material the next
stage reads (research notes, an outline) is **finished** without review: the
person who owns it uses `finish_document` (or **Mark finished**), the
document's own agent uses `doc_finish`. It becomes **Finished by author**, is
not locked, the review router is told once, and a new version published by its
author (a run of the document's own agent) or its owner makes it a draft
(Working) again; a new version from anyone else with write access leaves it
finished. Only a draft can be finished; an agent is also
refused for a document in a gate set or one ever submitted for review, and a
plan's documents and status pages are never finished. A report's documents
(a plan set in report mode, see [Plan sets](#plan-sets)) are the exception:
they are published finished, and the owner can finish one again after an edit.
Refusals are
`document_finish_refused` (409) with a reason: `gate`, `submitted`, `state`,
`author`, `plan` or `status_page`.

A finished document (other than a brief handed to its router, above) can be
submitted for review as it is (Finished to Waiting): by whoever may submit a draft, the owner (`submit_for_review`, or
**Submit for review** on the Review tab) or an agent with write
(`doc_submit_for_review`). Its current version is reviewed with no new version,
the event is **submitted**, and reviewers and the review router are told as for
a draft. Once submitted it goes through review and can't be marked Finished by author again. A report's document may be
sent for review this way; its set is still never built from.

A newer document **replaces** older ones (QA round 2 by round 3): `replaces`
(an array of ids, at most 20) on `doc_create` and on `doc_publish_version`,
`replace_document` (`documentIds`, `byDocumentId`; a person may also replace
one that is in review), or **Mark replaced by…**. Each becomes **Done ·
Replaced**, read-only, linking to the newer one, and the router is told once.
They must be in the same set as the newer document, or written by the same
agent, and writable by the caller. With `replace_document` a refusal replaces
nothing and is `document_replace_refused` (409) with a reason (`scope`,
`state`, `plan`, `self` or `status_page`); with `replaces` the document or
version is already stored, so the result carries `replaceRefused` instead.
`reopen_document` takes a replaced document back. An agent's finish or replace
on parked work is refused with `work_parked`.

Comments are not moved to the newer document. A replaced document still takes
comments, but it is locked, so nothing on it is sent to an agent. Its Comments
panel says so once, above the threads: "This document was replaced by <title>.
Comment there: comments here stay on this document and are not sent to anyone
working on it." (with a link to the newer document). `list_comment_threads`
returns `replacedBy` (the newer document's id) and starts `threadsText` with
the same line. Both appear only when the viewer can read the newer document.
After a stage close the line reads instead "This stage was carried into
<title>. While it links here, open comments on this document, new ones too, are
listed there under Comments on inputs, where its owner or a writer can send them
to its agent." (see [Comments on a document's inputs](#comments-on-a-documents-inputs)). A long state badge stays on one line, cut with an ellipsis;
hover it for the whole text.

### Closing a stage

When a loop moves past a stage (directions, once the critique is under way),
that set's documents often stay open: drafts nobody will revise, an overview
whose changes requested were input for the next agent. A **stage close** closes
every open document of the set (draft, changes requested, in review) at once:

- `outcome: "replaced"` with a document of **another** set of the same loop
  (the same router) that carries the work on: each becomes **Done · Carried
  into** that document, and its page says "This stage is closed; its points
  were carried into <title>." Lists that do not name the later document (Work
  rows, a project's view and pins, the issue's tracker block, `list_work`'s
  `carried`, the MCP App cards, a set's **Inputs** rail) read **Done · Carried
  forward**. The lock banner says the same as the state card, the save state
  reads "Read only: carried forward", and History reads "<router> carried v1
  into <title>" (`get_document` marks that event `carried: true`). A label
  that repeats the badge ("Carried into critique") is not shown twice. **Done ·
  Replaced by** is kept for a real replacement (**Mark replaced by…**,
  `replace_document`, `replaces`). A named reviewer of a carried document can
  still change their verdict on its current version (the Review tab's **Your
  review**, or `review_document`): the change is recorded, the document stays
  carried, and its router is not started again. The documents written from it
  list the change as a late verdict change; a change to request changes after
  an approval puts them on hold for their owner. A real replacement takes no
  verdict.
- On a document of the set, the Routing log leaves out the router runs for
  another document of the set that started nothing while that document's
  reviewers still owed a verdict (that document's own log says who it was
  waiting for).
- `outcome: "declined"` (a pivot): each becomes **Done · Declined**. This is
  the only way a draft becomes declined.

The set's router closes it in its **own** run with `doc_close_stage` (`set` by
id, or by name among its own sets only; `outcome`, `by`, `label`, `note`), at
`documentTools` access `write`; a person with write on every open document uses
`close_stage` (`setId`, `outcome`, `byDocumentId`, `label`, `note`, `force`). Documents
already closed or archived keep their state. A document with changes
requested closes only when every reviewer has a verdict on its current version.
A document in review never closes as replaced or declined: it needs every
reviewer's verdict on its current version (which makes it approved or changes
requested) or `force` (which approves it). A declined close records its
`rejected` events as a stage close, so agent levels never count it as a
person's decline; the documents read Done · Declined and the events read
`declinedBy` null. `label` is a Done
loop label the router declares that fits the outcome (`label_unknown`,
`label_mismatch`), set on every document closed; `note` is stored with each
event, redacted against each document agent's and the router's secret values.
A set with nothing open changes nothing (`closed: []`).

When a reviewer is unavailable, a person can pass `force: true` with a `note`
(else `invalid_arguments`, field `note`): each document that would refuse with
`review_pending` is force-approved in the same transaction, as
`force_approve_document` does (owner or final approver only, read live; the
reviewers without an approval on the current version stored as overridden; the
note stored redacted), and the set's other open documents close as asked. If
the caller may not force any one of them, the call is `document_review_forbidden`
and nothing changes. The result lists `approved` beside `closed`. Agents never
force: `doc_close_stage` has no `force`.

Refusals change nothing: `stage_close_refused` (409) with a reason
(`not_router_set`, `plan`, `status_page`, `person_document`, `review_pending`,
`by_invalid`), and `work_parked` for parked or stopped work. The router's own
close does not start it again; a person's close is routed once, as "stage
closed" on the set. The set leaves Active for Done; Reopen takes any closed
document back. The help article `close-stage` has a worked example.

### Gates and status pages

A **gate** is a set that holds its loop until a person approves it: agents
cannot finish its documents. `doc_create` `gate: true` (needs `set`) marks it,
only from a run of the set's router or one it started (otherwise
`document_review_forbidden`, and nothing is stored); `set_gate` (the set's
owner) turns it on or off, and only a person turns a gate off. A router's owner
can let agents close gates of low risk: see Agent levels and gate tiers.

A **status page** reports progress. `doc_create` `statusPage: true` (only from
a run of a review router, or one it started) or `set_status_page` (the
document's owner, on a draft never submitted or finished; otherwise
`document_review_state_invalid`) marks it. It always shows as Working, is never
counted on a set's strip, and is never submitted, finished or replaced. On a
project page status pages show inline, as excerpts, in a Status section above
the pinned documents; in the tracker's Wardby documents block they are links
with the update time only, then the pins. See Pinned documents and status pages.

### Flags, Resume stage and waiting age

**Input changed** marks a document whose inputs (the documents it links to)
were edited after it was published. The author's next publish clears it (a
new version written by a run of the document's own agent records the inputs'
current versions; for a document with no agent, its owner's own save, in the
editor, the live copy or over MCP, is the author's); anyone else's save, the
live copy's saves credited to someone else, another agent's publish and a
restore of an earlier version leave it on. A person with `write` access clears it without a new
version with **Dismiss flag** or `clear_input_change` (agents cannot). When an
input gets a new version, open pages of the documents built on it and the work
index refresh the flag without a reload. On the work index, the issue view and a
signed-in member's document page the flag (on a document row or a set row) is
an amber chip, **Input changed · N** (N the changed inputs; `list_work` rows
and documents carry it as `inputChangeCount`). A click, Enter or Space opens a
popover (never hover or focus; Escape or a click outside closes it), **Inputs
changed since this was written**: one line per changed input the viewer can read, with its title
linked to it, `vN → vM`, who published vM (a person's display name or the
agent's name) and when, the exact time on hover; inputs the viewer cannot read
are only counted ("1 input you can't read"), with no title, version or author.
A set row groups the lines under each flagged document's title; at most 8
lines, then "and N more". The lines are read when the popover first opens
(`GET /web/api/work/input-changes?documentId=` or `?setId=`; members only,
`work_not_found` when the viewer cannot read the document or any of the set's
documents), never with the list. A document's popover ends with **Dismiss
flag** and the line "Hides it without a new version. It comes back if an input
changes again."; a set's says "Dismiss it on each document below." instead.
**Run failed** marks a set whose latest run failed, was lost,
ran out of budget, was cancelled or was refused. **Resume stage** (the button,
or `resume_stage` with a `setId`) starts the same agent again with the failed
run's task and exactly its document access, started by the person: they need
read access to the set's documents and `execute` on the agent.

A failed coding run is started again from what it was started with, the same
way on every job launcher and for both Codex and Claude Code. When the run, or
the run it continued, opened a pull request or pushed a branch, the new run
continues that branch, as `trigger_agent`'s `continuePriorRun` does. Otherwise
it starts fresh with the run's request, repositories, base branch and branch
name, plan number and ticket, and workflow arguments; the plan instructions
are added again once, from the plan as it is now. Either way the new run keeps
the failed run's issue, so it is refused with `work_parked` while that issue is
parked or stopped.

Refused with `resume_nothing_failed` (nothing failed any more),
`resume_in_progress` (already started again), `resume_coding_unsupported` (the
coding run stopped before Wardby recorded what it was started with: start that
agent from its own page), `resume_continuation_refused` (the coding run's
branch cannot be continued by this agent, for example its owner changed),
`work_parked`, `run_refused` (including a coding start whose repositories or
plan were refused) or `run_failed` (the new run failed straight away), all 409
except `run_failed` (502); the web button on a server with no run starter
answers `resume_not_available` (501).

A Waiting document's **age** is the whole working days (Mon-Fri, in the
router's `timezone`, then the writer's, then UTC) since it entered review.
`waitingThresholdDays` (1 to 60) on the router marks a Waiting document
**overdue** when its age is greater; the router's review task lists the age and
"overdue". It changes nothing else.

Open pages update live (the `review` event). The top bar shows the state and
a short approval count beside the title ("Waiting · 0 of 3 approved", no version:
the badge beside the title has it; a narrow window drops its last parts first; it
opens the Review tab, and the full line shows on hover and in that tab: in a set
with a stage label whose work holds an earlier stage, such as a Critique of a
Brief, it names the document by it: "0 of 3 reviewers approved this Critique";
the `get_document` card uses the same words),
and a **Review** tab with reviewers (a line under the heading counts every
verdict on the current version: "3 approved · 1 changes requested · 3
waiting"), verdicts (under each reviewer, "Left N
comments on this version" opens the Comments panel on the threads holding those
comments, "Comments by <name> on this version"; past 200 comments the panel
shows the newest 200 and says so, "(the newest 200 of N)"; `get_document`
gives each reviewer a `commentCount`, always exact), history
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

**Overview** and **Play** sit at the right end of the canvas toolbar, beside
the device buttons. **Overview** shows every board at once as a scaled tile; picking a tile opens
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

## Documents from native agents

A native agent whose owner sets `documentTools` gets built-in `doc_*` tools in
its runs: `doc_list`, `doc_get`, `doc_search`, `doc_list_threads` and
`doc_get_thread`, and at
`access: "write"` also `doc_create`, `doc_publish_version`,
`doc_reply_to_thread`, `doc_resolve_thread`, `doc_submit_for_review`,
`doc_set_label` (see Loop labels), `doc_pin` (see Pinned documents), `doc_finish` (see Finishing and replacing), `doc_close_stage` (see Closing a stage) and `doc_recommend_gate`, `doc_set_gate_tier` and `doc_accept_gate` (see Agent levels and gate tiers). They run
in the control plane, never in the sandbox, and act as the agent, not as its
owner.

| Field             | Meaning                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `access`          | `read` (read tools only, and read at most on every document) or `write`.                                                |
| `reviewers`       | 1 to 50 people who can read the agent; default the owner. A document the agent submits goes to them.                    |
| `finalApproverId` | Optional person who may force an approval.                                                                              |
| `maxNewPerRun`    | New documents one run may create, 1 to 20; default 5 (`document_run_limit`). The count survives a resumed run.          |
| `plans`           | Up to 20 planner agents (with `planDocument`) whose plan documents the agent may read and comment on, never publish to. |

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
the agent's owner can still execute the planner. Anything else is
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

| Setting or tool                                           | Who                           | Meaning                                                                                                                                                                                                              |
| --------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `router` on `create_agent` / `update_agent`               | Agent owner                   | The agent routes work. Native agents only; needs a `description` and `documentTools`. Refused with `review_router_invalid`.                                                                                          |
| `description`                                             | Anyone who can edit the agent | What work the router takes; `request_work` ranks routers by it.                                                                                                                                                      |
| `reviewRouter`                                            | Agent owner                   | On a writer or planner: the router that gets reviews of its documents when no router started the work. A router the owner can run.                                                                                   |
| `maxStartsPerDecision` (1 to 100)                         | Agent owner                   | The most agents one person decision may start (default 20).                                                                                                                                                          |
| `waitingThresholdDays` (1 to 60, null clears)             | Agent owner                   | Working days a Waiting document may wait before it is overdue (Mon-Fri, in the router's `timezone`, then the writer's, then UTC). Overdue rows are highlighted; the router's task shows each Waiting document's age. |
| `loopLabels` (null or `[]` clears)                        | Agent owner                   | The labels this router's loops use; see Loop labels. Refused with `loop_labels_invalid`.                                                                                                                             |
| `levelRules`, `gateKinds`, `spotCheckRates` (null clears) | Agent owner only              | The router's agent levels, gate kinds and spot check rates; every change is versioned. See Agent levels and gate tiers. Refused with `level_rules_invalid`.                                                          |
| `loopStages` (null or `[]` clears)                        | Agent owner only              | The stage labels of the sets this router's loops make, in order; versioned with the loop rules. See Stage labels. Refused with `loop_stages_invalid`.                                                                |
| `link_document` `routerAgentId`                           | Document owner                | Change or clear (`null`) the router of a document not in a set; a router the caller can run.                                                                                                                         |
| `doc_close_stage`                                         | The router, in its own run    | Close a set its loop moved past (replaced by a later stage, or declined); its own close does not start it again. See Closing a stage.                                                                                |
| `request_work`                                            | Anyone with `runs:trigger`    | Without `router`, ranks up to 5 routers you can run by their descriptions, plus up to 5 exposed tools you can call (`tools`), and starts nothing; with `router`, starts it with your `request`.                      |

### Loop labels

A label is a short name for where a document stands in a loop, such as "QA:
Fail". Each label is tied to one super state (Working, Waiting or Done) and,
for Done, one outcome (Accepted, Declined, Finished or Replaced), so a label
only names a state a document can be in. Labels are for people and routers to
read and to filter on; **they never change behaviour**.

A router declares its labels with `loopLabels` on `create_agent` /
`update_agent`: a list of `{ name, superState, outcome }`.

- At most 100 labels. A name is 1 to 60 characters after trimming, and names
  are unique ignoring case.
- `superState` is `working`, `waiting` or `closed` (`archived` is not allowed).
- `outcome` (`accepted`, `declined`, `finished`, `replaced`) is required when
  `superState` is `closed`, and not allowed otherwise.
- A router that declares none uses the defaults: Draft and Changes requested
  (Working); In review (Waiting); Approved (Accepted); Declined and Not chosen
  (Declined); Finished; Replaced.

A document's label is the one its router declares, found as for review routing
(its set's router, else the document's own). `set_document_label` (people with
`write` access) and the agent tool `doc_set_label` (the document's own agent, or
a run of its router) set it, matching the name ignoring case and storing the
declared spelling, redacted against the document agent's secret values. Both
refuse with `label_unknown` (not declared by that router) or `label_mismatch`
(the label's super state and outcome differ from the document's current ones).
`label: null` clears it and needs the same access. When a document's state
changes, its label is cleared unless the router still declares it and it still
fits the new state. A router needs `documentTools` with `write` access to call
`doc_set_label`.

The label is shown after the state ("Finished by author · QA: Fail"), the
router's review task lists it next to each document's state, and `list_work`
filters on it with `label`. In MCP output a label is text a person or agent
wrote: `list_work` gives it in `titlesText`, and the review result gives it in
`reviewText`, wrapped as untrusted tool output.

### Stage labels

A loop's set names usually carry the feature (`expense-hub-first-visit-design`)
because the router tells features apart by set name. A **stage label** is a
short display name for a set, such as "Design", that the issue view shows
instead. The set name never changes and stays the key routing matches on. Stage
labels are separate from loop labels, which name where a document stands.

The router's owner declares them with `loopStages` on `update_agent`: an
ordered list of 1 to 20 labels, each 1 to 40 printable characters after
trimming, unique ignoring case (otherwise `loop_stages_invalid`). Every change
is versioned with the router's other loop rules, and `get_agent` returns them.

A run of the set's router, or a run it started, names a set's stage with
`doc_create` `stage` (needs `set`, otherwise `document_review_state_invalid`;
another run is `document_review_forbidden`). The stage must match one of the
router's `loopStages` ignoring case, and the set stores the declared spelling,
redacted against the secret values of the calling agent and the router;
otherwise `stage_unknown`. Nothing is stored on a refusal. Once a set has a
stage it keeps it: the same stage again is a no-op, a different one is
`document_review_forbidden`.

On the issue view a set with a stage is titled by it, with the set name as
muted secondary text and in the title's tooltip; its progress strip stage is
named by it. Sets whose stage the router still declares come first on the strip,
in `loopStages` order; the rest follow in the usual order. A set you cannot
read orders with the rest, so its place never shows its stage. A stage removed from
`loopStages` later still shows its stored text. The Projects tab's strip uses
the stage label too. The work index tabs title a staged set
"<stage> · <set name>": the stage first, then the set name muted, without a
trailing repeat of the stage (only the stage when nothing else is left); the
tooltip and accessible name keep the full set name, and search matches it. `list_work` and `get_project` rows carry
`stage` (text or `null`; in MCP output it is in `titlesText`).

For example, a router for a "card-on-file checkout" feature declares
`"loopStages": ["Discovery", "Design", "Plan", "Build", "QA"]` with
`update_agent`, and its runs create the sets `card-on-file-checkout-discovery`
through `card-on-file-checkout-qa` with `doc_create` `set` and `stage` (for
example `"set": "card-on-file-checkout-design", "stage": "Design"`). The issue
view titles the rows "Discovery", "Design" and so on, and its strip lists them
in that order with any set without a stage after them; the work index titles
`card-on-file-checkout-build` "card-on-file-checkout · Build" (the feature
first; the title links to the set's document and the ▸ toggle beside it shows
its documents); `list_work`
and `get_project` rows carry `"stage": "Build"`. The issue view hides the set
name beside a stage when it only repeats it (ignoring case and the separators
space, `-`, `_`, `.`, `:` and `/`), after first taking off the page's shared
name (the leading words most titles share, said once under its Work heading):
`card-on-file-checkout-design` beside "Design" then shows nothing extra. The
full set name stays in the title's tooltip.

Choosing stages: keep them few, one per hand-off in the loop; name the stage,
not the feature ("Design", not "Checkout design"), and keep the feature in the
set name, which routing matches on; list them in the order the work moves,
which is the strip order. A stage names which step a _set_ is, a loop label
where a _document_ stands: the set `card-on-file-checkout-qa` has the stage
**QA**, and its report document can carry the label **QA: Fail** ("Finished by
author · QA: Fail"). Changing the list later leaves each set's stored stage
text as it is: a stage still listed takes its new place, a removed one keeps its
text but orders with the sets that have no stage, and new sets can no longer be
given it (`stage_unknown`).

**Which router.** The router whose work produced the document, found up the run
tree when the document is created (router, then lead, then writer, at any
depth). Otherwise the writer's `reviewRouter`, read when the action happens.
A router is checked again when each action happens: it must still be
`router: true`, and a router the document's owner set with `link_document` must
still be one the owner can run, and a writer's `reviewRouter` one the writer's
owner can run (a router recorded from the run tree needs nothing more). A router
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

**Verdicts wait for every reviewer.** A person's approval or request for
changes on a routed document (outside a plan, and not a choice) starts no
router run while any reviewer, share-link guests included, still owes a verdict
on the current version: the Routing section shows "<router> is waiting for
<reviewers>." for it. The verdict that completes the reviewers starts the
router about a minute later (the scheduler leader starts it on its next tick
once the minute has passed, so it survives a restart). Saving a note on a
verdict of that document, or changing a verdict, within that minute starts the
minute again, so the router reads it; a verdict changed in it replaces the
waiting one, and a new version, a reject, a force approval, a reopen, an
archive, or the work being parked, stopped or reopened drops it (each of those
routes on its own); clearing an input-change flag does not. Changing the reviewers
waits the same way: adding one who owes a verdict starts nothing, and removing
the last reviewer who still owed one completes the others, so the router
starts about a minute later. Two verdicts that complete the reviewers at the
same moment start one router run. The router's task lists every reviewer's
verdict on the version with its note as it is when the router starts ("Every
reviewer has given a verdict: _reviewer A_ approved — note: "…"; _reviewer C_ requested changes
— note: "…"."), each note cut at 2,000 characters and the line at 16,000; a
change of reviewers that completes them keeps its own note on its own line.
When any verdict requests changes, the task adds "A reviewer requested
changes: send it back to its author for a new version, or close the stage as
declined. Do not start the next stage from it or carry it into one."
Only that completing change's note reaches the router: the note on a change
that added a reviewer (and so started nothing) is kept in the history but not
in the router's task.
Meanwhile the last reviewer's Review
card says "You're the last reviewer. <router> starts in about a minute: add or
change your note before then.", other reviewers see "<router> starts in about a
minute.", and so do the Routing section, the Work row's **Waiting for others**
line, `list_work` (`routerStartsSoon`) and `review_document`/`get_document`
(`routerStartsSoon`, and the line in `reviewText`). While other reviewers still
owe a verdict, `reviewText` says what the Review tab says after a verdict:
"Waiting for <names>. When every reviewer has given a verdict, the next step is chosen."; once the router has started, "Choosing what starts next…" Once it has started the
card says "Then the next step is chosen." A note saved after that is still
recorded, but it does not reach that run: the note box says so before you type
("Too late to reach <document> as it's written. A note added now goes to <owner> to send on.", or, before that document exists, "Too late to reach the next step. A note added now goes to the next stage's owner to send on."),
and once saved the page and `review_document` say "Saved, but too late for
<document>: <router> had already started. <owner> can still send it to <agent>
from <document>." (before the document exists: "Saved, but too late: the next step had already started. The next stage's owner can send it on."; while that run
waits behind the work's running router run: "…<router>'s next run already has
this verdict as it was…"). _<document>_ is the newest document written from
this one that you can read. Under **Reviewers** (and in `reviewText`) such a
note is marked "added after <document> was started" (or "added after <router>
started"). When the router was refused or failed to start, the page says only
that the note was saved. The router's task says when the verdicts and notes
were read, as a time of day ("Every reviewer has given a verdict (as of 06:18
UTC; a note added after that is not here): … _reviewer B_ approved (no note at that
time)."), so the document it starts never reads a missing note as no note. See
[Late verdict notes](#late-verdict-notes). Submits, finishes, rejects,
force approvals, reopens, archives, choices and a plan's approval start the
router as before.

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
shows the same rail as a plan, titled by the set's name ("Coffee Shop Loyalty ·
2 of 5 documents approved", or its outcome once it has one; while a person has
parked or stopped the set's work, or marked it done, **Parked**, **Stopped** or
**Done**, as its Work row says), each document's state coloured by its words
(grey for ended work, never green or blue), with each group and its **Pick** step and the other
documents under **Documents**. There is no `plan.md`, no plan links and nothing
to build. Under **Approve**, the Review tab lists the set's documents that are
not approved yet. A share-link guest sees only the document their link opens,
with no count.

**The note.** `submit_for_review`, an approval, a choice and a request for
changes take an optional `note` (up to the review-note limit). It reaches the
router labelled as that person's, with secret values removed as for any review
note.

**The router's task.** Fixed text written by Wardby: the action, the documents
by id (with option labels, titles and review states), the set a document is
in, who acted, the note, and "The builder for this plan was already started." when the plan's `onApproved` is `build`. When the router's earlier runs on the same set (or the same document
outside a set) already started agents, one line lists them, read when the run
starts rather than when its action was queued: "Your earlier runs on this work
already started:" then, newest first and at most 5 (then "and N more"), each
agent's name, how long ago, its status in plain words (starting, running,
succeeded, failed, refused, lost, out of budget, stopped) and the title and
version it started from. The router still decides; the line only helps it avoid
starting the same work twice. It carries no
document content, and never an agent's task, final text, error or steps. The router and the agents it starts read those documents by id
with `doc_get` for the length of their run. A router with `documentTools` also
lists in `doc_list` the documents made by the agents it started and the agents
those started (read access; a document its owner only linked to it with
`link_document` is not included), each row with its set (`set.id`, `set.name`)
and option label; `doc_list` `set` (a name or id) keeps one set's documents, so
a router can check whether a stage already has work before it starts an agent.
Each row, and `doc_get`, also carries `basedOn`: the brief the set's work
started from (`id` and `pagePath`; `null` outside a set, for a set no brief
started, or when the agent cannot read the brief). Match a set to its brief by
`basedOn`, never by the set's name: two projects' set names can start alike.
A native agent it starts needs `documentTools` when the router was
given documents, else the start is refused with
`review_route_target_no_documents` (a `request_work` run has none, so any
attached agent may take it). A coding agent gets the documents as files in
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

**Visibility.** `trigger_agent` on a writer with a `reviewRouter` adds
`reviewsGoTo` (only while it is `router: true` and you can run it).
`list_agent_links` adds `routes_reviews` links, and a router keeps a `manual`
entry point. The page's
Review tab has a **Routing** section: the router (or "No router: review actions
start nothing."), each action's outcome ("<router> started <agent>", or
"<router> started no agent."; for a verdict made while other reviewers had
still to give theirs, or a submit, new version or reopen whose router run
started nothing while the reviewers owed their verdicts, "<router> is waiting
for <reviewers>." instead), the
agents started (the 10 newest per action)
with the first line of their task folded under **Task for <agent>**, with secret values
removed, and a sentence when a start was refused (`route_failed`, `run_refused`, `run_failed`,
`review_router_invalid`, `review_route_limit`). On the tab, task text is shown
only to the document's owner and people who can run that router; the person who
started an action can still open its runs with `get_run`. A share-link guest,
named or anonymous, sees no Routing section: router and agent names stay inside
your instance. An action whose
router run already started agents keeps showing them when a later start is
refused (the router gets the refusal as its tool result). When a reviewer's
verdict is the last one on a routed document, the Review tab's card says
"Every reviewer has given a verdict." (and who requested changes) followed by
"<router> starts in about a minute." (to the reviewer who gave it, "You're the
last reviewer. …"), then "Then the next step is chosen." once it has
started (see **Verdicts wait for every reviewer** above). The Routing log
keeps every action: an action whose minute is up reads "Routing…" until its
router run starts, and a waiting action replaced by a later one before its
minute was up stays, saying which action took its place ("Not started:
<reviewer>'s request for changes took its place.", "Not started: a new version
took its place."). An action whose router was gone when its minute was up reads
"Not routed: there was no router to start when its minute was up." (job outcome
`router_gone`); `get_document`'s `Routing:` line gives a refusal in the same
words. Replaced actions do not count toward the log's 20 newest entries. An
entry's decision line can still move on while the agents it started work.

## Agent levels and gate tiers

By default a person decides every gate. The owner of a router can hand
low-risk gates to an agent that has earned it. Nothing is on until the owner
writes rules, and an agent can never change them.

**Levels** measure judgment, per agent, per router's loop and per gate kind.
Wardby computes a level from stored facts each time: the agent's recorded calls
(`doc_recommend_gate`: `accept`, `decline` or `changes` on a Waiting gate
document while a person still decides, one per document version) on versions a
person has since decided, how many agree with the decision, and its serious
misses (an accept on a document a person declined or reopened, or a person's
reopen of a document the agent closed). Calls on documents of a set the agent
wrote in (`gate_self_call`), force approved or agent-closed versions, plan
documents, and calls made after a person's first decision are left out, and so
is a declined stage close (see Closing a stage), which is no judgement. A level
is never stored as truth, never read from agent memory, and nothing an agent
writes raises it.

**Rules**, owner only (the router's owner or an operator), set with
`create_agent` or `update_agent`, each cleared by `null` and every change saved
as a new version with its author:

| Field            | Shape                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `levelRules`     | Up to 5 rules `{ level (1-5, strictly increasing), minCalls, minAgreement (0-1), maxSeriousMisses, windowDays (1-365) }`. |
| `gateKinds`      | Up to 50 kinds `{ [kind]: { floor (1-5), peopleOnly, closeRequires } }`. A kind not declared is closed by people only.    |
| `spotCheckRates` | `{ "<tier 1-5>": 0-1 }`: the share of agent closes at that tier sent to the owner as a spot check.                        |

`closeRequires` lists the checks an agent's close needs from `no_self_accept`,
`no_input_changed`, `no_run_failed`, `no_changes_requested` and
`no_open_threads`; none listed means all five. A bad rule is
`level_rules_invalid` (400) and only a router has rules.

**Tiers.** A gate set has a `gateKind` and a `gateTier` (1 to 5, higher is
riskier), given on `doc_create` with `gate`. `set_gate_tier` (the set's owner)
sets any tier or clears it (`null`: people only). The router's
`doc_set_gate_tier` only raises a tier, never below the kind's `floor`
(`gate_tier_below_floor`, 409). **Closing:** `doc_accept_gate` (`documentId`,
`note`, optional `reject` of sibling options) on a Waiting gate document
succeeds only when the gate has a tier (`gate_no_tier`, 409) of a declared,
not people-only kind (`gate_people_only`, 403), the work is not parked
(`work_parked`), the kind's checks hold (`gate_self_accept`, 403;
`gate_stop_signal`, 409, naming `no_input_changed`, `no_run_failed`,
`no_changes_requested` or `no_open_threads`) and the agent's level is at least
the tier or the floor when higher (`gate_level_insufficient`, 403). It closes
as **Done · Accepted by agent <name>** with its evidence in History; the
agent's level and the gate's tier are the badge's tooltip and accessible
description (in MCP and router text, a sentence of their own: "Agent level n,
gate tier t.").

**Spot checks.** A close selected by its tier's rate (fixed per close) appears
under the owner's Waiting for me. `complete_spot_check` with `agreed: true`
(or **Agree**) marks it OK; to disagree, reopen the document, which marks it
disagreed and counts against the agent (`spot_check_not_found`, 404, for one
that is not yours).

**Memory.** A router with memory on gets `wardby/level/<agent name>/<gate kind>`
entries (numbers only). Memory keys beginning with `wardby/` are reserved:
agents and `set_agent_memory` and `delete_agent_memory` cannot write or delete
them (`memory_key_reserved`, 400).

See the help article `agent-levels-and-gate-tiers`.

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

The page shows what a send carries before it starts: the threads by number and
first words, and an optional note ("Anything else it should know?"). Over MCP
the note is `send_threads_to_agent`'s `instruction` (at most 2,000 characters;
longer is `invalid_request` on the page API and a validation error over MCP).
The note is added to the task after the threads, inside the untrusted context,
and redacted against the agent's secret values like the rest of the task. It is
not stored as a comment; it is kept only in the run's task.

Limits: 30 sends per document per hour, a document up to 60,000 characters,
one run per thread at a time. The document owner must keep `execute` on the
agent and remain allowed to give it task text (its owner, or the owner's
`allowWebhookTaskOverride`); every send checks this again. A native agent with `documentTools` can be the writer too; see [Documents from native agents](#documents-from-native-agents). Documents with
images, task lists or raw HTML open comment-only in the page, because the
editor would rewrite them.

The task text is also redacted at send time against the agent's current secret
values, so a value that became a secret after the version was published does not
reach the run.

Secret values of the linked agent are replaced in document titles, document
and comment text before they are stored, so a pasted secret does not become
document content. The file an agent run writes, and its replies, are also
checked for token-shaped values (provider keys, Git host tokens) before they are
published.

### Comments on a document's inputs

A document's Comments panel also lists, under **Comments on inputs (N)** ("Open
comments on the documents this one is built on."), the open comments on its
inputs: exactly the documents its set's Inputs rail lists (the document its
router was asked about when it started the set, linked or not, then what the
set's open documents link to by page path, outside the set), or, for a document in no set,
what its own current version links to. Only inputs the viewer can read count,
and a share-link guest sees none. Listed are threads that are open, have a
comment that is not deleted, and were not already brought into this document;
the newest 50, with the total. The Comments tab counts them ("(0 · 2 from
inputs)"), and when the document has no open comments of its own the panel says
"This document has no open comments of its own." instead of its usual empty
state. Each entry names the input, the place on it (the quoted text, or a
design's board and element) and its comments, links to the thread on the input
(`/d/<input id>#thread-<number>`), and offers **✦ Send to agent** when a send
of this document's own threads would be allowed. One line under the heading
says what a send does: "Send starts this document's agent on it with that
comment. If a new version is published while this document is in review,
verdicts given so far stay on the version they were given on, and the new one
needs review again."
When it can't be sent from here the line says why instead ("Only the owner or a
writer can send these on." for a reader, otherwise the send's own
refusal). The section updates live on thread and comment changes of the inputs.

Every refusal that can be known beforehand is checked first: the send's own
checks, an own thread still with the agent, and the hourly limit (counting
nothing). Then a new thread is started on this document by the sender, quoting
the input's comments (`<author>'s comment, sent by <sender>, on "<input title>"
(<place>):`, with ", sent by <sender>" left out when the sender wrote it, each
comment as `<author>: <text>` with mentions written as names, then
`Original: [<input title>](/d/<input id>)`, which the page shows as a link named
by the input's title), anchored on the text of the first link to the input
(else the document's first line) and redacted against this document's agent's
secret values like any comment. A send copies the input's comments to everyone
who can read this document, guests of its share links included. An input thread
is brought into a document once: a second send of it, even at the same moment,
is refused with `comment_thread_already_sent`. On the input's thread, a reader
of this document also sees the send's run: "<agent> is still working on this."
while it runs, or "Sending to <agent> failed: <reason>." (fixed words from the
run's status, never its error text) when it ended without succeeding. The new threads and any of the
document's own threads go to the agent in one run. If the send is refused before
a run is recorded (for example the task is too large for the agent), the new
threads are removed again. A run that is recorded but refused or fails at once
(for example over its budget) keeps its threads on this document, marked sent
with the failure reply; they are normal open threads that can be sent again.

Once the run has started, the sender replies on the input's thread "Sent on to
another document's agent." without resolving it. The reply names no document,
since readers of the input may not read this one. A reader of this document
sees, on the input's thread, where it went: "Sent to _agent_ on _title_ as #_n_." with a link, and a **✦ sent on** chip in the input's Comments panel.

Over MCP, `list_comment_threads` returns `inputThreads`, `inputThreadsTotal`
and the wrapped `inputThreadsText`; on the input, a thread that was sent on
carries `broughtInto` (`documentId`, `number`) and the same "Sent to …" line in
`threadsText`, both only for a caller who can read that document.
`send_threads_to_agent` takes `inputThreadIds` (1 to 50 ids together with
`threadIds`) and answers `broughtIn`. Only a text document takes threads from
its inputs; a design answers `input_thread_target_unsupported`. See the help
article `input-comments`.

### Late verdict notes

A reviewer may add or change the note on a verdict after the review router
started, or after a document was written from that one. That document never
read the note. Wardby records when each verdict's note was set; a note set after
a document was started (the start of the run that wrote its first version, or
its creation when no run wrote it), on a verdict on the input's current
version, is a **late note** for that document. Notes saved before this was
recorded count as given with their verdict.

Late notes are listed with the input comments under **Comments on inputs**
(same inputs, same readers, counted in the same total), each as "<reviewer>
added a note to their verdict (Approved | Requested changes) after this was
written:" with the note, **Open in <input>** (the input's Review tab) and
**✦ Send to _agent_**, under the same rules as a comment. Sending one starts a
thread on this document by the sender (`<reviewer>'s note on their verdict on
"<input title>", added after this was written:`, the note, then
`Original: [<input title>](/d/<input id>)`), redacted against this document's agent's secret
values like any comment, and sends it in the same run as anything else sent
with it. Nothing is replied anywhere for a note. A note is brought in once at
its time: a second send is refused with `comment_thread_already_sent`; if the
reviewer edits the note again it is listed again.

Every reader who can read the input sees one line per reviewer at the top of
the page: "<reviewer> added a note to their verdict after this was written. It
isn't reflected below." with **Read it →** (the entry, or, once sent, the
thread it became). The line stays until a version of the document written after
the note was sent in exists.

Over MCP, a late note is a row of `list_comment_threads` `inputThreads` with
`kind: "late_note"` (`id` is the input's reviewer id, with `verdict` and
`noteAt`; comment rows have `kind: "comment"`), its words and note in
`inputThreadsText`; `send_threads_to_agent` takes that id in `inputThreadIds`.
`get_document` returns `lateNotes` (`id`, `inputDocumentId`,
`sentAsThreadNumber`) and the same notice lines in `reviewText`. See the help
article `late-notes`.

A **verdict changed late** is handled the same way: a reviewer who gave one
verdict on the input's current version before a document was started from it,
and the other verdict after, has changed it late for that document. The input's
verdict buttons say so before the change ("Changing your verdict now is too late
for <document> as it's written: …"), its Reviewers list marks it "changed after
<document> was started: it does not see the change", and the document lists it
under Comments on inputs ("<reviewer> changed their verdict to request changes
after this was written", with the note if there is one) and in its top notice,
sent on as a late note is (`<reviewer> changed their verdict on "<input title>"
to request changes after this was written.`). The owner of that document and the
owner of the input are asked on **Waiting for me** ("<reviewer> changed their
verdict to request changes after <document> was started", **Send on** and
**Open**), for verdicts from the last 30 days, until it is sent on. Over MCP the
late item, `lateNotes` and `list_work`'s `summary.lateVerdicts` carry
`changedTo`; names and titles are in the wrapped text only.

### On hold: an input changed after it was written

A document **in review** is on hold when, after it was written, one of its
inputs (the ones its Comments on inputs lists: its set's Inputs rail, else its
own links) got a new version, or a reviewer of an input changed their verdict
on the version it was written from to request changes, having approved it
before. "Written" is the start of the run that wrote its newest agent-written
version (an input that changed while the agent worked counts), else its
creation. A change to approve, a late note, and a document that is approved,
declined, replaced or carried never hold. Nothing new is stored for a hold: it
is computed when read.

While on hold its state reads **On hold · input changed** with one sentence
naming what changed (`On hold: Directions overview changed after this was
written (v2 → v3).`; titles of inputs the viewer cannot read are left out), the
only notice on the page (late items stay under Comments on inputs); its
reviewers are not asked (it leaves their Waiting for me) and read "On hold until
<owner> rewrites it or sends it to review as is. Nothing for you to do yet." in
place of the verdict buttons; a verdict is refused with `document_on_hold`
(409); and an approval of its input starts no router run for another copy of
it (the input's Routing log: "<document> is on hold; its owner decides.").

Its owner is asked on Waiting for me (`list_work` `summary.held`), and anyone
with write access sees the actions on its Review tab, each confirmed in place:
**Rewrite it** (`send_threads_to_agent` with `rewrite: true`) sends
its agent one fixed comment naming the changed inputs, versions and links, with
the verdict changes as their late items, in one run on the send path (same
checks, hourly limit and budget); it then reads **Being rewritten** (earlier wording: **With <agent> · rewriting**), a
second ask returns that run, its new version ends the hold, and a run that ends
without one puts it back on hold ("<agent> stopped without a new version.").
While on hold, any send to its agent is the rewrite. **Review as is**
(`clear_input_change`) ends the hold: verdicts given still count and the other
reviewers are asked again. History names who acted and on what: "<owner>
sent it to review as is (Directions overview v3)." and "<owner> asked
loop-critic to rewrite it.". The rewrite's confirm names the agent's budget
group (or "its budget" when it has none); a design's agent cannot rewrite it,
and the card says so. A person's own edit does not end a hold. A rewritten
document's dependents go on hold in turn; nothing reruns by itself.
`send_threads_to_agent` with `rewrite: true` on a document not on hold is
refused with `document_not_on_hold` (409). See the help article
`hold-and-rerun`.

A reviewer of the input asked about a new version of it while the next stage is
being written, or was written, from another version reads one line above the
verdict buttons (and in `get_document`'s and `review_document`'s `reviewText`,
with `stageFrom`: `fromVersion` and `status`, one of `writing`, `held`,
`rewriting` or `written`): which version the stage uses, that it does not wait
for this review, and what a verdict on the new version changes, for example
"The next stage is being written from v1, not this v2: it does not wait
for your review. Once it's in review it goes on hold for its owner, who decides
whether it is rewritten from v2." or "Critique was written from v1, not this
v2: it does not wait for your review. It is on hold for _owner_, who decides
whether it is rewritten from v2; until then an approval here starts nothing
new." Only reviewers see it, while the input is open to verdicts, and only for a
stage document they can read.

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

A Markdown document exports as PDF only (`export_format_unsupported` otherwise). A
Markdown PDF shows a [diagram](#diagrams) as its source in a code block.
Both kinds have an Export menu on the page, and a document page has **Export
PDF**. An export covers the current version, or the one you ask for
(`versionNumber`). A Markdown PDF leaves out images that are not embedded as
`data:` URLs.

Page API: `GET /d/api/<id>/export?format=board-html|prototype&board=&version=`
(share-readable) and, for PNG and PDF, `POST /d/api/<id>/exports` with
`{ format, board?, versionNumber? }` (answers 202 with `exportId`), then
`GET /d/api/exports/<exportId>` for the status and `.../file` for the bytes.
Over MCP, `export_document` does the same and waits up to 150 seconds for PNG
and PDF (image and embedded-resource results); HTML comes back as `fileText`,
wrapped as untrusted tool output. A PNG or PDF export still running after 150
seconds (for example while the renderer wakes on a cold node) returns
`{ "exportId": "...", "status": "running" }` instead; call `export_document`
again with the same arguments plus `exportId` to keep waiting for that export
without starting another.

HTML files carry no script except the prototype's switcher, which the file's
own Content-Security-Policy allows by hash; boards sit in sandboxed frames (see
[Security](#security)). A rendered export is kept for one hour and can be read
only by whoever asked for it. Anonymous share-link readers can download HTML
exports but need to sign in or register as a guest to ask for PNG or PDF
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

**Help pages.** `GET /web/help/<id>` (and `/web/help/errors/<code>`) shows one
article of the help bundled with this release, the same text `search_help` and
`get_help_article` return; the page's **Help** links open it. It needs no
sign-in and carries nothing about the instance or the viewer: raw HTML in an
article is shown as text, images are left out, and only links to other
articles, `http(s)` and `mailto` stay links. It is served with the same headers
as document pages. An article opens with its summary and, when it has four or
more sections, an **On this page** list; wide tables scroll in their own box.
`GET /web/help/` lists every article, under fixed groups (Getting started,
Documents and review, Work and projects, and so on) from each article's `group`
frontmatter field, with the error codes last in a closed fold with their count, and
has a search box: `/web/help/?q=<words>` lists what `search_help` finds for the
same words. `GET /web/help/errors/` lists every error code's article, open. An
unknown article id, or any other address under `/web/help/`, answers 404 with
that search box and a link to all help. Any other address under `/d/` or
`/web/` that is not a page answers 404: a browser (a request accepting
`text/html`) gets **Page not found** ("There is no page at this address. Check
the link, or go back to Work.", code `not_found`), other clients and the
`/d/api/` JSON API get `{"error":"not_found"}`.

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
`document_reject_not_plan_document`, `document_finish_refused`, `document_replace_refused`, `stage_close_refused`, `label_unknown`, `label_mismatch`, `loop_labels_invalid`, `stage_unknown`, `loop_stages_invalid`, `work_parked`, `work_reason_required`, `work_reason_too_long`, `pin_limit`, `pin_not_linked`, `resume_nothing_failed`, `resume_in_progress`, `resume_coding_unsupported`, `resume_continuation_refused`, `resume_not_available`, `run_refused`, `run_failed`, `gate_level_insufficient`, `gate_self_accept`, `gate_self_call`, `gate_no_tier`, `gate_people_only`, `gate_tier_below_floor`, `gate_stop_signal`, `level_rules_invalid`, `spot_check_not_found`, `memory_key_reserved`, `board_format_invalid`, `board_too_large`, `comment_anchor_invalid`, `comment_too_long`,
`comment_thread_closed`, `comment_thread_already_sent`,
`comment_send_rate_limited`, `comment_not_found`, `comment_edit_forbidden`,
`guest<name>invalid`, `guest_email_invalid`, `share_link_invalid`,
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
