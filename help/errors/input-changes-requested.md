---
id: errors/input-changes-requested
title: Built on a document sent back for changes (input_changes_requested)
summary: An agent's run cannot write a new document from a loop's document that has a request for changes. That document goes back to its author for a new version first; only a person's Force approve overrides it. Nothing was stored.
audience: operator
tags: [error, input_changes_requested, request changes, changes requested, send back, doc_create, review router]
appliesTo: ">=0.12.0"
---

# input_changes_requested

`input_changes_requested` (HTTP 409). An agent's run tried to write a document of a set whose text links, as one of its inputs, a loop's reviewed document (in a set with a review router, other than the new document's own set) that has a **request for changes** on its current version: a new document (`doc_create`, or a plan the run published), or a new version that adds that link. Nothing was stored, and no set was made for it.

A request for changes always sends the document back: the work does not move on from it until its author writes a new version and the reviewers decide again. This keeps the next stage from being built on something a reviewer asked to change.

What to do:

- **An agent or router:** write the new version of the document that was sent back (its own new versions are always allowed), not the next stage. Do not retry the same create.
- **A person who wants the work to go on anyway:** **Force approve** (`force_approve_document`, see [Reviewing documents](../document-review.md)) the document with a note. It is then approved, and new documents can be written from it.

Not refused: a run that started (or whose parent run started) before the request for changes, since that work had already moved on and its stage is held for its owner instead; a person writing a document by hand that links it; a run's document outside any set; a status page; the sent-back document's own set router writing its own summary; and a new version that keeps a link its previous version already had. A draft option's request for changes does not block anything outside that option.

Related: [`stage_close_refused`](stage-close-refused.md) (reason `changes_requested`: a stage close never carries such a document forward) · [Reviewing documents](../document-review.md) · [Close a stage the loop moved past](../close-stage.md)
