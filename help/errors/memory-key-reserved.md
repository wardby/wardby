---
id: errors/memory-key-reserved
title: That memory key is reserved (memory_key_reserved)
summary: An agent or MCP call tried to write or delete an agent memory key that starts with wardby/, which only Wardby writes.
audience: operator
tags: [error, memory, set_agent_memory, delete_agent_memory, memory_key_reserved, agent levels]
appliesTo: ">=0.12.0"
---

# memory_key_reserved

`memory_key_reserved` (HTTP 400 over MCP). Keys that start with `wardby/` (compared ignoring case and surrounding spaces) belong to Wardby. A router with memory on gets `wardby/level/<agent name>/<gate kind>` entries that state each agent's level; they can be read but never written or deleted by an agent's memory tools, `set_agent_memory` or `delete_agent_memory`. Use another key name.

Related: [Agent levels and gate tiers](../agent-levels-and-gate-tiers.md)
