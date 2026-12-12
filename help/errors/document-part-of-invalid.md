---
id: errors/document-part-of-invalid
title: Option's overview refused (document_part_of_invalid)
summary: create_document or doc_create partOf must name the overview of an options stage in the same set; the document named is in another set, is itself an option, is archived, or no set was given.
audience: operator
tags: [error, documents, options stage, partOf, overview, option, document_part_of_invalid]
appliesTo: ">=0.12.0"
---

# document_part_of_invalid

`document_part_of_invalid` (HTTP 400). Returned by `create_document` and a native agent's `doc_create` when `partOf` cannot be the new document's overview. Nothing was created. The same code covers a document that does not exist or that you cannot reach, so it says nothing about other people's documents.

`partOf` must be the id of a document that:

- is in the set the new document joins (give `set` with it);
- is not itself an option (it has no `partOf` of its own);
- is not archived (unarchive it first).

If the set changed between `create_document`'s check and its join, the document is created and the result has `partOfRefused` with this code.

See [A router's stage list](../router-stage-list.md#options-stages).
