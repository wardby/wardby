---
id: errors/document-in-other-set
title: Document in another set (document_in_other_set)
summary: add_to_set was refused because a document is already in another set; take it out with remove_from_set first.
audience: operator
tags: [error, documents, sets, add_to_set, remove_from_set, document_in_other_set]
appliesTo: ">=0.12.0"
---

# Document in another set

`document_in_other_set` (HTTP 409). A document is in one set at a time, and one of the documents given to `add_to_set` is in a different set. Nothing changed.

Take it out of its set with `remove_from_set` (its owner), then add it. Adding a document to the set it is already in changes nothing.

See [Document sets over MCP](../document-sets.md).
