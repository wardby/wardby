---
id: org-secrets
title: Org secrets shared with every owner
summary: A wardby owner makes one secret usable by every owner's agents, by name, without anyone seeing its value.
audience: operator
tags:
  [
    secrets,
    org secret,
    org secrets,
    org-wide,
    org-wide secret,
    set_secret_org_wide,
    shared secret,
    share a secret,
    wardby_owner,
    owner:all,
  ]
appliesTo: ">=0.10.2"
---

# Org secrets shared with every owner

An **org secret** is one stored secret that every owner's agents can use. A
credential such as a shared API key is created once, by one owner, and anyone
can attach it to their own agents by name. Nobody but its owner can change it,
and nobody can read its value from a tool result.

## Who can open and close one

Only a **wardby owner** (a caller holding the `owner:all` scope with the
`wardby_owner` role) calls `set_secret_org_wide`:

- `set_secret_org_wide { id, orgWide: true }` makes the secret org-wide.
- `set_secret_org_wide { id, orgWide: false }` makes it private again.

An `admin` is refused with a 403 even when its token carries `owner:all`, and so
is everyone else. The secret is chosen by `id`; a wardby owner sees every
secret's id in `list_secrets`.

Opening is refused when another org secret already has the same name
(`org_secret_name_taken`), when a host provider uses the secret, and when the
secret has no owner.

## What other owners can do

- See its **name** in `list_secrets`, as `{ name, orgWide: true }`, with no id,
  broker, kind, owner or dates.
- Attach it to their own agents with `attach_secret` by name (an alias works as
  usual). Tools then send it with `fetch(url, { secrets: [...] })` or, for a
  readable secret, read it with `secrets.get(name)`.
- Name it in an MCP server's `secretNames`. The secret must be brokered to the
  server's host, as for any MCP server secret.

They cannot see its value, change it (`create_secret`, `set_secret_broker`) or
delete it. Its value is redacted from run output for every agent it reaches.

## Which secret a name finds

An owner's **own** secret of a name always wins. Only when they have none is the
org secret of that name used. There is at most one org secret per name. To use
the org secret instead of your own copy, delete your copy first.

## Closing and deleting

Making a secret private again detaches it from every agent not owned by its
owner, in the same change; the result reports `detachedBindings`. Other owners'
MCP servers that named it fail with "not found" on their next call.

An org secret cannot be deleted (`secret_org_wide`). A wardby owner makes it
private first; then its owner deletes it as usual.

## Prefer brokered org secrets

A readable org secret can be read by any owner's tool code that binds it, so
`set_secret_org_wide` warns when the secret is readable. Broker it
(`set_secret_broker`) to limit it to chosen hosts. See `brokered-secrets`.

Related: `brokered-secrets`, `tool-requirements`, `sharing-agents`, `teams`,
`identity-and-access`.

To move a private secret to a team, see `teams` (`transfer_resource`); an org-wide secret must be made private first.
