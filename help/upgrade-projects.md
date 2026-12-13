---
id: upgrade-projects
title: Upgrading to stored projects (what changes for existing work)
summary: From 0.12.0 projects and stages are stored records instead of being worked out from text links and issues. The upgrade's migration adds them and converts nothing; existing sets and documents stay readable and reviewable as loose sets, the Projects tab starts empty, and live work gets a project the next time a review action routes it. Routers without a stage list behave as before. Lists what operators and users see change and what to do.
audience: operator
tags:
  [
    upgrade,
    upgrading,
    migration,
    0.12,
    stored projects,
    existing data,
    loose sets,
    projects tab empty,
    inputs chain,
    inputs_chain,
    archive blocked,
    project actions,
  ]
appliesTo: ">=0.12.0"
---

# Upgrading to stored projects

From 0.12.0, a [project](projects.md) and its stages are stored when work is handed to a router, instead of being
worked out on each read from text links, Inputs and the issue a set carries. The review states every surface shows
(the document page, the Work index, Projects, `list_work`, `get_project`) come from one state model over those stored
records.

## What the upgrade does

The upgrade runs its database migrations as any upgrade does (`prisma migrate deploy`, the Helm chart's migrate Job).
They add the project, stage and related columns. **No existing data is converted:**

- Existing sets and documents stay as they are: readable, reviewable and searchable as **loose sets**, with their
  issues, reviewers and history.
- **The Projects tab starts empty.** Projects shown before the upgrade were worked out, not stored, so they no longer
  appear there or in `list_projects`.
- **Live work gets a project the next time it is routed:** the next review action on a set or document that has a
  router (or a writer whose `reviewRouterId` names one) hands it to the router, and that hand-off stores its project
  with the set (or document) as its first stage. Work with no router stays loose.

There is nothing to run by hand.

## What changes for people

- **Issues.** A project has one issue. A set carries its issue along its Inputs no longer; links made that way before
  the upgrade (source `inputs_chain`) stay where they are. See [Project issue](projects.md#project-issue).
- **Archive.** In a project, the stage's current document, its chosen option and any option while choosing cannot be
  archived (`document_archive_blocked`). Loose sets archive as before. See [Archive](document-review.md#archive).
- **Project actions.** A project's owner can stop it, mark it done, park it until a date, and reopen it
  (`update_project`). Nothing starts on a parked, done or ended project. Review actions on a parked project are held and
  routed when it is unparked; a done or ended project's documents take none (`project_closed`) until it is reopened. A
  project is done on its own once its last stage is approved and its router starts nothing more.
- **Documents in no set.** A stage's documents are always in a set. The upgrade puts each document that was a stage on
  its own into a set of its own, named after it, and moves its issue links and router jobs there; a document in no set
  handed to a router later is put in its own set the same way.
- **Stage list (optional).** A router can be given an ordered stage list (`create_agent` / `update_agent` `stages`);
  routers without one work as before. See [A router's stage list](router-stage-list.md).

## What to tell agent authors

Routers keep their prompts. A router with a stage list sees the list in its task and should name each stage's set
after the stage's label. Writers making options for an options stage point each option at its overview with
`create_document` `partOf`.

## Related

- [Projects](projects.md)
- [A router's stage list](router-stage-list.md)
- [Document review](document-review.md)
