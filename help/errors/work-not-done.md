---
id: errors/work-not-done
title: Work cannot be marked done yet (work_not_done)
summary: complete_work with a setId (a set's Mark done) refuses a set that still has a draft, a document in review or one sent back, or an agent working on it. Nothing changes. Mark project done wraps up a whole project instead.
audience: operator
tags: [error, complete_work, mark project done, mark done, completed, work_not_done]
appliesTo: ">=0.12.0"
---

# work_not_done

`work_not_done` (HTTP 409). Marking a set done (`complete_work` with `setId`, or **Mark done** on a set's row) is only for a set where nothing waits on anyone. It was refused because the set still has one of these:

- a document that is a draft, in review, or sent back with changes requested (it waits on a person's verdict or on its writer);
- an agent working on it now (its router included, also in the minute after the last verdict before the router's run starts).

Nothing changed. Finish, decide or archive what is still open, wait for the agent's run to end, stop the work instead (`stop_work`, **Stop…**), or wrap up its whole project with **Mark project done** (`complete_work` with `issue` or `work`), which ends whatever is still open and is never refused for that. `list_work` rows carry `canComplete`: it says when a set's Mark done applies.

See [Park, stop and complete work](../park-and-stop-work.md#mark-project-done).
