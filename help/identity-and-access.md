---
id: identity-and-access
title: Configure identity and privileged access
summary: Protect remote MCP access with an OAuth/OIDC provider and restrict sensitive operations with scopes and roles.
audience: operator
tags: [identity, oauth, oidc, access-control, mcp]
appliesTo: >=0.2.1
---

# Configure identity and privileged access

Local stdio MCP created by `wardby quickstart` trusts the local operator. A
shared HTTPS deployment needs an OAuth/OIDC identity provider. In delegating
mode, that provider authenticates the caller and issues a signed JWT access
token; Wardby verifies the token and enforces its scopes without administering
the provider's users or exchanging authorization codes.

Set the provider's resource audience, `MCP_CANONICAL_URI`, and `AUTH_AUDIENCE`
to the exact same public MCP URL. Tokens need a stable subject, expiry, issuer,
audience, and the granted Wardby scopes in `scope` or `scp`.

Scopes authorize normal operations such as managing agents, runs, tools,
datastores, secrets, webhooks, budgets, packages, services, memory, and
models. Seven sensitive permissions have an additional role requirement:

- `agents:admin` requires the Wardby `admin` role.
- `packages:approve` requires the `admin` or `package-approver` role.
- `services:manage` requires the `admin` or `service-manager` role.
- `admin:view` requires the `admin` or `viewer` role. It opens the read-only, deployment-wide
  admin viewer API; see [Watch live runs with the admin viewer API](admin-viewer.md).
- `models:admin` requires the `admin` or `model-manager` role. It adds,
  overrides, disables, and resets model catalog entries; see
  [Models and pricing](models.md).
- `hosts:admin` requires the `admin` or `host-manager` role. It registers host
  providers, approves their tools and, with `secrets:write`, replaces their secrets; see
  [Host providers](../docs/host-providers.md).
- `teams:manage` requires the `admin` or `team-manager` role. It creates,
  renames and deletes teams and edits their members. Assigning a team's roles
  is admin only; see `teams`.
- `owner:all` requires the `wardby_owner` role, which also includes every
  `admin` permission. A caller holding both the scope and the role acts as the
  owner of every owner's agents, runs, tools, budget groups, MCP servers,
  documents, webhooks, grants, datastores and secret metadata, including
  owner-only fields, bindings (it attaches its own secrets and datastores to any
  agent) and run tasks. It also makes a secret org-wide or private again
  (`set_secret_org_wide`, see `org-secrets`); an `admin` cannot. It holds every privileged scope without separate
  consent. Secret values are never returned. Assign it to people, not broad
  teams; see `teams`. If the identity provider cannot issue `owner:all`, an
  operator can set `AUTH_OWNER_ALL_ROLE_ONLY=true` so the role alone is enough;
  every client holding that person's token then acts as owner of everything.
- `documents:read` and `documents:write` need no role; access is per document
  (`grant_access` with `resourceType: "document"`). Search help for "documents".
- Access to a resource is not a scope or a role. Every resource has an owner (a person or a team), is private until
  the owner shares it with `grant_access`, and is public with an `everyone` grant. Search help for "sharing-agents"
  (agents, tools, skills, solution groups and the rest) and "teams" (creating a resource for a team with `ownerId`).
- `power:manage` requires the `admin` role. It reads low-power state and
  sleeps the coding proxy and native gateway now (`power_status`,
  `power_sleep`); see
  [Low-power mode](../docs/getting-started-gke.md#low-power-mode).

Wardby also accepts four tier scopes that each cover a group of permissions and
include the tiers below them: `wardby:read` (`agents:read`, `documents:read`),
`wardby:write` (the other non-privileged permissions), `wardby:admin` (the
privileged permissions above except `owner:all`) and `wardby:owner`
(`owner:all`). `wardby:viewer` covers `admin:view` only. A token carrying one of
the scopes listed above is treated as carrying its permission's tier, so a token
with any write scope reaches every write-tier operation its roles and resource
access allow. A scope never grants a privileged permission on its own: the role
requirements above still apply, and `owner:all` still needs the `wardby_owner`
role. The tier scopes are accepted but not yet advertised, so keep defining the
scopes listed above in the provider.

Map roles only from an IdP claim that users cannot self-assign. Removing a
role affects the next token the caller receives.

When you upgrade a delegating-mode deployment, define any newly advertised
scope, such as `admin:view`, in the provider before deploying. Clients
that request every advertised scope otherwise fail with `invalid_scope`.

Read [`docs/getting-started-identity-provider.md`](../docs/getting-started-identity-provider.md)
for the required claims, scope list, role mapping, provider examples, and
client registration.

From Wardby 0.7.0, to share an agent with one person or with everyone signed in, see the help article `sharing-agents`.
