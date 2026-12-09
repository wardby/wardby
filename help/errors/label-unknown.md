---
id: errors/label-unknown
title: A label the router does not declare (label_unknown)
summary: set_document_label or doc_set_label named a label the document's router does not declare.
audience: operator
tags: [error, labels, loop labels, label_unknown]
appliesTo: ">=0.12.0"
---

# A label the router does not declare

`label_unknown` (HTTP 409). The label is not declared by the document's router (matched ignoring case), or, when the router declares none, is not one of the defaults: Draft, Changes requested, In review, Approved, Declined, Not chosen, Finished, Replaced.

Read the router's `loopLabels` with `get_agent`, or declare the label with `update_agent`. See [Loop labels](../loop-labels.md).
