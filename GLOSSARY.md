# wardby

Self-hosted control plane that runs budget-guarded agents. This glossary fixes
the words used for who owns and uses things.

## Language

**Principal**:
The identity that owns resources and holds grants, identified by a unique subject. A User, a shared Team and a Personal team each have one.
_Avoid_: Account, identity

**User**:
A person who signs in: a Principal that is not a shared Team's backing principal, usually with a profile (name, email).
_Avoid_: Member (that means a Team's member), AuthUser (a self-hosted sign-in record, absent when an external identity provider is used)

**Team**:
A named group of Users that owns resources and holds roles. Backed by its own Principal.
_Avoid_: Group (that means an identity-provider group)

**Personal team**:
The Team every User has, whose backing Principal is the User's own Principal.
_Avoid_: Default team

## Work

**Project**:
One run of a loop, from the hand-off to a router until it is done or ended; stored, with its stages in order and at most one issue.
_Avoid_: Loop (the router's plan), chain

**Stage**:
One step of a project (e.g. Directions), with a shape (single, options, bundle, children) and a state computed from what it counts.
_Avoid_: Step, phase

**Loose set**:
A document set that is no project's stage; its documents are reviewed one by one.
_Avoid_: Orphan set

## Access

**Scope**:
A coarse, stable capability a client may ask for and a token carries. It is the ceiling on what a token can do, never the grant itself.
_Avoid_: Permission (a different thing), privilege

**Permission**:
A fine-grained action a Principal may perform, resolved inside wardby. New features add Permissions, never Scopes.
_Avoid_: Scope (a different thing), right, privilege

**Role**:
A named set of Permissions granted to a User directly (from the identity provider) or through a Team.
_Avoid_: Group (that means an identity-provider group)

**Owner**:
The one Principal, a User or a Team's Principal, a resource belongs to. Every resource has one (platform tools are the intentional exception). A resource is private to its owner until the owner shares it.
_Avoid_: Creator (who made it may differ: a member can create a resource for their Team)

**Grant**:
A level of access to one resource given to a Principal, a Team's Principal, or everyone. Ownership is separate and always the highest level.
_Avoid_: Share, ACL

**Public (everyone grant)**:
A Grant to everyone: any signed-in Principal holds that level, capped per resource type. Secrets, datastores and webhooks cannot be public.
_Avoid_: Visibility flag (there is none; no Grant means private)

**Wardby owner**:
A User with the `wardby_owner` Role and an owner-tier token, who bypasses per-resource ownership and Grants.
_Avoid_: Superuser, root, resource owner (that is the Principal a resource belongs to)

**Solution group**:
A named collection of agents, tools, skills, MCP servers, coding services, models and images, viewed together, owned by a user or a Team like a Budget group. A label only: it grants and limits nothing. An item can be in several groups or none.
_Avoid_: Group alone (Teams and Roles come from identity-provider groups), Budget group (which caps spend)
