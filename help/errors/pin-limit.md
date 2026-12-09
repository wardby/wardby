---
id: errors/pin-limit
title: Too many pinned documents (pin_limit)
summary: An issue already has 10 pinned documents, so pin_document or doc_pin refused another. Unpin one first.
audience: operator
tags: [error, pin_limit, pin_document, unpin_document, doc_pin, pinned]
appliesTo: ">=0.12.0"
---

# pin_limit

`pin_limit` (HTTP 409). The issue already has 10 pinned documents. Take one off with `unpin_document` (or `doc_pin` with `pinned: false`), then pin again. Pinning a document that is already pinned never counts against the limit.

See [Pinned documents](../pinned-documents.md).
