---
id: solution-groups
title: Group agents, tools, skills, models and images into a solution
summary: A solution group is a named collection (for example Bug fixer) of the agents, tools, skills, MCP servers, coding services, models and images that make up one solution, so you can see them together.
audience: operator
tags:
  [
    solution group,
    solution_groups,
    create_solution_group,
    add_solution_group_member,
    remove_solution_group_member,
    list_solution_groups,
    get_solution_group,
    update_solution_group,
    delete_solution_group,
  ]
appliesTo: ">=0.10.2"
group: Agents
---

A solution group is a label and a view. It changes no behaviour: no budget, permission or run
setting hangs off it. It answers "what is this solution made of?" in one place. An item can be in
several groups, or in none. Do not confuse it with a [budget group](sharing-agents.md), which caps
spend.

Tools (writing needs the `agents:write` permission; reading needs `agents:read`):

- `create_solution_group { name, description?, ownerId? }`, `update_solution_group { id, name?, description?, ownerId? }`
  and `delete_solution_group { id }`. Deleting a group only unlinks its members: they stay
  active and unchanged, and there is no need to remove them first.
- `add_solution_group_member { groupId, type, key }` (idempotent) and
  `remove_solution_group_member { groupId, type, key }`.
- `list_solution_groups` (with a member count per type) and `get_solution_group { id }` (every
  member as `{ type, key, name }`).

## Who owns a group

A group belongs to you by default. Pass `ownerId` to create it for, or move it to, a team you belong to
(use the team's `principalId` from `list_teams`). Every member of the owning team can read and change the
group, and add or remove its members. You may only name yourself or a team you belong to; an admin with
owner-all access may name any principal. A group cannot be released to "no owner". Names are unique per
owner. Deleting a team is refused (409) while it owns a solution group: delete the group or move it with
`update_solution_group` first. See [Teams](teams.md).

Member `type` and `key`:

| type         | key                                                        |
| ------------ | ---------------------------------------------------------- |
| `agent`      | the agent id                                               |
| `tool`       | the tool id                                                |
| `skill`      | the registered skill id                                    |
| `mcp_server` | the MCP server id                                          |
| `service`    | the coding service id                                      |
| `model`      | `provider:modelId`, which must exist in the catalog        |
| `image`      | the image reference, for example `registry/app@sha256:...` |

You can add an agent, tool, skill or MCP server only if you can read it, and `get_solution_group`
hides members you cannot read. Deleting an agent, tool, skill, MCP server or service removes it from
every group. A model or image that stops existing stays in the group, but `get_solution_group`
omits it until you remove it.

Example: create `Bug fixer`, then add the triage agent, its skill set, the model it runs on and the
worker image, then call `get_solution_group` to see all of it.
