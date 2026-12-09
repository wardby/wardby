---
id: errors/document-not-in-set
title: Document not in a set (document_not_in_set)
summary: remove_from_set was called for a document that is in no set.
audience: operator
tags: [error, documents, sets, remove_from_set, document_not_in_set]
appliesTo: ">=0.12.0"
---

# Document not in a set

`document_not_in_set` (HTTP 409). `remove_from_set` takes a document out of its set, and this document is in none. Nothing changed. `list_documents` shows each document's set.

See [Document sets over MCP](../document-sets.md).
