---
id: pinned-documents
title: Pinned documents and status pages (pin_document, unpin_document, doc_pin)
summary: Pin documents to an issue's Wardby page and its Wardby documents block with pin_document or doc_pin, at most 10 per issue. Readable status pages show on the project page with an excerpt. Display only; refused with pin_limit or pin_not_linked.
audience: operator
tags:
  [
    pin,
    pinned,
    pin_document,
    unpin_document,
    doc_pin,
    pin_limit,
    pin_not_linked,
    status page,
    statusPage,
    get_project,
    issue documents block,
  ]
appliesTo: ">=0.12.0"
group: Documents and review
---

# Pinned documents and status pages

A loop can pin the documents that matter most, such as its status page, the chosen proposal or the product decision. Pinned documents sit at the top of an issue's Wardby page (the project page for a root issue) and at the top of the [Wardby documents block](issue-documents-block.md) in the tracker. A pin is **display only**: it changes no state, records no review event and starts nothing.

## Pin and unpin

- People with `write` access to the document: `pin_document` and `unpin_document` (`documentId`, optional `issue` as `jira:PROJ-1`, and for a pin an optional `note`).
- On the web, a pin button sits at the right end of each document in the [issue view](work-index.md)'s expanded rows: an outline pin (**Pin**), or a filled, pressed pin (**Unpin**) for a pinned document. Each entry in **Pinned** has the same filled, pressed pin at its right end (its kind icon leads the entry); it unpins. For people with write access. After an unpin from **Pinned**, keyboard focus moves to the next entry's pin, or to the **Pinned** heading when none are left.
- Agents: `doc_pin` (`documentId`, `pinned`, optional `issue` work item id and `note`), for a run of the document's review router or one it started. Any other agent gets `document_review_forbidden`. The router needs `documentTools` with `write` access.

`issue` defaults to the issue the document's set (or the document) is linked to. The document must be linked to that issue or to one of its child tickets, otherwise [`pin_not_linked`](errors/pin-not-linked.md). Work with no issue cannot be pinned. An issue holds at most 10 pins ([`pin_limit`](errors/pin-limit.md)). New pins go last, and the order cannot be edited. Pinning a pinned document, and unpinning one that is not pinned, succeed. An agent's pin into parked work is refused with [`work_parked`](errors/work-parked.md).

## What shows

Each pin shows the title, the state, the label, who pinned it (the router's or agent's name, or a person; a report's `pin: true` pin names the reporting agent) and the note. The note is stored redacted against secret values; MCP gives it in `titlesText`, wrapped as untrusted tool output. A pinned document the viewer cannot read is left out. An archived document stays pinned and shows as Archived.

## Status pages

A readable status page appears in the project's **Status** section, above Pinned: the first 1,200 characters of its current version (a first line that repeats the title is left out, since the card's heading shows it), the writer's or router's name, the version, when it was updated and an Open link. A project with no issue shows the status pages of its sets the same way. `get_project` returns them as `status`; the excerpt is document content, so it is given in `titlesText` and only to people who can read the document.

The tracker block lists status pages first as a title, a link and the update time. Their text is never written to the tracker.

Related: [Wardby documents block](issue-documents-block.md), [Work index](work-index.md), [Loop labels](loop-labels.md), [Gates and status pages](gates-and-status-pages.md).
