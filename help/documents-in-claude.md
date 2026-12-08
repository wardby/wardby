---
id: documents-in-claude
title: Documents in Claude - the card for get_document and list_work
summary: In a client that supports MCP Apps, get_document shows an interactive card (body or boards, reviewers, review and submit buttons, option choice, Ask Claude) and list_work shows a work list card (tabs, search, issue keys). Other clients get plain results.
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
  ]
appliesTo: ">=0.12.0"
group: Getting started
---

# Documents in Claude

Wardby's MCP tools `get_document` and `list_work` return an interactive card in clients that declare the MCP Apps extension (`io.modelcontextprotocol/ui`, mime type `text/html;profile=mcp-app`). A client without it gets the same text and structured results as before; nothing needs turning on or off. The card is the view `ui://wardby/document-card.html`, and the card shows only what the tools return to the signed-in person.

## The document card

`get_document` opens a card with:

- the title, kind (document or design), review state and version, with approval progress such as "1 of 2 reviewers approved" (as on the document page, no progress for a draft, rejected or archived document, or one without reviewers);
- each reviewer with their verdict, worded as on the document page ("Waiting", "Approved v3", "Changes requested v2 · older version"), and the final approver if there is one;
- the body: a Markdown document rendered, or a design's boards, each in a sandboxed frame so a board's HTML cannot reach the rest of the card;
- **Approve** and **Request changes** when you may review the current version. Approve records your verdict at once. Request changes asks Claude in the chat instead: Claude asks you what should change and records the verdict with your answer as the note, so the owner knows what to fix. After a verdict the card says what you chose, for example "You approved v3";
- **Submit for review** for the owner of a draft, and **Edit reviewers** for the owner while it is in review (neither for a brief already handed to its router, nor for a draft that is part of a document in review). Both ask Claude in the chat: Claude lists the people you can name (the review candidates `get_document` gives the owner), lets you choose, then calls `submit_for_review`. The message names only the document id;
- **Choose this option…** on a plan or option set: it approves that option and rejects the others (the same as **Approve and reject N** on the document page), and the set bar switches between the members of a set;
- **Ask Claude** with three fixed questions: summarise the open comment threads, what changed since the previous version, and what still needs deciding. A question names only the document id, never its title or anything a person wrote.
- **Open to review ↗** (**Open ↗** when you are not one of its current reviewers), which opens the document page, only when Wardby's page address is `https`. On a plain `http` address (a local server) the host refuses the link, so the address is shown as text to copy.

To show the card without the text reaching the model, call `get_document` with `omitContent: true`. The result leaves out `documentText` (a design keeps `kind`, `files` with path and bytes, and `warnings`) and keeps everything else: the version number, links, review state, reviewers and events, and `planSet`. The card is unchanged and still shows the body or the boards. It also suits checking a document's state without reading it. For a Markdown document the result keeps `outlineText`, the headings with their line ranges (wrapped as untrusted tool output), and `section` (a heading's text) reads just that section; see [Read a document's outline or one section](document-outline.md). To read only some files of a large design, pass `paths` (up to 50, such as `["boards/home.html"]`): `documentText` holds just those files and `files` still lists all of them.

Review rules are the document page's: see [Review and approve documents](document-review.md) and [Plan documents](plan-documents.md).

## The work list card

`list_work` opens a card with the tabs **Waiting for me**, **Active** and **Approved**, a search box and one row per document, design or set. Selecting a document opens its card. Searching an issue key shows the matched issue with a **Show this issue** button, which asks Claude for that issue's project. The same work is described in `work-index`.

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
