---
id: errors/project-pin-limit
title: The project already has ten pins (project_pin_limit)
summary: A project holds at most ten pinned documents. Unpin one, then pin the new one. Nothing changed.
audience: operator
tags: [error, projects, pins, project_pin_limit]
appliesTo: ">=0.12.0"
---

# project_pin_limit

`project_pin_limit` (HTTP 409). Returned by `pin_document`, `doc_pin` and the project view's **Pin** button when the project already has ten pinned documents. Nothing changed.

Unpin one first: **Unpin** in the project view's Pinned section, or `pin_document` with `pinned: false`. Then pin the new document.

See [Pinned documents](../pinned-documents.md).
