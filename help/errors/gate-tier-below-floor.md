---
id: errors/gate-tier-below-floor
title: The tier is below the kind's floor (gate_tier_below_floor)
summary: doc_create or doc_set_gate_tier gave a gate a tier lower than the floor the router's owner set for its kind.
audience: operator
tags: [error, gates, agent levels, doc_create, doc_set_gate_tier, gate_tier_below_floor, floor, gateKinds]
appliesTo: ">=0.12.0"
---

# gate_tier_below_floor

`gate_tier_below_floor` (HTTP 409). A router (or a run it started) may not give a gate a tier under the `floor` its owner set for the gate's kind in `gateKinds`. Use a tier at or above the floor. A person who owns the set can set any tier with `set_gate_tier`, but an agent still closes the gate only at a level at least the floor.

Related: [Agent levels and gate tiers](../agent-levels-and-gate-tiers.md) · [gate_level_insufficient](gate-level-insufficient.md)
