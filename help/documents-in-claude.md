---
id: documents-in-claude
title: Documents in Claude - the card for get_document and list_work
summary: In a client that supports MCP Apps, get_document shows an interactive card (the page's state words, the page's buttons with icons, reviewers, body or boards, option choice, Ask Claude, Claude's light or dark) and list_work shows a work list card (tabs, board lanes, row buttons, search, issue keys). Other clients get plain results.
audience: operator
tags:
  [
    mcp,
    mcp-app,
    claude,
    get_document,
    omitContent,
    paths,
    outline,
    section,
    list_work,
    card,
    submit_for_review,
    reviewers,
    publish_version,
    dryRun,
    dryRunId,
    diff,
    documents,
    theme,
    dark mode,
    Open on web,
    Choose this option,
    force_approve_document,
    host capabilities,
    openLinks,
    missing buttons,
  ]
appliesTo: ">=0.12.0"
---

# Documents in Claude

Wardby's MCP tools `get_document` and `list_work` return an interactive card in clients that declare the MCP Apps extension (`io.modelcontextprotocol/ui`, mime type `text/html;profile=mcp-app`). A client without it gets the same text and structured results as before; nothing needs turning on or off. The card is the view `ui://wardby/document-card.html`, and the card shows only what the tools return to the signed-in person.

## The document card

`get_document` opens a card with:

- where the document is (in a set, the stage's name, such as Plan or Directions), its title, and its state in the same words as the document page: the stage's label (for example "In review · 1 of 2 approved · waiting for Dana") with its detail line when the stage has one (for example "Priya asked for changes."). The state's code is not shown; the model gets it in the text result;
- the buttons the document page offers you that the card can carry out, with the page's labels and icons:
  - **Approve vN** and **Request changes on vN…** when you may review the current version. Approve records your verdict at once. Request changes asks Claude in the chat instead: Claude asks you what should change and records the verdict with your answer as the note, so the owner knows what to fix. After a verdict the card says what you chose, for example "You approved v3";
  - **Approve without waiting** (in a set) or **Force approve** (a document in no set) for the owner or final approver. It asks Claude in the chat, which asks for the note to keep with it and then calls `force_approve_document`;
  - **Choose this option** on an option while its stage is choosing, and on a plan or option set member you may choose. A short step names the option and the documents the choice leaves Not chosen: on an options stage every other option, and nothing is rejected; in a plan or option set with no stage, only the documents the choice rejects (as the document page picks them). Confirm with **Choose** and the option's title;
  - **Start review** for the owner of a draft, and **Edit reviewers** for the owner while it is in review. Both ask Claude in the chat: Claude lists the people you can name (the review candidates `get_document` gives the owner), lets you choose, then calls `submit_for_review`. The message names only the document id;
- each reviewer with their verdict, worded as on the document page ("Waiting", "Approved v3", "Changes requested v2 · older version"), and the final approver if there is one;
- the set bar, with each member's state words as on the document page, for switching between the members of a set;
- the body: a Markdown document rendered, or a design's boards, each in a sandboxed frame so a board's HTML cannot reach the rest of the card;
- **Ask Claude** with three fixed questions: summarise the open comment threads, what changed since the previous version, and what still needs deciding. A question names only the document id, never its title or anything a person wrote;
- **Open on web ↗**, which opens the document page, only when Wardby's page address is `https`. On a plain `http` address (a local server) the host refuses the link, so the address is shown as text to copy.

Project actions (Park, Stop, Mark project done) are not on the card: use the document page, or `update_project`.

## What the card shows depends on the client

The card waits for the Claude client to say what it allows from a card (the MCP Apps host capabilities) before it draws any button that depends on it. Then:

| What happens                                   | The card shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude runs the card's calls (the Claude chat) | Every button described here. **Approve**, **Choose this option**, a list row's button, a set member, **← Back to the list**, the list's tabs and search all act in the card.                                                                                                                                                                                                                                                                                                                                                                           |
| Claude refuses a call from the card            | From then on, **Approve**, **Choose this option**, a list row's button and a set member ask Claude in the chat instead, in fixed words naming only the document id and version, and Claude does it. The card's status line says which call was refused and the client's reason. If **Approve** or **Choose** gets no answer within 15 seconds, it may still have happened: the card says so and does not ask Claude to do it again. Check the document before trying again. The list's tabs become text, with no search box or **← Back to the list**. |
| The client doesn't let the card message Claude | No **Ask Claude** row, and no **Request changes**, **Force approve**, **Start review**, **Edit reviewers** or **Show this issue**.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| The client doesn't open links, or refuses one  | The page address as text to copy, in place of **Open on web ↗**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

If a button you expect is missing, the client you are in does not allow that action from a card: ask Claude in the chat, or use the document page.

The card follows the client's light or dark mode when the client says which (the MCP Apps host context's `theme`, including changes while it is open). A client that does not say gets the computer's setting.

To show the card without the text reaching the model, call `get_document` with `omitContent: true`. The result leaves out `documentText` (a design keeps `kind`, `files` with path and bytes, and `warnings`) and keeps everything else: the version number, links, review state, reviewers and events, and `planSet`. The card is unchanged and still shows the body or the boards. It also suits checking a document's state without reading it. For a Markdown document the result keeps `outlineText`, the headings with their line ranges (wrapped as untrusted tool output), and `section` (a heading's text) reads just that section; see [Read a document's outline or one section](document-outline.md). To read only some files of a large design, pass `paths` (up to 50, such as `["boards/home.html"]`): `documentText` holds just those files and `files` still lists all of them.

Review rules are the document page's: see [Review and approve documents](document-review.md) and [Plan documents](plan-documents.md).

## The work list card

`list_work` opens a card with the tabs **Waiting for me**, **Active** and **Done** (the `approved` tab), named as in the web app, a search box and one row per document, design or set. Rows are grouped as on the web: **Active** in the Work board's lanes (Your turn, Waiting for others, Working, Parked), and **Waiting for me** in Others wait on you and Only you. Each row has the board's main button, **Open to review** or **Choose…**, which opens that document's card, and on Waiting for me **Approve vN** where you may approve. Each document shows its state words as on the web. Rows with no change for 14 days fold under **Gone quiet**. Searching an issue key shows the matched issue with a **Show this issue** button, which asks Claude for that issue's project. The same work is described in `work-index`.

## Publishing designs from Claude

`publish_version` on a design takes every file, or `merge: true` with only the files that changed; both it and a native agent's `doc_publish_version` return `changedFiles` (`path`, `change` of `added`, `changed` or `removed`, and `bytes`). See [Design board format](design-boards-format.md#publishing-only-what-changed).

To see a change before it is published, add `dryRun: true`: nothing is published, and the result says what the publish would do (`wouldBeNumber`, `changedFiles`, `diff`, `editSummary`, `warnings`, and `reviewNote` for a document in review). `diff` is a unified diff of what would change, wrapped as untrusted tool output; check it before publishing (see [See what a publish changes](publish-diff.md)). For a design, Claude also gets a PNG preview of each added or changed board (up to 6) as images it can show you, rendered from the HTML the version would store. Each preview counts as one export against the document's hourly export limit. Without the export renderer the result says `previews unavailable: export_renderer_unavailable` and has no images, and once the limit is used up it says `previews unavailable: export_rate_limited`. To publish exactly what it checked, send `documentId`, `baseNumber` and the `dryRunId` it returned (it works once, for 30 minutes), instead of sending the change again. See [Design board format](design-boards-format.md#dry-run-check-a-publish-before-storing-it).

## Related

- [Documents and designs](documents.md)
- [Designs](designs.md)
- [Connect a client to Wardby](mcp.md)
- [Review and approve documents](document-review.md)
- [See what a publish changes](publish-diff.md)
- [Read a document's outline or one section](document-outline.md)
