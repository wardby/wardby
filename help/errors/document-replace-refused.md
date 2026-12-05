---
id: errors/document-replace-refused
title: Documents cannot be replaced (document_replace_refused)
summary: replace_document, replaces on doc_create and doc_publish_version, and the Mark replaced by action refuse a replacement that is out of scope, in the wrong state, a plan document, itself or a status page. Nothing is replaced.
audience: operator
tags: [error, documents, replace, replaces, replace_document, document_replace_refused, doc_create, doc_publish_version]
appliesTo: ">=0.12.0"
---

# document_replace_refused

`document_replace_refused` (HTTP 409). A newer document may replace older ones (the older become **Closed · Replaced**). The request was refused with one reason, and then **nothing** is replaced. From `replaces` on `doc_create` or `doc_publish_version` the new document or version is already stored, and the result carries the reason as `replaceRefused` instead of failing:

| Reason        | Meaning                                                                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `scope`       | Only documents of the same set, or written by the same agent, can be replaced, at most 20 at a time, and only ones the caller can write. |
| `state`       | A document someone is deciding (in review) is replaced only by a person; an archived or already replaced document is not replaced again. |
| `plan`        | A plan's documents are never replaced: their approval is a person's decision.                                                            |
| `self`        | A document cannot replace itself.                                                                                                        |
| `status_page` | A status page reports progress: it is never replaced, and it replaces nothing.                                                           |

Related: [Finish and replace documents](../finish-and-replace-documents.md) · [Document loop states](../document-loop-states.md)
