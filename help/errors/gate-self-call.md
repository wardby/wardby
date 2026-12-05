---
id: errors/gate-self-call
title: An agent cannot grade a set it wrote in (gate_self_call)
summary: doc_recommend_gate was refused because the agent wrote the document or any document of its gate set; such calls never count toward a level.
audience: operator
tags: [error, gates, agent levels, doc_recommend_gate, gate_self_call]
appliesTo: ">=0.12.0"
---

# gate_self_call

`gate_self_call` (HTTP 403). `doc_recommend_gate` records an agent's call on a Waiting document so a level can be earned from it. An agent that wrote the document, or any document of its set, would be grading its own work, so the call is refused and nothing is stored.

Related: [Agent levels and gate tiers](../agent-levels-and-gate-tiers.md) · [gate_self_accept](gate-self-accept.md)
