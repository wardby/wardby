---
id: errors/document-set-plan
title: Plan sets cannot be changed by hand (document_set_plan)
summary: add_to_set, create_document with set or remove_from_set named a plan's set or a plan document; a plan's membership comes from its planner.
audience: operator
tags: [error, documents, sets, plans, add_to_set, remove_from_set, document_set_plan]
appliesTo: ">=0.12.0"
---

# Plan sets cannot be changed by hand

`document_set_plan` (HTTP 409). A [plan](../plan-documents.md)'s documents are the files its planner writes, so a plan's set takes no document from `add_to_set` or `create_document` `set`, and a plan document neither joins another set nor leaves its plan with `remove_from_set`. Nothing changed.

To drop a plan document from consideration, reject it (`reject_document`). To group other documents, use a set of your own.

See [Document sets over MCP](../document-sets.md).
