# Teams

A team is a named set of equal members. Teams let you grant platform roles to a
group of people instead of one user at a time.

This guide covers creating and managing teams, their members, and the roles
they carry. For roles and scopes in general, see
[getting-started-identity-provider.md](getting-started-identity-provider.md).

## Personal teams

Every user has a **personal team**: a team of one, created together with the
user. It cannot be renamed, deleted, linked, given roles or given other
members, and it is always listed for its user. Upgrading an existing deployment
creates one for every existing user; nobody gains or loses access.

## Managing teams

These tools need the `teams:manage` scope on the token **and** a role that
grants it: `admin` or `team-manager`.

| Tool                                | Does                                                            |
| ----------------------------------- | --------------------------------------------------------------- |
| `create_team`                       | Create a team. Names are unique, 1 to 64 characters.            |
| `rename_team`                       | Rename a team.                                                  |
| `delete_team`                       | Delete a team with its memberships and grants.                  |
| `add_team_member`                   | Add a user, named by their login subject, to a team.            |
| `remove_team_member`                | Remove a user from a team.                                      |
| `set_team_roles` (`admin` only)     | Replace the Wardby roles the team carries.                      |
| `list_teams` (any signed-in caller) | List your teams; a manager with `teams:manage` sees every team. |

- The name prefix `personal:` is reserved.
- A user who has not signed in yet is created when you add them, so you can
  arrange membership ahead of their first login.
- Adding a member who is already in the team, or removing one who is not, does
  nothing.
- A team cannot be a member of another team.

## Owners, private and public

Every resource has one owner: a person or a team. A resource is **private** by default: only its owner can see it,
and a caller with no grant gets "not found". The owner shares it with `grant_access`, to a person or a team
(`{"principalId": ...}`, a team's `principalId` from `list_teams`) at a level, and takes the access back with
`revoke_access`; `list_access` shows who holds what. A resource is **public** when the owner grants it to
`"everyone"`: any signed-in principal then gets that level, capped per type.

| Resource       | Levels, lowest first     | Most an `everyone` grant gives |
| -------------- | ------------------------ | ------------------------------ |
| agent          | read, execute, write     | write                          |
| tool           | read, use, write         | use                            |
| budget group   | read, use, write         | use                            |
| MCP server     | read, use, write         | use                            |
| skill          | read, use, write         | use                            |
| solution group | read, write              | read                           |
| document       | read, comment, write     | comment                        |
| secret         | read (name and metadata) | not allowed                    |
| datastore      | read (name and metadata) | not allowed                    |
| webhook        | read                     | not allowed                    |

`use` lets another owner's agent attach or spend against the resource. Secrets, datastores and webhooks are never
public: using a secret means binding its value, which a grant never gives. To let every team use a secret, an
owner-tier caller marks it org-wide. A public tool keeps its owner and carries an everyone grant at `use`; see "Share a tool" in the sharing help.

A person creates a resource for a team in one call: `create_agent`, `create_budget_group`, `create_document`,
`register_mcp_server`, `register_skill`, `create_tool`, `create_secret`, `create_datastore` and
`create_solution_group` take an optional `ownerId`. Leave it out to own the resource yourself, or pass the
`principalId` of a team you belong to. Any other principal is refused. A brokered secret created for a team needs the
same `ownerId` on its second call (a different `ownerId` is a different secret). OAuth secret connects are for
yourself only.

## Agents and other resources a team owns

A team can own agents, budget groups, solution groups, tools, MCP servers, documents, secrets, datastores and webhooks. Every
member acts as an owner of what their team owns: they can read and change it and
grant access to it, with no per-person grant. A grant made to a team reaches every member at the granted level.
To give a solution group to a team, pass the team's `principalId` as `ownerId` to `create_solution_group` or
`update_solution_group`; the other create tools take the same `ownerId`. Removing a member takes this away on their next request. The token's scope still
caps what a member can do, so a member whose token only carries a read scope
cannot change a team agent. Members bind the team's own secrets and datastores
to the team's agents and grant tool capabilities as the team (the runner honours
them while the team still owns the agent); a member's personal secret or datastore
cannot be bound to a team agent.

Checks made later on a member's behalf, outside their request, count the team
too: a router the team owns can be a member's document router (`link_document`
`routerAgentId`) or their writer's `reviewRouter`, and review actions start it;
a native writer, coding agent or planner the team owns stays linked to a
member's documents. Membership is read again at each check, so removing a member
stops these at their next review action or send.

A document's owner can be a team too: `create_document` with `ownerId` set to
the team's `principalId`, or move an existing document with `transfer_resource`
(`kind: "document"`). See [Team-owned documents](documents.md#team-owned-documents).

A team that owns an agent also stands in for its owner on repository access.
The team has no GitHub account, so wardby checks the linked GitHub account of
each member (the oldest 20; members without one are skipped) and the agent may
use a repository when at least one current member has the access it needs: write
for a write link, read for a read link. Removing a member takes effect on the
next check; losing GitHub access takes effect when the cached answer expires
(5 minutes). Moving an agent to a team with `make_owner` keeps its repository
links working with no re-linking. `make_owner` takes a principal id, not a team
id: read the team's `principalId` from `create_team` or `list_teams` and pass it
as `ownerId`. See
[code-review-agents.md](code-review-agents.md#who-may-give-an-agent-a-repository).

### Moving resources to a team

`make_owner` moves an agent to a team but removes every secret, datastore, MCP server and skill binding that the
new owner does not own. To keep them, move the resources first with `transfer_resource`, then the agents.
`transfer_resource { kind, id, ownerId }` takes `kind` of `secret`, `datastore`, `mcp_server` or `skill`, and the
team's `principalId` as `ownerId`. For these kinds it needs `agents:admin`, and the caller must own the resource and
belong to the team (a wardby owner may also pick any existing principal as the new owner).

1. Move each secret, datastore, MCP server and skill the agents use: `transfer_resource`.
2. Move each agent: `make_owner`. Its bindings now belong to its owner, so none are removed.

Bindings on the old owner's agents are kept until step 2. An agent that has not been moved yet cannot use a
resource that already belongs to the team: runs ignore a binding whose resource owner is not the agent's owner.
Bindings on agents of any other owner are removed and listed under `bindingsRemoved`. Grants on the resource are kept;
a grant to the new owner itself is dropped as redundant.

A transfer is refused (409) and changes nothing when:

- the new owner already has a resource of that kind with the same name. Delete or transfer the other one first;
  nothing is renamed or overwritten;
- the secret is org-wide (make it private first with `set_secret_org_wide`), is used by a host provider, or is named
  by an MCP server its owner keeps. Move the server with `includeSecrets: true` instead;
- an MCP server names secrets the new owner does not have. Create them for the new owner, or pass
  `includeSecrets: true` to move the private ones it names that the new owner lacks.

A secret's value is never read or returned by the transfer. A one-time browser link still open for a moved
secret is cancelled; `create_secret` mints a new one.

A document moves with `kind: "document"` (see above). Tools and budget groups are not moved this way: share them with
a `use` grant, or create them for the team with `ownerId`. Webhooks stay tied to their creator.

## Roles carried by a team

A team can carry any Wardby role. Every member holds the team's roles in
addition to the roles they have on their own, including roles mapped from your
identity provider (`AUTH_ROLE_CLAIM`). Roles only ever add up: nothing in a team
removes a role another source grants. Membership is read on every request, so
removing someone takes effect on their next call.

A role still needs its scope on the token. A team carrying `model-manager`
lets its members change the model catalog only when their token also has
`models:admin`.

Only an `admin` (or `wardby_owner`, which includes every `admin` permission) can
set a team's roles. Carrying `wardby_owner` gives every member access to every
owner's resources, so give it to people, not teams. A `team-manager` cannot escalate
anyone, including themselves. To create a team of administrators, create a team,
add the people, and give it the `admin` role.

## Deleting a team

`delete_team` removes the team, its memberships, and the access grants it
received. It is refused with a 409 while the team still owns a resource, and the
error says what it owns.

## Errors

| Status | Meaning                                                                               |
| ------ | ------------------------------------------------------------------------------------- |
| 400    | Invalid input: empty or over-long name, reserved prefix, unknown role, personal team. |
| 403    | The caller lacks the scope, the role, or (for `set_team_roles`) the `admin` role.     |
| 404    | The team does not exist.                                                              |
| 409    | The name is taken, or the team still owns resources.                                  |

## Upgrading

The release adds the `teams:manage` scope and the `team-manager` role. In
delegating mode, define `teams:manage` in your identity provider and map it like
`agents:admin`, or clients that request every advertised scope fail with
`invalid_scope`. The database migration is additive.

### Rows with no owner

Older deployments can hold budget groups, datastores, secrets, tools, webhooks and solution groups with no owner. Run
`wardby grants migration-report` and read the section "Owner-less rows"; then give them an owner with
`wardby grants adopt-ownerless --owner <subject> [--dry-run]`. It runs in one transaction and skips, and lists, a row
whose name the new owner already uses. A solution group with no owner is readable only by a wardby owner until it
is adopted. A tool or budget group with no owner was public: the upgrade gives it an everyone grant at `use`, and
a tool made public by a person is now owned by them. Adopting an owner-less tool or budget group keeps it public.
Making the owner column
required in the database is a later step, once the report shows none.
