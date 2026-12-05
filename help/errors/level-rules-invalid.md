---
id: errors/level-rules-invalid
title: The loop rules are not valid (level_rules_invalid)
summary: update_agent or create_agent refused levelRules, gateKinds or spotCheckRates because a field is outside its range or shape, or the agent is not a router. The message names the rule.
audience: operator
tags: [error, agent levels, update_agent, create_agent, levelRules, gateKinds, spotCheckRates, level_rules_invalid]
appliesTo: ">=0.12.0"
---

# level_rules_invalid

`level_rules_invalid` (HTTP 400). Nothing was saved. The message names the rule:

- `levelRules`: at most 5 rules; each `level` a whole number 1 to 5, strictly increasing; `minCalls` and `maxSeriousMisses` whole numbers of 0 or more; `minAgreement` 0 to 1; `windowDays` 1 to 365; no other fields.
- `gateKinds`: at most 50 kinds; a name of 1 to 64 letters, digits, `.`, `_` or `-`, starting with a letter or digit; `floor` 1 to 5; `peopleOnly` true or false; `closeRequires` a list of `no_self_accept`, `no_input_changed`, `no_run_failed`, `no_changes_requested`, `no_open_threads`, each at most once.
- `spotCheckRates`: keys `"1"` to `"5"`, values 0 to 1.
- Only a router has loop rules (clearing them is always allowed).

Related: [Agent levels and gate tiers](../agent-levels-and-gate-tiers.md) · [loop_labels_invalid](loop-labels-invalid.md)
