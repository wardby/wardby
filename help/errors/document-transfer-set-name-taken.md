---
id: errors/document-transfer-set-name-taken
title: Set name already used by the new owner (document_transfer_set_name_taken)
summary: transfer_resource was refused because the document's set has a name the new owner already uses for another set; set names are unique per owner.
audience: operator
tags: [error, documents, sets, teams, transfer_resource, document_transfer_set_name_taken]
appliesTo: ">=0.12.0"
---

# Set name already used by the new owner

`document_transfer_set_name_taken` (HTTP 409). A document in a set moves with its set, and the names of sets started over MCP are unique per owner. The new owner already has a set with this set's name. Nothing changed.

Move the documents into the new owner's set instead: move each one out of its set (`remove_from_set`), move it, then add it to the other set by name or id (`add_to_set`). Or empty one of the two sets first.

See [Team-owned documents](../team-owned-documents.md) and [Document sets over MCP](../document-sets.md).
