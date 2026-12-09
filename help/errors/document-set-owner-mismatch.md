---
id: errors/document-set-owner-mismatch
title: Document set owner mismatch (document_set_owner_mismatch)
summary: add_to_set or create_document with set was refused because the documents, or the documents and the set, have different owners.
audience: operator
tags: [error, documents, sets, add_to_set, create_document, document_set_owner_mismatch]
appliesTo: ">=0.12.0"
---

# Document set owner mismatch

`document_set_owner_mismatch` (HTTP 409). A set's documents all have one owner, the set's. `add_to_set` was given documents of different owners, or a set owned by someone else than the documents' owner; `create_document` with `set` named a set that is not yours. Nothing changed.

Add each owner's documents to a set of that owner, or have the owner add them. Write access through a grant is not enough: the owners must match.

See [Document sets over MCP](../document-sets.md).
