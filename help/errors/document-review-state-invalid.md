---
id: errors/document-review-state-invalid
title: Review action does not fit the state (document_review_state_invalid)
summary: The review action does not fit the document's current review state or its input, such as a verdict on a draft or a submit with no reviewers.
audience: operator
tags: [error, documents, review, document_review_state_invalid]
appliesTo: ">=0.10.0"
---

# Review action does not fit the state

`document_review_state_invalid` (HTTP 409). Examples:

- a verdict on a draft or an archived document;
- submitting a document its stage does not count (it reads Content · not in review: an older draft, a note or a side document);
- submitting an option of a project's options stage (it reads Option, Chosen or Not chosen): options are compared and one is chosen, never reviewed;
- submitting with no reviewers, more than 50, an unknown person, or a guest who is not on one of this document's live comment share links;
- changing the reviewer list of an approved, rejected or archived document (reopen or unarchive it first);
- requesting changes with no note, or a note of only spaces (Request changes needs a reason; Approve's note stays optional);
- force approving a draft, an approved or an archived document, or without a note;
- a reviewer's verdict on a document the owner or final approver force approved (a force approval is final; a writer reopens it for review);
- reopening a document that is not approved or rejected;
- archiving an archived document, or unarchiving one that is not archived;
- for a document in a set, an action its stage does not offer you: a verdict while a new version is being written or after the stage was ended, force approving as anyone but the final approver, or reopening before the stage is done or as anyone but its owner (see [Documents in a set](../document-review.md#documents-in-a-set)).

Read the current state with `get_document` (or reload the page) and try the action that fits it.

See [Review and approve documents](../document-review.md).
