---
id: errors/work-rebuilt
title: A stage built again can't be reopened (work_rebuilt)
summary: reopen_work with a setId (a set's Reopen) refuses a stage that a redo stopped once its new copy is written. Nothing changes. Open the new copy instead.
audience: operator
tags: [error, reopen_work, reopen, redo, built again, work_rebuilt]
appliesTo: ">=0.12.0"
---

# work_rebuilt

`work_rebuilt` (HTTP 409). Finishing a new version of a brief with **Redo from** (`finish_document` with `then: "redo"`) stops the chosen stage and every stage after it, with the reason "Built again from a new version of its brief", and asks the router to build them again. Once the new copy of a stage is written, the stopped one stays stopped: reopening it would put a second copy of the same stage in review beside the new one, and its reviewers would be asked twice.

Nothing changed. Open the new copy instead: the stopped stage's row on the project page and its document's banner link to it, and its `list_work` row carries `rebuiltInto` (the new copy's `documentId`, `title` and `pagePath`). Reopening the whole project or its issue (`reopen_work` with `work` or `issue`) leaves such a stage stopped and reopens the rest.

Before the new copy is written, the stopped stage can still be reopened, for example when the router did not build it again.

See [Finish and replace documents](../finish-and-replace-documents.md) and [Park, stop and complete work](../park-and-stop-work.md).
