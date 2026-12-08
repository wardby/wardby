---
id: agent-levels-and-gate-tiers
title: Agent levels and gate tiers (levelRules, gateKinds, spotCheckRates, doc_accept_gate)
summary: A router's owner can let an agent close low-risk gates once its judgment matches people's. Levels are computed from the agent's recorded calls, gates have kinds and tiers, and a share of agent closes goes to a person as a spot check. Tools, rules, refusals and reserved memory keys.
audience: operator
tags:
  [
    agent levels,
    levels,
    gate tiers,
    gate tier,
    gateKinds,
    levelRules,
    spotCheckRates,
    spot check,
    complete_spot_check,
    doc_recommend_gate,
    doc_accept_gate,
    doc_set_gate_tier,
    set_gate_tier,
    floor,
    peopleOnly,
    closeRequires,
    update_agent,
    memory,
    wardby/,
    gate,
  ]
appliesTo: ">=0.12.0"
group: Agents
---

# Agent levels and gate tiers

By default a person decides every [gate](gates-and-status-pages.md). Agent levels let the owner of a **router** hand low-risk gates to an agent that has shown good judgment, and keep high-risk ones with people. Nothing is on until the owner writes rules.

## How a level is earned

A level measures judgment. For one agent, in one router's loop, per **gate kind**, Wardby counts the agent's **calls** (`doc_recommend_gate`: `accept`, `decline` or `changes`, recorded on a Waiting document while a person still decides) on versions a person has since decided, and how many **agree** with the decision. An accept on a document a person declined or reopened is a **serious miss**, and so is a person's reopen of a document the agent closed itself. A decline by a [stage close](close-stage.md) says the loop moved on, not that the work was poor: it is never counted as a person's decision.

Calls on documents the agent wrote in (`gate_self_call`), versions force approved or closed by an agent, plan documents, decisions by the agent's own owner when another reviewer was named, and calls made after a person's first decision are left out.

The level is computed from these facts each time, over a window of days. It is never stored as truth and never read from agent memory, and nothing an agent writes raises it. It is the highest level whose rule is met, or 0.

## The rules (router owner only)

Set them on the router with `update_agent` (`create_agent` does not take them: create the router first, then update it). Only the router's owner (or an operator) may; an agent never can. Each field takes `null` or an empty value to clear it, and every change is saved as a new version with its author.

| Field            | Shape                                                                                                                                                           |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `levelRules`     | Up to 5 rules `{ level (1-5, strictly increasing), minCalls, minAgreement (0-1), maxSeriousMisses, windowDays (1-365) }`.                                       |
| `gateKinds`      | Up to 50 kinds, `{ [kind]: { floor (1-5), peopleOnly, closeRequires } }`. A kind is a name such as `design-review`. A kind that is not declared is people only. |
| `spotCheckRates` | `{ "<tier 1-5>": 0-1 }`: the share of agent closes at that tier sent to you to look at again.                                                                   |

`floor` is the lowest tier the router may give the kind. `peopleOnly` means agents never close it. `closeRequires` lists the checks an agent's close needs, from `no_self_accept`, `no_input_changed`, `no_run_failed`, `no_changes_requested` and `no_open_threads`; a kind that lists none applies all five. Bad rules are refused with [`level_rules_invalid`](errors/level-rules-invalid.md). Only a router has rules.

## Tiers

A gate set has a **kind** and a **tier** (1 to 5, higher is riskier): `gateKind` and `gateTier` on `doc_create` (with `gate`), then:

- `set_gate_tier` (MCP, the set's owner): any tier 1 to 5, or `null` to clear it, which makes the gate people only.
- `doc_set_gate_tier` (the router, or a run it started): only **raises** a tier that is already set, never below the kind's floor ([`gate_tier_below_floor`](errors/gate-tier-below-floor.md)), never on a kind whose tier a person cleared. The kind, once set, stays.

## Closing a gate: `doc_accept_gate`

An agent calls `doc_accept_gate` (`documentId`, required `note`, optional `reject` of other options of the same group) on a Waiting document. Wardby enforces, in order: the gate has a tier ([`gate_no_tier`](errors/gate-no-tier.md)) of a kind the owner declared and did not make people only ([`gate_people_only`](errors/gate-people-only.md)); the work is not parked ([`work_parked`](errors/work-parked.md)); the kind's checks ([`gate_self_accept`](errors/gate-self-accept.md), then [`gate_stop_signal`](errors/gate-stop-signal.md) naming which); and the agent's level for that kind is at least the tier, or the floor when higher ([`gate_level_insufficient`](errors/gate-level-insufficient.md)). The close shows as **Done · Accepted by agent <name>** (its level and the gate's tier are the badge's tooltip) with the evidence in History, and the agent's call counts as an accept, so a person's later reopen counts against it.

## Spot checks

When a close is selected by its tier's rate, the router owner gets a **spot check** under Waiting for me. Selection is fixed for each close. **Agree** (or `complete_spot_check` with `agreed: true`) marks it OK. To disagree, reopen the document (`reopen_document`): that marks the check disagreed and counts as a serious miss. Someone else's or a missing check is [`spot_check_not_found`](errors/spot-check-not-found.md).

## Memory

A router with memory on gets an entry `wardby/level/<agent name>/<gate kind>` per agent and declared kind, with numbers only (level, calls, agreement, serious misses, window, rules version), so the router can see who may close what. Keys beginning with `wardby/` are reserved: agents and the memory tools read them but cannot write or delete them ([`memory_key_reserved`](errors/memory-key-reserved.md)).

Related: [Gates and status pages](gates-and-status-pages.md) · [Route work from reviews](route-work-from-reviews.md) · [Native agents and documents](native-agent-documents.md) · [Document states and outcomes](document-loop-states.md) · [Park and stop work](park-and-stop-work.md)
