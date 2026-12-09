---
id: errors/loop-stages-invalid
title: Stage labels invalid (loop_stages_invalid)
summary: A router's loopStages list was refused: not a list of text, more than 20 labels, an empty, too long or unprintable label, or a duplicate.
audience: operator
tags: [error, loopStages, loop_stages_invalid]
appliesTo: ">=0.12.0"
---

# Stage labels invalid

`loop_stages_invalid` (HTTP 400). The message names the rule:

- `loopStages` is not a list of text;
- the list has more than 20 labels;
- a label is empty or longer than 40 characters after trimming, or holds a tab, line break or other control character;
- two labels are equal ignoring case.

Nothing is stored and no new loop rules version is written. See [Stage labels for sets](../loop-stages.md).
