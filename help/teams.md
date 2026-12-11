---
id: teams
title: Manage teams and their roles
summary: Create teams, add members, and give a team Wardby roles, using the team tools and the teams:manage scope.
audience: operator
tags:
  [
    teams,
    members,
    roles,
    access-control,
    admin,
    team-manager,
    personal team,
    make_owner,
    move agent to team,
    principalId,
    ownerId,
    create for team,
    skill,
    public,
    transfer_resource,
    move secret to team,
    move mcp server to team,
  ]
appliesTo: ">=0.10.2"
---

# Manage teams and their roles

A team is a named set of equal members. Every user also has a personal team of
one, which cannot be renamed, deleted or given members.

## Create and populate a team

1. `create_team` with a `name`.
2. `add_team_member` with the team's `teamId` and the person's login `subject`.
   A user who has not signed in yet is created, so you can add them early.
3. `list_teams` shows your teams. An admin or team-manager whose token has
   `teams:manage` sees every team and its members.

`rename_team`, `delete_team` and `remove_team_member` do the obvious. Deleting
a team is refused (409) while it owns a resource.

## Teams and what they own

A team can own agents, budget groups, solution groups, tools, MCP servers, documents, secrets, datastores and webhooks. Every
member acts as an owner of what their team owns: they can read and change it, and
grant access to it, with no per-person grant. A grant made to a team reaches every member at the granted level. To give a solution group to a team, pass the team's `principalId` as `ownerId` to `create_solution_group` or
`update_solution_group`. `create_agent`, `create_budget_group`, `create_document`, `register_mcp_server`, `register_skill`, `create_tool`, `create_secret` and `create_datastore` take the same optional `ownerId`, so a member creates a resource for their team directly. Share a resource with a team, or make it public, with `grant_access` (see [share an agent](sharing-agents.md)). Removing
a member takes this away on their next request. A token's scope still caps what a
member can do, so a member holding only a read scope cannot change a team agent.
Members bind the team's own secrets and datastores to the team's agents and
grant tool capabilities as the team; a member's personal secret or datastore
cannot be bound to a team agent. A stranger can bind nothing. The exception is
an org secret, which a wardby owner shared with every owner: anyone binds it to
their own or their team's agents by name (see `org-secrets`). See `sharing-agents`.

The same holds for checks made later on a member's behalf: a router the team owns
can be set on a member's document (`link_document` `routerAgentId`) or as their
writer's `reviewRouter`, and review actions on the document start it; a native
writer or planner the team owns works for the member's documents the same way.
Each check reads membership again, so once a member is removed these stop at
their next review action or send (see `route-work-from-reviews`).

To make a team a document's owner, pass the team's `principalId` as `ownerId` to
`create_document`, or move a document with `transfer_resource` (see
`team-owned-documents`).

A team that owns an agent also stands in for its owner on repository access:
Wardby checks each member's linked GitHub account (the oldest 20; members
without one are skipped) and the agent may use a repository when at least one
current member has the access it needs (write for a write link, read for a read
link). Moving an agent to a team with `make_owner` keeps its repository links
working. `make_owner` takes the team's `principalId` (shown by `create_team` and
`list_teams`) as `ownerId`, not the team id, so to move an agent to a team, read
that id and pass it. See `errors/repo-access` if a check fails.

## Move resources to a team

`make_owner` removes the secret, datastore, MCP server and skill bindings the new owner does not own. To keep them,
move the resources first, then the agents:

1. `transfer_resource { kind, id, ownerId }` for each secret, datastore, MCP server and skill the agents use. `kind` is
   `secret`, `datastore`, `mcp_server` or `skill`; `ownerId` is the team's `principalId`. It needs `agents:admin`, and
   you must own the resource and belong to the team.
2. `make_owner` for each agent. Nothing is removed.

Bindings on the old owner's agents stay until step 2; bindings on any other owner's agents are removed and listed under
`bindingsRemoved`. Grants are kept. A transfer is refused (409) and changes nothing when the new owner already has
one of that kind with the same name, when a secret is org-wide, used by a host provider, or named by an MCP server you
keep, or when an MCP server names secrets the new owner lacks (pass `includeSecrets: true` to move the private ones).
Tools, budget groups and webhooks are not moved this way; a document moves with `kind: "document"` (above). See `org-secrets` for org-wide secrets.

## Give a team roles

`set_team_roles` replaces the Wardby roles a team carries. Members hold them in
addition to their own, and a privileged role still needs its scope on the token.
Only an `admin` (or `wardby_owner`) can do this; a `team-manager` cannot.
Do not give a team `wardby_owner` unless every member should reach every owner's
resources; see [Configure identity and privileged access](identity-and-access.md).

To make a team of administrators: create the team, add the people, then
`set_team_roles` with `["admin"]`.

## Who can do what

The managing tools need the `teams:manage` scope and the `admin` or
`team-manager` role. See
[Configure identity and privileged access](identity-and-access.md) and the
[teams guide](../docs/teams.md).

## If a call fails

- **403**: the token lacks `teams:manage`, you lack the role, or you called
  `set_team_roles` without the `admin` role.
- **409**: the name is already taken, or the team still owns resources.
- **400**: the name is empty, too long or starts with `personal:`, or a role
  name is unknown.
