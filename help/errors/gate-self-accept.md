---
id: errors/gate-self-accept
title: An agent cannot close a gate it wrote in (gate_self_accept)
summary: doc_accept_gate was refused because the agent wrote the document, or any document of the gate set.
audience: operator
tags: [error, gates, agent levels, doc_accept_gate, gate_self_accept, no_self_accept]
appliesTo: ">=0.12.0"
---

# gate_self_accept

`gate_self_accept` (HTTP 403). The `no_self_accept` check applies: an agent never closes a gate set it wrote any document in. Another agent, or a person, closes it. A gate kind lists its checks in `gateKinds` `closeRequires`; a kind that lists none applies all five.

Related: [Agent levels and gate tiers](../agent-levels-and-gate-tiers.md) · [gate_self_call](gate-self-call.md)
