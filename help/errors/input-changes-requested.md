---
id: errors/input-changes-requested
title: Built on a document sent back for changes (input_changes_requested)
summary: An agent's run cannot write a new document from a loop's document that has a request for changes. That document goes back to its author for a new version first; only a person's Force approve overrides it. Nothing was stored.
audience: operator
tags: [error, input_changes_requested, request changes, changes requested, send back, doc_create, review router]
appliesTo: ">=0.12.0"
---

# input_changes_requested

`input_changes_requested` (HTTP 409). An agent's run tried to create a document whose text links, as one of its inputs, a loop's reviewed document (in a set a review router owns, other than the new document's own set) that has a **request for changes** on its current version. Nothing was stored.

A request for changes always sends the document back: the work does not move on from it until its author writes a new version and the reviewers decide again. This keeps the next stage from being built on something a reviewer asked to change.

What to do:

- **An agent or router:** write the new version of the document that was sent back (its own new versions are always allowed), not the next stage. Do not retry the same create.
- **A person who wants the work to go on anyway:** **Force approve** (`force_approve_document`, see [Reviewing documents](../document-review.md)) the document with a note. It is then approved, and new documents can be written from it.

A person writing a document by hand that links it is not refused, and a draft option's request for changes does not block anything outside that option.

Related: [`stage_close_refused`](stage-close-refused.md) (reason `changes_requested`: a stage close never carries such a document forward) · [Reviewing documents](../document-review.md) · [Close a stage the loop moved past](../close-stage.md)
