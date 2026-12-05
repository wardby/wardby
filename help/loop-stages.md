---
id: loop-stages
title: Stage labels for sets (loopStages)
summary: A router's owner declares loopStages, an ordered list of stage labels such as Epic, Design and QA; a run of the router names a set's stage with doc_create stage, and the issue view shows the stage instead of the set name and orders the progress strip by it. The set name stays the key routing matches on.
audience: operator
tags:
  [
    loop stages,
    stage label,
    stage labels,
    loopStages,
    stage_unknown,
    loop_stages_invalid,
    progress strip,
    issue view,
    set stage,
    doc_create stage,
  ]
appliesTo: ">=0.12.0"
---

# Stage labels for sets

A loop's sets usually carry the feature in their name (`expense-hub-first-visit-design`), because the router tells features apart by set name. On the issue view, which is already about one feature, that prefix repeats on every row. A **stage label** is a short display name for the set, such as "Design", that the issue view shows instead. The set name does not change and stays the key routing matches on.

Stage labels are separate from [loop labels](loop-labels.md): a loop label names where a _document_ stands; a stage label names which stage a _set_ is.

## Declare them on the router

Set `loopStages` with `update_agent` (the router's owner only): an ordered list of labels, for example `["Epic", "Brief", "Explore", "Design", "Prototype", "QA"]`.

- 1 to 20 labels; each is 1 to 40 printable characters after trimming (no tabs or line breaks); labels are unique ignoring case.
- The order is the order of the progress strip.
- `null` or an empty list clears them. Only a router has them.
- Every change is versioned with who made it, together with the router's other loop rules (`levelRules`, `gateKinds`, `spotCheckRates`).
- `get_agent` returns `loopStages`.

A bad list is refused with [`loop_stages_invalid`](errors/loop-stages-invalid.md).

## Give a set its stage

A run of the set's router, or a run it started, passes `stage` to `doc_create` together with `set`:

```json
{ "title": "First visit design", "markdown": "…", "set": "expense-hub-first-visit-design", "stage": "Design" }
```

- `stage` must match one of the router's `loopStages`, ignoring case; the set stores the declared spelling. Anything else is [`stage_unknown`](errors/stage-unknown.md).
- `stage` needs `set` (otherwise `document_review_state_invalid`), and only the router's run tree may give one (otherwise `document_review_forbidden`).
- Once a set has a stage it keeps it: the same stage again is fine, a different one is `document_review_forbidden`.
- Nothing is stored on a refusal: no set, no document.

Keep the feature in the set name: the router still matches on it.

## Where stages show

- **Issue view** (`/d/?issue=…` and `/d/?work=…`): a set with a stage is titled by it, with the set name as small muted text beside it and in the title's tooltip. Sets without a stage show as before.
- **Progress strip** (issue view and Projects tab): a set with a stage is named by it. Sets whose stage the router still declares come first, in `loopStages` order; the rest (no stage, a stage the router no longer declares, or a set you cannot read) follow in the usual order.
- **Work index** (Waiting for me, Active, Done): the set name stays the title, because the feature matters there; the stage shows as a small chip after it.
- **MCP and web API**: `list_work` and `get_project` rows carry `stage` (text or `null`). Like other text, MCP gives a stage in `titlesText`, wrapped as untrusted tool output.

A stage removed from `loopStages` later still shows its stored text; it only loses its place in the strip order.

Stage text is stored redacted against the secret values of the agent that named it and of its router, so a secret value never shows as a stage.

Related: [Loop labels](loop-labels.md) · [Route work from reviews](route-work-from-reviews.md) · [The work index](work-index.md) · [Gates and status pages](gates-and-status-pages.md)
