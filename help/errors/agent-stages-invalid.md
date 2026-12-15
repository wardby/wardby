---
id: errors/agent-stages-invalid
title: Router stage list refused (agent_stages_invalid)
summary: create_agent or update_agent refused the stages setting: an entry does not fit (label, shape, optional, match), labels repeat, two entries could match one set name, the list is empty or too long, or the agent is not a router.
audience: operator
tags: [error, router, stages, stage list, match, create_agent, update_agent, agent_stages_invalid]
appliesTo: ">=0.12.0"
---

# agent_stages_invalid

`agent_stages_invalid` (HTTP 400). Returned by `create_agent` and `update_agent` when `stages` cannot be stored. The message names the entry (for example `stages[2].shape`) and what is wrong; nothing was changed.

Check that:

- the list has 1 to 20 entries (use `stages: null` to clear it);
- each entry is `{ label, shape, optional?, match? }` and nothing else;
- each `label` is 1 to 60 characters and no two labels are the same ignoring case;
- each `shape` is `single`, `options`, `bundle` or `children`, and `optional` is `true` or `false`;
- each `match` is 1 to 120 characters: a set name, or one `*` at the start followed by the end of the name (`*-epic`), with nothing after a lone `*` and no `*` elsewhere;
- no two entries could match the same set name (an entry without `match` matches by its label): `*-epic` with `*-big-epic`, or `*-epic` with an entry labelled `Final-epic`, clash;
- the agent is a router (`router: true`, set in the same call or before). Only a router is given a stage list; one kept while `router` is off can only be cleared (`stages: null`).

See [A router's stage list](../router-stage-list.md).
