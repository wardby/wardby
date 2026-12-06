---
id: errors/document-not-on-hold
title: Document is not on hold (document_not_on_hold)
summary: send_threads_to_agent with rewrite true was refused because the document is not on hold (any more). Nothing was sent.
audience: operator
tags: [error, document_not_on_hold, rewrite, send_threads_to_agent, on hold]
appliesTo: ">=0.12.0"
---

# document_not_on_hold

`document_not_on_hold` (HTTP 409). A rewrite (`send_threads_to_agent` with `rewrite: true`, or **Rewrite with _agent_**) is only for a document on hold. This one is not: it is not in review, none of its inputs changed after it was written, or someone already sent it to review as is or its agent wrote a new version. Nothing was sent and no run started.

Read it again with `get_document` (`hold` is absent when it is not on hold). To send comments to its agent, pass their ids to `send_threads_to_agent` without `rewrite`.

See [On hold](../hold-and-rerun.md).
