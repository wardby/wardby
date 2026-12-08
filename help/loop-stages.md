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
group: Work and projects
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

## A worked example

A router runs the loop for a "card-on-file checkout" feature, one set per hand-off. Its owner declares the stages once:

```json
{ "id": "<router agent id>", "loopStages": ["Discovery", "Design", "Plan", "Build", "QA"] }
```

Its runs (or the agents they start) create one set per stage, keeping the feature in the set name and naming the stage:

```json
{ "title": "Checkout discovery notes", "markdown": "…", "set": "card-on-file-checkout-discovery", "stage": "Discovery" }
```

```json
{ "title": "Saved card picker", "markdown": "…", "set": "card-on-file-checkout-design", "stage": "Design" }
```

The later sets (`card-on-file-checkout-plan`, `-build`, `-qa`) are named the same way. Then:

| Where                                        | What it shows                                                                                                                                                                            |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Issue view rows                              | Each set titled by its stage ("Discovery", "Design", …), the set name as small muted text beside it and in the title's tooltip ("Set: card-on-file-checkout-design").                    |
| Progress strip (issue view and Projects tab) | Discovery, Design, Plan, Build, QA in the declared order, whatever order the sets were made in; a set with no stage (a side set such as `card-on-file-checkout-spike`) comes after them. |
| Work index (Waiting for me, Active, Done)    | "card-on-file-checkout · Build": the set name without its trailing stage word (`card-on-file-checkout-build`), then the stage muted.                                                     |
| `list_work` and `get_project`                | Each row's `stage` ("Build"), its title the set name.                                                                                                                                    |

**Names that repeat the stage.** The issue view hides the set name beside a stage label when it only repeats the label, compared ignoring case and the separators space, `-`, `_`, `.`, `:` and `/` (a set named `design` with the stage "Design" shows "Design" alone). It also says once, under its Work heading, the words most titles on the page start with ("Shared name: …", at least two words shared by at least two titles and half of them) and drops them from the rows. Both apply together: with the shared name `card-on-file-checkout` taken off, `card-on-file-checkout-design` beside "Design" is left as `design`, which only repeats the stage, so the row shows "Design" alone. The full set name is always in the title's tooltip, and the strip shows only the stage.

## Choosing stages

- **Keep them few:** one per hand-off in the loop (each stage is a set someone or something passes on to the next). Up to 20 are allowed; five or six read well on a strip.
- **Name the stage, not the feature:** "Design", not "Checkout design". The issue view is already about one feature.
- **Keep the feature in the set name**, as `card-on-file-checkout-design`: the router tells features apart by set name, never by stage.
- **Order is the strip order:** list them in the order the work moves through them.
- **Stage labels and loop labels are different things.** A stage names which step a _set_ is; a [loop label](loop-labels.md) names where a _document_ stands. Side by side, the set `card-on-file-checkout-qa` has the stage **QA**, and its report document can carry the loop label **QA: Fail**, shown after its badge ("Finished by author · QA: Fail").
- **Changing the list later:** a set keeps the stage text it stored. A stage still in the list takes its new place on the strip; one removed from the list still shows its text but loses its place (it orders with the sets that have no stage), and new sets can no longer be given it (`stage_unknown`).

## Where stages show

- **Issue view** (`/d/?issue=…` and `/d/?work=…`): a set with a stage is titled by it, with the set name as small muted text beside it and in the title's tooltip. Sets without a stage show as before.
- **Progress strip** (issue view and Projects tab): a set with a stage is named by it. Sets whose stage the router still declares come first, in `loopStages` order; the rest (no stage, a stage the router no longer declares, or a set you cannot read) follow in the usual order.
- **Work index** (Waiting for me, Active, Done): the feature leads, because it matters there: the set name, then " · " and the stage, muted. A trailing repeat of the stage is left off the set name (`card-on-file-checkout-build` with the stage Build reads "card-on-file-checkout · Build"; a set named only `build` reads "Build"). The tooltip ("Stage: Build · Set: card-on-file-checkout-build") keeps the full set name, and search still matches it. The title is a link to the set's document (the first one asking you, else its first document); the ▸ toggle beside it, named by the full set name, shows the set's documents.
- **The brief**: work started from a brief (a document outside any set, finished and handed to the router) has the brief as its first stage, **Brief**, ahead of the sets, with its state (**Sent on**, then **Sent on** with **Sent to the team · _stage_ started.**), and the project is named after the brief's title (without "Brief:") rather than its first set's name. Waiting for me's row for an unfinished brief names the stage after **Brief** in `loopStages` (or the first stage when **Brief** is not declared): **Finish it to start the loop (next: Directions)**. That stage text is the router's own configured text, so it is redacted against the router's secret values before it is shown. See [The work index](work-index.md).
- **MCP and web API**: `list_work` and `get_project` rows carry `stage` (text or `null`). Like other text, MCP gives a stage in `titlesText`, wrapped as untrusted tool output.

A stage removed from `loopStages` later still shows its stored text; it only loses its place in the strip order.

Stage text is stored redacted against the secret values of the agent that named it and of its router, so a secret value never shows as a stage.

When the loop moves past a stage, its router closes that set's open documents with `doc_close_stage`, so the set leaves Active: see [Close a stage the loop moved past](close-stage.md).

Related: [Close a stage the loop moved past](close-stage.md) · [Loop labels](loop-labels.md) · [Route work from reviews](route-work-from-reviews.md) · [The work index](work-index.md) · [Gates and status pages](gates-and-status-pages.md)
