---
id: errors/document-id-argument-invalid
title: Document id argument invalid (document_id_argument_invalid)
summary: A tool that takes documentId (or its alias id) got both with different values, neither, or a key it does not have.
audience: operator
tags: [error, mcp, documentId, id alias, document_id_argument_invalid, unknown argument]
appliesTo: ">=0.12.0"
---

# Document id argument invalid

`document_id_argument_invalid`. Every tool that takes `documentId` also accepts `id` as its alias. Give one of
them (or both with the same value). The message says which rule the call broke:

- both `documentId` and `id` were given with different values;
- the tool needs a document and neither was given;
- the call named a key the tool does not have (the message lists the keys it takes, such as
  `documentId (or id), versionNumber`).

Nothing was changed. Call again with the key the message names.

See [Using wardby from an MCP client](../mcp.md).
