---
id: errors/project-closed
title: The project is done or ended (project_closed)
summary: A done or ended project's documents take no review actions (a verdict, a change of verdict, a reopen for review, a choice, a submit). Its owner reopens the project first.
audience: operator
tags: [error, projects, done, ended, review, change my verdict, reopen, late change, project_closed]
appliesTo: ">=0.12.0"
---

# project_closed

`project_closed` (HTTP 409). The document is in a stage of a project that is done or ended, so it takes no review action. You see it when you, a reviewer or an agent tries any of these on such a document:

- approve, request changes, or change a verdict (`review_document`, the Review tab);
- reopen it for review (`reopen_document`);
- choose an option, approve without waiting, or reject;
- submit it for review.

A done or ended project's stages keep the state they closed with, and their pages offer none of these actions. Comments, history and reading stay as they are.

To change the work, the project's owner reopens the project first (**Reopen project**, or `update_project` with `action: "reopen"`). The action can then be made again; a reopened project finishes again only after its router has run again.

A parked project is different: review actions on it are held and routed when it is unparked (see [project_not_open](project-not-open.md)).

See [Projects](../projects.md#project-actions).
