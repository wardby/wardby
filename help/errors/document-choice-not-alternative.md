---
id: errors/document-choice-not-alternative
title: A choice is only between alternatives of one group (document_choice_not_alternative)
summary: In a native set, choosing a document rejects only the other alternatives of its group (option labels of one family); a document without a label, or one of another group, is refused.
audience: operator
tags: [error, documents, review, sets, choose, option, options stage, document_choice_not_alternative]
appliesTo: ">=0.11.0"
---

# A choice is only between alternatives of one group

`document_choice_not_alternative` (HTTP 409). In a native set, documents whose option labels share a family (`wireframes-a`, `wireframes-b`) are one group of alternatives, and choosing one of them rejects the others of that group only. The choice was refused, and nothing changed, because:

- the chosen document has no option label: it is reviewed on its own, so approve it instead; or
- a document to reject is in the same set but is not an alternative of the chosen one (no label, or another family's).

Choose again, rejecting only the chosen document's alternatives. The page's **Choose this option** offers exactly those. A document in another set is refused with [`document_reject_not_plan_document`](document-reject-not-plan-document.md).

On a router's options stage, the code means the document chosen is not one of the stage overview's options (it has no `partOf` pointing at the overview, or it is the overview itself). Choose one of the overview's options instead: search help for "router stage list" (article `router-stage-list`, Wardby 0.12.0 and later).

See [Document review](../document-review.md).
