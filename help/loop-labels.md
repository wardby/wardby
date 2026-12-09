---
id: loop-labels
title: Loop labels (set_document_label, doc_set_label, loopLabels)
summary: A router declares loop labels with loopLabels, each tied to a super state and outcome, and a document's label is set with set_document_label or doc_set_label, shown after its state, cleared when it no longer fits, and filterable in list_work. Labels never change behaviour.
audience: operator
tags:
  [
    labels,
    loop labels,
    loopLabels,
    set_document_label,
    doc_set_label,
    label,
    label_mismatch,
    label_unknown,
    loop_labels_invalid,
    list_work,
  ]
appliesTo: ">=0.12.0"
group: Work and projects
---

# Loop labels

A label is a short name for where a document stands in a loop, such as "QA: Fail". Each loop names its own labels, and each label is tied to a super state (Working, Waiting or Done) and, for Closed, an outcome (Accepted, Declined, Finished or Replaced). **Labels never change behaviour**: they are for reading and filtering.

## Declare them on the router

Set `loopLabels` on the router with `create_agent` or `update_agent` (owner only): a list of `{ name, superState, outcome }`.

- At most 100 labels; a name is 1 to 60 characters; names are unique ignoring case.
- `superState` is `working`, `waiting` or `closed`.
- `outcome` is `accepted`, `declined`, `finished` or `replaced`: required when `superState` is `closed`, not allowed otherwise.
- `null` or an empty list clears them. A router with none uses the defaults: Draft, Changes requested, In review, Approved, Declined, Not chosen, Finished, Replaced.

A bad list is refused with [`loop_labels_invalid`](errors/loop-labels-invalid.md).

## Set a label on a document

- People with `write` access: `set_document_label` with `documentId` and `label`.
- Agents: `doc_set_label`, for the document's own agent or a run of its router (the router needs `documentTools` with `write` access).

The label must be declared by the document's router (the defaults when it declares none) and fit the document's current state. The name matches ignoring case; the stored value is the declared spelling, redacted against the document agent's secret values. `label: null` clears it. Refused with [`label_unknown`](errors/label-unknown.md) or [`label_mismatch`](errors/label-mismatch.md).

When the document's state changes, its label is cleared unless the router still declares it and it still fits the new state.

## Where labels show

After the state ("Finished by author · QA: Fail"), in the router's review task next to each document's state, and as the `label` filter of `list_work`. Label text is written by people and agents, so MCP output gives it in `titlesText` (`list_work`) or `reviewText` (review results), wrapped as untrusted tool output.

A set's stage ("Design", "QA") is a separate setting: see [Stage labels for sets](loop-stages.md).

Related: [Document states and outcomes](document-loop-states.md) · [Route work from reviews](route-work-from-reviews.md) · [Stage labels for sets](loop-stages.md).
