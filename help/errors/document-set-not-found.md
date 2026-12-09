---
id: errors/document-set-not-found
title: Document set not found (document_set_not_found)
summary: The set id given to add_to_set or create_document names no set you can write.
audience: operator
tags: [error, documents, sets, add_to_set, create_document, document_set_not_found]
appliesTo: ">=0.12.0"
---

# Document set not found

`document_set_not_found` (HTTP 404). The `set` id names no set you can write: none exists, or you have write access to none of its documents (and do not own it). The answer is the same either way, so a set id says nothing about a set you cannot reach. Nothing changed.

Check the id with `list_documents`, which shows each document's set, or give a name to start or find a set of your own.

See [Document sets over MCP](../document-sets.md#naming-a-set).
