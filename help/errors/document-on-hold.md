---
id: errors/document-on-hold
title: Document is on hold (document_on_hold)
summary: A verdict was refused because the document is on hold - one of its inputs changed after it was written. Its owner decides first - rewrite it with its agent, or send it to review as is.
audience: operator
tags:
  [
    error,
    document_on_hold,
    on hold,
    review_document,
    choose_plan_option,
    verdict refused,
    input changed,
    rewrite,
    review as is,
  ]
appliesTo: ">=0.12.0"
---

# document_on_hold

`document_on_hold` (HTTP 409): "This document is on hold because an input changed after it was written. Its owner decides: rewrite or review as is."

The document is in review, but one of its inputs got a new version, or a reviewer of an input changed their verdict to request changes, after it was written. Until its owner (or someone with write access) decides, no verdict is taken (`review_document`, a choice with `choose_plan_option`), its reviewers are not asked, and only its owner may force approve or reject it, as a deliberate override. While its agent rewrites it, nobody may force approve or reject it. Nothing changed.

- As a reviewer: wait. It comes back to you when it is rewritten or sent to review as is.
- As its owner or a writer: rewrite it (`send_threads_to_agent` with `rewrite: true`, or **Rewrite with _agent_** on its Review tab), or send it to review as is (`clear_input_change`, or **Review as is**).

See [On hold](../hold-and-rerun.md).
