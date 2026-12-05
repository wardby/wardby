---
id: errors/stage-unknown
title: A stage the router does not declare (stage_unknown)
summary: doc_create named a stage that the set's router does not declare in its loopStages; nothing was stored.
audience: operator
tags: [error, loopStages, stage_unknown]
appliesTo: ">=0.12.0"
---

# A stage the router does not declare

`stage_unknown`. `doc_create` passed a `stage` that is not one of the set's router's `loopStages` (matched ignoring case). Nothing was stored: no set and no document.

Read the router's `loopStages` with `get_agent` and use one of them, or have the router's owner add the stage with `update_agent`. See [Stage labels for sets](../loop-stages.md).
