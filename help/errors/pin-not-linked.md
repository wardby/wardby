---
id: errors/pin-not-linked
title: Document not linked to the issue (pin_not_linked)
summary: A document can be pinned only on an issue it is linked to, or on the parent of a child ticket it is linked to. Attach it to the issue first.
audience: operator
tags: [error, pin_not_linked, pin_document, doc_pin, attach_issue, pinned]
appliesTo: ">=0.12.0"
---

# pin_not_linked

`pin_not_linked` (HTTP 409). The document is not linked to that issue (through its set or itself), nor to one of its child tickets, or no `issue` was given and the document has none. Work with no issue cannot be pinned. Attach the set or document with `attach_issue`, then pin it.

See [Pinned documents](../pinned-documents.md).
