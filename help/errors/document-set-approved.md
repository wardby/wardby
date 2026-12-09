---
id: errors/document-set-approved
title: Document set approved (document_set_approved)
summary: The set is approved, so it takes no new document; joining never changes what is already approved.
audience: operator
tags: [error, documents, sets, review, add_to_set, create_document, document_set_approved]
appliesTo: ">=0.12.0"
---

# Document set approved

`document_set_approved` (HTTP 409). Every document of the set is approved, so the set is approved. A new document would quietly end that approval, so `add_to_set` and `create_document` with `set` refuse it. Nothing changed.

Start a new set for the next piece of work, or reopen one of the set's documents for review (`reopen_document`) first, which ends the set's approval, and then add the document.

See [Document sets over MCP](../document-sets.md).
