---
id: errors/document-finish-refused
title: A document cannot be finished (document_finish_refused)
summary: finish_document and doc_finish refuse a document that is not a draft the caller wrote, is in a gate set, was submitted, belongs to a plan or is a status page; finish_document handAgain, takeBack and stopWork refuse a brief whose hand-off is not in the state they need, and a brief whose project still runs needs then (keep, redo or start_over; redo needs one of its stages). The refusal names its reason.
audience: operator
tags:
  [
    error,
    documents,
    finish,
    finish_document,
    doc_finish,
    document_finish_refused,
    gate,
    status page,
    handAgain,
    not_needed,
    takeBack,
    stopWork,
    too_late,
    project_running,
    start_over,
    redo,
    redoFrom,
    stage,
  ]
appliesTo: ">=0.12.0"
---

# document_finish_refused

`document_finish_refused` (HTTP 409). Finishing closes a draft as **Finished by author** without review, for working material the next stage reads. It was refused, and the refusal carries one reason:

| Reason            | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `author`          | Only the document's own agent, or the person who owns it, can finish it.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `plan`            | A plan's documents are never finished: their approval is a person's decision.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `status_page`     | A status page reports progress and is never finished.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `submitted`       | An agent cannot finish a document that was ever submitted for review: once people were asked, only people move it.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `gate`            | An agent cannot finish a document in a gate set: a person decides it.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `state`           | Only a draft can be finished.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `not_needed`      | `handAgain`: only a finished brief whose router's run started no agent is handed to its router again. `stopWork`: no agent was started from it.                                                                                                                                                                                                                                                                                                                                                                        |
| `project_running` | A person finished a brief whose project is still running without saying what happens to it. Finish again with `then: "keep"` (the stage running now continues; stages after it use this version), `then: "redo"` with `redoFrom` (build that stage and the ones after it again from this version; the stages before it are kept), or `then: "start_over"` (stop everything and start over from this version). `get_document`'s `finishProject` names the stage running now and `finishStages` lists the stages so far. |
| `stage`           | `then: "redo"`: `redoFrom` is not one of the stages of the project the brief started. Pick a `setId` from `get_document`'s `finishStages`.                                                                                                                                                                                                                                                                                                                                                                             |
| `too_late`        | `takeBack`: an agent its router started is already working, the router is being started at that moment, or its router's run is going and you may not stop it. Stop the work instead (`stopWork: true`).                                                                                                                                                                                                                                                                                                                |

For `takeBack` and `stopWork`, `state` means it is not a finished brief (a document outside any set and plan with a router), and `author` that you do not own it.

A person who owns the document is not refused for `submitted` or `gate`. An agent that gets `gate` should submit the document (`doc_submit_for_review`) and let a person decide it, or, in a tiered gate set, see [Agent levels and gate tiers](../agent-levels-and-gate-tiers.md).

Related: [Finish and replace documents](../finish-and-replace-documents.md) · [Document loop states](../document-loop-states.md) · [Gates and status pages](../gates-and-status-pages.md)
