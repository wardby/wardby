---
id: errors/gate-no-tier
title: The gate has no tier (gate_no_tier)
summary: doc_accept_gate was refused because the document is not in a gate set that has a kind and a tier. A gate with no tier is closed by people only.
audience: operator
tags: [error, gates, agent levels, doc_accept_gate, gate_no_tier, gate tier]
appliesTo: ">=0.12.0"
---

# gate_no_tier

`gate_no_tier` (HTTP 409). An agent can close only a Waiting document of a gate set that has both a kind (`gateKind`) and a tier (`gateTier`). The set has none, or a person cleared the tier (`set_gate_tier` with `null`), which makes it people only. A person decides the document, or sets a tier.

Related: [Agent levels and gate tiers](../agent-levels-and-gate-tiers.md) · [gate_people_only](gate-people-only.md)
