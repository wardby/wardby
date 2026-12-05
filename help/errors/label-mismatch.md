---
id: errors/label-mismatch
title: A label that does not fit the document's state (label_mismatch)
summary: set_document_label or doc_set_label named a declared label whose super state and outcome differ from the document's current ones.
audience: operator
tags: [error, labels, loop labels, label_mismatch]
appliesTo: ">=0.12.0"
---

# A label that does not fit the document's state

`label_mismatch` (HTTP 409). Each label is tied to one super state and, for Closed, one outcome, and the document's current state must match both. Read the state with `get_document`, then set a label that fits it, or change the state first. See [Loop labels](../loop-labels.md).
