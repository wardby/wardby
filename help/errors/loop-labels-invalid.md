---
id: errors/loop-labels-invalid
title: Loop labels invalid (loop_labels_invalid)
summary: A router's loopLabels list was refused: too many labels, a bad name, a duplicate, a bad super state or a missing or unexpected outcome.
audience: operator
tags: [error, labels, loop labels, loop_labels_invalid]
appliesTo: ">=0.12.0"
---

# Loop labels invalid

`loop_labels_invalid` (HTTP 400). The message names the rule:

- the list has more than 100 labels, or an entry is not a `{ name, superState, outcome }` object;
- a name is empty or longer than 60 characters after trimming;
- two names are equal ignoring case;
- `superState` is not `working`, `waiting` or `closed` (`archived` is not allowed);
- `outcome` is missing on a `closed` label, is not `accepted`, `declined`, `finished` or `replaced`, or is given on another super state.

See [Loop labels](../loop-labels.md).
