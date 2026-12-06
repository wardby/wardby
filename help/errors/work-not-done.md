---
id: errors/work-not-done
title: Work cannot be marked done yet (work_not_done)
summary: complete_work and Mark project done refuse work that still has a draft, a document in review or one sent back, or an agent working on it. Nothing changes.
audience: operator
tags: [error, complete_work, mark project done, mark done, completed, work_not_done]
appliesTo: ">=0.12.0"
---

# work_not_done

`work_not_done` (HTTP 409). Marking work done (`complete_work`, or **Mark project done** and **Mark done** on the web) is only for work where nothing waits on anyone. It was refused because the set, or a set linked to the issue, still has one of these:

- a document that is a draft, in review, or sent back with changes requested (it waits on a person's verdict or on its writer);
- an agent working on it now.

Nothing changed. Finish, decide or archive what is still open, wait for the agent's run to end, or stop the work instead (`stop_work`, **Stop…**). `list_work` rows carry `canComplete` and `get_project` has `park.canComplete`: they say when marking done applies.

See [Park, stop and complete work](../park-and-stop-work.md#mark-project-done).
