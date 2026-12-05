---
id: errors/gate-level-insufficient
title: The agent's level is below the gate's tier (gate_level_insufficient)
summary: doc_accept_gate was refused because the agent's level for the set's gate kind, in this loop, is lower than the gate's tier or the kind's floor.
audience: operator
tags: [error, gates, agent levels, doc_accept_gate, gate_level_insufficient, gate tier]
appliesTo: ">=0.12.0"
---

# gate_level_insufficient

`gate_level_insufficient` (HTTP 403). An agent closes a gate only when its level for that gate kind, in that router's loop, is at least the gate's tier (or the kind's floor when that is higher, read at the moment of the close). The level is computed from the agent's `doc_recommend_gate` calls that people later decided; it is never taken from what the agent writes or remembers.

The agent should record its call with `doc_recommend_gate` and leave the decision to a person. To change the outcome, the router's owner can lower the bar in the rules (`levelRules`), or a person can lower the set's tier (`set_gate_tier`) or decide it themselves.

Related: [Agent levels and gate tiers](../agent-levels-and-gate-tiers.md) · [gate_no_tier](gate-no-tier.md) · [gate_tier_below_floor](gate-tier-below-floor.md)
