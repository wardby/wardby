---
id: errors/document-supports-invalid
title: That supporting link is not allowed (document_supports_invalid)
summary: A document cannot support itself, a document that already supports another, or another document while others support it.
audience: operator
tags: [error, documents, supports, document_supports_invalid, link_document, doc_create]
appliesTo: ">=0.11.0"
---

# document_supports_invalid

`document_supports_invalid` (HTTP 400). A request to link a document to the one it [supports](../supporting-documents.md) broke the one-level rule:

- the document named itself;
- the target already supports another document (link to that one instead);
- other documents already support this one, so it cannot support another.

Nothing changed. Remove the other link first (`link_document` with `supports: null`, or **Remove** on the page), or choose another document.

See [Supporting documents](../supporting-documents.md).
