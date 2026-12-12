---
id: errors/document-archive-blocked
title: Archive is blocked in a project (document_archive_blocked)
summary: A project's stage still needs this document (its current document, the chosen option, or an option while choosing), so it cannot be archived; other documents can.
audience: operator
tags: [error, documents, archive, archive_document, project, archiveBlocked, document_archive_blocked]
appliesTo: ">=0.12.0"
---

# Archive is blocked in a project

`document_archive_blocked` (HTTP 409). The document belongs to a stage of a
[project](../projects.md), and the stage still needs it. The message names the
rule:

- **the stage's current document**: the document the stage counts (in a plan or
  other bundle stage, every document still in it);
- **the chosen option** of an options stage;
- **an option while choosing**: any option, while the overview is approved and
  no option is chosen yet.

Nothing was changed. Everything else in the project can be archived, such as an
option that was not chosen or an earlier draft, and documents outside projects
archive as before. Unarchive is never blocked.

What to do:

- To find out before trying, read `get_document`: for the owner it returns
  `archiveBlocked` (`current`, `chosen` or `choosing`). The Review tab shows
  **Archive** disabled with the same reason.
- While choosing, choose an option first; the options not chosen can then be
  archived.
- To take a document out of a plan in a project, reject it (`reject_document`);
  it leaves the plan and can then be archived.

See [Archive](../document-review.md#archive).
