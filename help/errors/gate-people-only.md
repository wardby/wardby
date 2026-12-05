---
id: errors/gate-people-only
title: The gate kind is closed by people only (gate_people_only)
summary: doc_accept_gate was refused because the router's owner did not declare the gate kind, or declared it peopleOnly, or the loop has no router.
audience: operator
tags: [error, gates, agent levels, doc_accept_gate, gate_people_only, gateKinds, peopleOnly]
appliesTo: ">=0.12.0"
---

# gate_people_only

`gate_people_only` (HTTP 403). Agents close a gate only of a kind the router's owner declared in `gateKinds` and did not mark `peopleOnly`. A kind that is not declared, a kind marked `peopleOnly`, and a loop with no router are all people only. The router's owner can declare the kind with `update_agent`; every change is versioned.

Related: [Agent levels and gate tiers](../agent-levels-and-gate-tiers.md) · [gate_no_tier](gate-no-tier.md)
