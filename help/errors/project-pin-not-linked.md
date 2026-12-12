---
id: errors/project-pin-not-linked
title: That document is not in the project (project_pin_not_linked)
summary: Only documents in a project's stages, or in one of its child projects' stages, can be pinned on it. Nothing changed.
audience: operator
tags: [error, projects, pins, project_pin_not_linked]
appliesTo: ">=0.12.0"
---

# project_pin_not_linked

`project_pin_not_linked` (HTTP 409). Returned by `pin_document` and `doc_pin` when the document is not in a set that is one of the project's stages, or one of its child projects' stages. A loose document, or one in another project, cannot be pinned here. Nothing changed.

Call `get_project` with `project: "<projectId>"`: `canPin` lists the documents you may pin on it.

See [Pinned documents](../pinned-documents.md).
