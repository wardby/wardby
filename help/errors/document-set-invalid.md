---
id: errors/document-set-invalid
title: Document set arguments invalid (document_set_invalid)
summary: create_document got option or routerAgentId without set, or add_to_set got no documents or more than 50.
audience: operator
tags: [error, documents, sets, add_to_set, create_document, option, document_set_invalid]
appliesTo: ">=0.12.0"
---

# Document set arguments invalid

`document_set_invalid` (HTTP 400). Nothing was created or changed.

- `create_document`'s `option` and `routerAgentId` describe the document's place in a set, so they need `set`.
- `add_to_set` takes 1 to 50 documents per call.

See [Document sets over MCP](../document-sets.md).
