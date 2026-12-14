# Security deployment and recovery

The secured self-hosted HTTP implementation is protected by database, HTTP,
browser, migration, and review gates. The published package no longer installs
the Prisma CLI, and the repository's development tree is audit-clean by
reviewed overrides. Deployment controls in this guide still apply.

`npm audit` on an install of `@wardby/cli` reports moderate `css-what`
advisories (GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942, GHSA-9j36-46c5-8qff)
through `node-html-parser`, until its `css-select` dependency moves to
`css-what` 8.1.0. They concern parsing or re-emitting untrusted CSS selectors;
wardby parses HTML with it but queries only its own fixed selectors (`title`,
`a[href]`), so they are not reachable. To clear the report, add
`"overrides": { "css-what": "8.1.0" }` to the `package.json` you install from.

## Supported runtime and delegated operation

Use Node.js 24 or newer. Development pins Node 24 through `.nvmrc`, and the
production runtime image is built on a pinned Node 24 base image.
Stdio remains local and trusted, with `LOCAL_PRINCIPAL` as its owner identity.
It holds every scope and every role.
Delegated HTTP requires `AUTH_ISSUER`, `AUTH_JWKS_URI`, and `AUTH_AUDIENCE`.
`MCP_CANONICAL_URI` and `AUTH_AUDIENCE` must be identical normalized HTTPS URLs.
Only explicit loopback development may use HTTP.
Follow [Bring your own identity provider](getting-started-identity-provider.md)
for the complete audience, scope, client-registration, configuration, and
verification procedure.

Terminate TLS at the reverse proxy. Forward exactly the canonical Host,
including a non-default port, and block direct access to the application port.
The app does not trust Forwarded/X-Forwarded-* for identity, origins, or rate
limiting. Configure proxy rate/connection limits as well. Behind a proxy the
application's per-IP limiter sees the proxy's IP, so its limit is shared by
those clients; do not fix that by trusting arbitrary forwarded IP headers.

Browser origins default to the canonical origin. `MCP_ALLOWED_ORIGINS` accepts
comma-separated exact additional origins, without paths or wildcards. Login,
consent, and logout POSTs always require the canonical Origin, even when an
additional MCP browser origin is allowed. Tokens must have a nonblank subject
of at most 512 UTF-8 bytes. External subject spelling and case are preserved.

## Self-hosted provisioning

Generate three independent random 32-byte keys, each encoded as 64 hex
characters. `openssl rand -hex 32` generates one key; run it independently
for `AUTH_SIGNING_KEY`, `AUTH_CREDENTIAL_HASH_KEY`, and `SECRET_APP_KEY`.
Supply them through the deployment secret manager. Never put them in the
image, shell history, repository, issue comments, or logs. Existing signing
key strings are not automatically compatible with the new hex encoding.

Use the same database and credential hash key for provisioning and the server:

```sh
node dist/cli.js auth user create --subject user-identifier
node dist/cli.js auth user create --subject operator-identifier --role admin
node dist/cli.js auth user create --subject user-identifier --name "Ana Ruiz"
node dist/cli.js auth user name --subject user-identifier --name "Ana Ruiz"
node dist/cli.js auth user list
node dist/cli.js auth user grant --subject user-identifier --role package-approver
node dist/cli.js auth user grant --subject user-identifier --revoke-role package-approver
node dist/cli.js auth user grant --subject user-identifier --role service-manager
node dist/cli.js auth user grant --subject user-identifier --role model-manager
node dist/cli.js auth user grant --subject user-identifier --role viewer
node dist/cli.js auth key create --subject user-identifier
node dist/cli.js auth key list --subject user-identifier
node dist/cli.js auth key revoke PUBLIC-KEY-ID
node dist/cli.js auth user disable --subject user-identifier
```

Creation prints the complete high-entropy login key once. Distribute it out of
band through a secure channel; plaintext cannot be recovered from the database.
Login keys expire after one year. For a lost key, create a replacement and
revoke the old public key ID. Revocation also revokes the user's existing
sessions and OAuth families, and signs them out of document pages. Disabling a
user, or changing their roles, signs them out of document pages at once too. Disable is terminal through the CLI; reactivation
requires a separately reviewed operator workflow.

The CLI rejects any flag a command does not take, for example
`auth key create --role admin`. It also rejects any unknown role name.
`auth user grant` changes only an existing user and never creates one. Both
`--role` and `--revoke-role` can be repeated. `--name` (at most 80
characters) sets the display name shown on documents and comments; without
one, the user's linked GitHub login is shown, or else `user·` followed by the
first four characters of the subject's last segment.

## Roles and privileged operations

Scopes and roles do different jobs:

- **Scopes delegate.** A token's scopes are what the user let a client do on
  their behalf. A user may consent to any supported scope, and issuing a token
  never depends on roles.
- **Roles authorize.** A user has a set of roles. With no roles, the user is a
  member:

| Role               | Grants                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin`            | `agents:admin`, `packages:approve`, `services:manage`, `admin:view`, `models:admin`, `power:manage`, `hosts:admin` and `teams:manage`                                                                                                                                                                                                                                              |
| `wardby_owner`     | everything `admin` grants, plus `owner:all` (acts as the owner of every owner's resources, including owner-only fields and bindings; makes a secret org-wide with `set_secret_org_wide`; no tool returns secret values; `AUTH_OWNER_ALL_ROLE_ONLY=true` drops the `owner:all` scope requirement, see [getting-started-identity-provider.md](getting-started-identity-provider.md)) |
| `package-approver` | `packages:approve`                                                                                                                                                                                                                                                                                                                                                                 |
| `service-manager`  | `services:manage`                                                                                                                                                                                                                                                                                                                                                                  |
| `model-manager`    | `models:admin`                                                                                                                                                                                                                                                                                                                                                                     |
| `host-manager`     | `hosts:admin`                                                                                                                                                                                                                                                                                                                                                                      |
| `team-manager`     | `teams:manage`                                                                                                                                                                                                                                                                                                                                                                     |
| (none)             | nothing privileged; every other scope works as the token allows                                                                                                                                                                                                                                                                                                                    |
| `viewer`           | `admin:view`                                                                                                                                                                                                                                                                                                                                                                       |

Nine kinds of operation are privileged:

- `make_owner`, which reassigns any agent's owner, including another
  principal's private agent (see [Sharing agents](#sharing-agents) for what
  moves with it);
- setting a BYO `workerImageRef`;
- approving coding agents' package allowlists or policy;
- approving a repository for an agent without checking GitHub access
  (`adminOverride` on `link_repository`, `repositoryAdminOverride` on
  `create_agent`/`update_agent`; see [Repository access](#repository-access));
- creating, updating or deleting coding-run service catalog entries
  (`create_service`, `update_service`, `delete_service`; reading the catalog
  is `agents:read`, see [coding-services.md](coding-services.md));
- adding, overriding, disabling or resetting model catalog entries
  (`set_model`, `disable_model`, `reset_model`; reading the catalog is
  `agents:read`, see [models.md](models.md));
- reading every owner's runs through the admin viewer API (see
  [viewer-api.md](viewer-api.md));
- reading low-power state and scaling the coding proxy and native gateway to
  zero now (`power_status`, `power_sleep`; see
  [Low-power mode](getting-started-gke.md#low-power-mode));
- registering, approving, testing and deleting host providers
  (`register_host_provider`, `approve_host_provider_tools`,
  `test_host_provider`, `delete_host_provider`; reading one with
  `get_host_provider` needs the same permission). Approved tools run on the
  control plane with the provider's credentials, so grant `hosts:admin` like
  `agents:admin`. Any host manager can read and re-register any provider,
  including its tool code, whoever owns the tools; see
  [host-providers.md](host-providers.md).

Each needs **both** its scope on the token **and** a role that grants that
permission:

- `make_owner`, `workerImageRef`, and repository approval need `agents:admin`.
- Package approval needs `packages:approve`, or `agents:admin`.
- Service catalog changes need `services:manage`.
- Model catalog changes need `models:admin`.
- The admin viewer API needs `admin:view`, which the `admin` and `viewer` roles
  grant.
- `power_status` and `power_sleep` need `power:manage`, which only the `admin`
  role grants.
- Host provider tools need `hosts:admin`, which the `admin` and `host-manager`
  roles grant.

In practice:

- an `admin` can do all of them;
- a `package-approver` can approve packages only;
- a `service-manager` can change the service catalog only;
- a `model-manager` can change the model catalog only;
- a `viewer` can read the admin viewer API only;
- a `host-manager` can manage host providers only;
- a member can do none of them.

Callers who fail the check get `403`:

- A caller whose token holds the scope but whose roles don't grant it gets a
  "requires a role" error. Authorizing again for more scopes can't fix this;
  an operator has to grant a role.
- A caller who has a role granting the permission but whose token lacks the
  scope gets the usual `insufficient_scope` challenge, naming the scope to
  request. For package approval, that is the alternative their role grants.

Roles are read from the database on every request and are never cached.

**Any role change signs the user out.** This applies to both `--role` and
`--revoke-role`. In the same transaction, `auth user grant` revokes all of the
user's:

- OAuth grant families and refresh tokens;
- browser sessions;
- unexchanged authorization codes.

Every client must sign in and authorize again. The user sees the scopes afresh
under their new roles. This has two consequences:

- A token minted under the old roles can never regain that reach if a role is
  granted again later.
- A grant the user consented to while a privileged scope was inert (for
  example, an MCP client that requested every scope) never silently gains
  privileged reach through a promotion.

A change that leaves the roles as they were, such as revoking a role the user
doesn't hold, revokes nothing.

The other scopes are not privileged. Every agent tool also checks the
caller's access to that agent, its owner or an explicit grant (see
[Sharing agents](#sharing-agents)); a scope never reaches an agent the caller
has no access to.

**Upgrading:** every existing self-hosted user starts with no roles, including
the operator. After deploying, grant yourself the admin role, then reconnect
your MCP client:

```sh
node dist/cli.js auth user grant --subject YOUR_SUBJECT --role admin
```

In delegated mode, roles come from a signed access-token claim that you map
with `AUTH_ROLE_CLAIM` and `AUTH_ROLE_MAP`. See
[Bring your own identity provider](getting-started-identity-provider.md#wardby-roles).
If you leave them unset, nobody has a role and the privileged operations are
refused over HTTP.

The browser login uses a single-use, cookie-bound challenge. Consent displays
the client, the canonical resource, and exactly the scopes approval issues: the
supported part of the request, fixed when the authorization request is created. Session tokens are
server-side hashes, with a 12-hour idle and 30-day absolute lifetime; HTTPS uses
`__Host-` cookies with Secure, HttpOnly, Path=/, and SameSite=Lax. Loopback-only
HTTP development uses explicitly named development cookies without Secure.
Sign-in rotates the token and revokes the previous presented session.

Auth forms require JavaScript. A nonce-protected same-origin fetch submits the
form while retaining Origin under `Referrer-Policy: no-referrer`; native form
POSTs otherwise send `Origin: null`. CSP permits only that per-response nonce
and same-origin connections. Null-origin requests remain rejected. This
behavior is covered by real Chrome, rather than only a synthetic cookie jar.
See the [Fetch standard](https://fetch.spec.whatwg.org/#append-a-request-origin-header).

Clients must re-register as public clients (`token_endpoint_auth_method=none`).
Only S256 PKCE and exact registered redirect strings are accepted. Redirects
must be HTTPS or loopback HTTP, or, only with `WARDBY_MOBILE_ENABLED=true`,
exactly the configured mobile redirect (`WARDBY_MOBILE_REDIRECT_URI`, default
`com.wardby.mobile:/oauth`; see the `mobile-app` help article), without
credentials or fragments. Registration
allows 1-10 redirects and a bounded client name. `AUTH_MAX_CLIENTS` defaults to
1000; PostgreSQL serializes capacity checks and shares rate limits across
processes. There is no confidential-client support or client secret.

Interactions expire after 10 minutes, authorization codes after 60 seconds,
access tokens after 10 minutes, and refresh families after 30 days. Code
consumption is atomic. Each refresh rotates its opaque token; reuse revokes the
whole family, including descendants. Access verification checks family and user
state, so revocation also invalidates existing access tokens. `/revoke` takes
the refresh token and public client ID. Do not retry a refresh with the same
token after an uncertain response; start a fresh authorization flow.

The server cleans expired auth rows every 15 minutes. Consumed refresh grants
remain until family expiry for reuse detection. Monitor cleanup failures.
Changing the credential hash key invalidates existing login keys, sessions,
codes, challenges, and refresh tokens. Rotate signing and credential keys
together during a planned global credential reset; provision new login keys
and reauthorize clients. Do not rotate `SECRET_APP_KEY` without a separate
encrypted-secret migration, or existing application secrets become unreadable.

## Sharing agents

An agent is private to its owner unless the owner shares it. A grant is
`(agent, grantee, level)`; the grantee is one principal or **everyone**:

| Level     | Lets the grantee                                                                                                                                               |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read`    | see the agent's config (never secret values, never other owners' tool code), list its sub-agents                                                               |
| `execute` | also trigger runs, and see the runs they triggered                                                                                                             |
| `write`   | also change its name, prompt, model, budget amount, max turns, effort, memory on/off and schedule; attach tools they can use and detach tools; create webhooks |
| owner     | everything, plus the owner-only operations below                                                                                                               |

Owners manage grants with `grant_access`, `revoke_access` and `list_access`.
Granting again replaces the level. A revoke takes effect on the next check
(trigger, delegation, webhook fire); runs already in flight keep going.

**Owner-only, whatever the grants:** `delete_agent`, managing grants, the
agent's secret, datastore and repository bindings, the whole coding profile
(task, base ref, protected paths, task-override opt-in, image, packages,
toolchain, limits), a native agent's `allowTaskOverride`, changing its kind, its budget group, attaching or
detaching sub-agents, reading or writing its memory and datastore contents,
and granting capabilities to a tool attachment.

Deleting an agent that has run history keeps its row only as the owner of its
runs' cost: it disappears from every tool, page, schedule and trigger, its
links, attachments and grants are removed, and its past spend still counts
toward its budget group and cost reports.

**What execute hands over.** An execute-grantee runs your agent with your
tools, secrets, datastores and repository, and every run shares the agent's
memory. A non-owner supplies no instructions of their own unless you allow it:
a native agent takes `trigger_agent` task text (appended to its instructions
for that run) from a non-owner only if its `allowTaskOverride` is on, and never
from another owner's sub-agent delegation; a coding agent takes a `task` or
`baseRef` from a non-owner only if `codingProfile.allowWebhookTaskOverride` is
on (the same opt-in webhooks use); otherwise the run uses your `defaultTask`.
You, the owner, can always pass a task. Webhooks still
accept task text for native agents (the webhook creator needs `write` to make
one). Runs are visible to their triggerer, to you, and to anyone you
share the agent with at `execute` or `write`, who can also read every run's
step detail and transcript and join its running Claude Code runs (see
[Join a running coding run](../help/join-runs.md)). A `read` grantee sees only
the runs they started.

**What write hands over.** A write-grantee can rewrite what the agent's runs
do, but not add to what they can reach. The prompt can make a run use
everything the agent already reaches: the tool capabilities you granted, its
memory, and its linked repositories. On a coding agent the prompt is part of
every coding task, so write directs work done with your GitHub access; grant
write on such an agent only to someone you'd let push. What stays yours: the
four capability fields on a tool attachment (`allowedSecrets`,
`allowedDatastorePrefixes`, `allowedHosts`, `allowedSharedDatastorePrefixes`),
so a tool a write-grantee attaches runs with none until you re-run
`attach_tool` with them (you then vouch for code only its owner can read);
the coding profile, kind and budget group; and sub-agents, since an edge
would hand every run's data to another agent.

**Everyone** (any signed-in principal) can be granted up to `write`, a
public agent anyone can list, run and edit, but only while the agent holds
none of its owner's bindings: secrets, datastores, repositories, sub-agents,
tool capabilities, document tools (`documentTools`), or a coding repository (so a coding agent is never
public-write). `grant_access` refuses everyone-`write` on an agent that has
any, and the binding tools (`attach_secret`, `attach_datastore`,
`link_repository` including an admin's `adminOverride`, `attach_subagent`,
and `attach_tool` with capabilities) refuse to add one to an agent everyone
can write, as `update_agent` refuses making it a coding agent or setting
`documentTools`. Otherwise anyone could
rewrite the prompt of an agent that uses your secrets. Detach the bindings
first, or grant everyone `execute` instead.

**Nothing crosses owners without a grant on that exact resource**, checked
when bindings are written and again at run time, so rows written before this
rule (or left behind by `make_owner`) stop working on their own:

- a secret or datastore binding resolves only while the resource's owner is
  the agent's current owner; any other binding behaves like an unattached
  name;
- a tool attachment's capabilities count only while the agent's current owner
  granted them;
- a sub-agent runs only if it has the parent's owner, or the parent's owner
  holds `execute` on it (`attach_subagent` is the parent's owner's, with
  `execute` on the child). Across owners, the edge carries no memory access,
  no `grantParentMemoryKeys`, no `continuePriorRun`, no task text for a
  native child (it runs its own prompt), and no coding task unless the child
  allows non-owner task text. The child's owner can always detach it;
- `continuePriorRun` also checks the run it names, not just the edge: it
  continues a coding run only when that run's own agent has the exact same
  current owner as the agent about to continue it (an agent with no owner
  never matches, on either side), even when the continuing sub-agent and its
  parent share an owner. This stops a continuation hint that names a sibling
  pull request from letting one owner's agent push to a PR another owner's
  agent controls. A mismatch is refused the same way as any other
  continuation this deployment can't make — see
  [Continuing a pull request](code-review-agents.md#what-the-mention-agent-receives);
- a webhook fires only while its creator owns the agent or holds `execute`.

**The stdio operator** (`wardby mcp` over stdio) is owner of every agent for
access checks and sees every agent, but does not bypass the binding rules:
it can't bind its own secret to someone else's agent, and it is not the owner
for coding-profile changes, coding task overrides or sub-agent edges on
someone else's agent (it can adopt the agent first). An HTTP user whose
subject equals `LOCAL_PRINCIPAL` is not the operator. **Admins** get no
implicit access to others' agents: they can `list_access` any agent (incident
response) and reassign one with `make_owner`, which removes bindings the new
owner doesn't own (secrets, datastores and MCP server attachments), suspends tool capabilities the new owner never granted,
cuts sub-agent edges the new owner can't delegate, and, between two owners,
resets every grant and turns the agent's document tools (`documentTools`) off
(`documentToolsCleared` in the result), and removes the document grants
others gave the agent except on documents the new owner owns
(`documentGrantsRemoved`), so the new owner can't reach documents that were
shared with the previous owner's agent. Adopting an owner-less agent keeps its
grants (document grants included) but lowers
an everyone grant to `read` unless `keepEveryoneExecute` is set.
`make_owner` no longer releases an agent to owner-less.

### Upgrading: owner-less agents

Before this release, an agent with no owner was public: anyone could read
**and change** it. The migration keeps such agents runnable by giving each an
everyone-`execute` grant; nobody but the stdio operator can edit them until
they get an owner. Until then they run without owned secrets or datastores and
without their tools' capabilities. Operator runbook:

1. On the old version, with the new binary:
   `wardby grants migration-report > before.txt`. It is read-only and lists
   owner-less agents (and, per possible adopter, which secrets, datastores
   and tool capabilities adopting would bring back), the bindings and
   capabilities that will stop working, owner-less-tool capabilities that
   stay in force on owned agents (review them if the agent ever changed owner
   with `make_owner`), sub-agent edges that will be refused, webhooks that
   won't fire, and the behaviour changes.
2. `prisma migrate deploy` (`npm run prisma:migrate`), then roll out. The
   migration needs PostgreSQL 13 or later.
3. Immediately: `wardby grants adopt-public --owner <subject> --dry-run`,
   then the same without `--dry-run`. Every owner-less agent gets that owner;
   its everyone grant is lowered to `read`, because the agent is about to
   regain the owner's secrets and capabilities (pass
   `--keep-everyone-execute` to keep it runnable by everyone, knowingly;
   webhooks others created stop firing otherwise). The owner's own bindings
   come back to life, the others are removed and printed; attachments of the
   owner's own tools regain their capabilities; every other attached tool is
   printed for review, with the `attach_tool` call that re-grants any
   capabilities it had. The subject must already exist.
4. `wardby grants prune-bindings` removes, and prints, every remaining
   binding of one owner's secret, datastore or MCP server to another owner's agent
   (already inert).
5. `wardby grants migration-report > after.txt`.

`wardby agent create` now owns the agent by `--owner <subject>` or
`LOCAL_PRINCIPAL` (`--public` adds everyone-`execute`), `wardby tool attach`
grants capabilities in the agent owner's name, and `wardby import --public`
owns the imported agents by `--owner` or the importing operator, shared with
everyone at `execute`.

## Repository access

The GitHub App is installed on repositories by their owners, not per wardby
user, so "the App can reach it" is not permission to use it. An agent may use
a repository — a `link_repository` link, or a coding agent's
`codingProfile.repository` — only when:

- its **current owner's** GitHub account, linked with `link_host_account`, has
  enough permission on it: write for coding repositories and write links
  (they push, comment, and publish checks), read for read links; or
- a wardby `admin` approved that exact repository explicitly; the approval is
  recorded (who, when); or
- the authorization predates enforcement (`grandfathered`, stamped by the
  migration).

Trust assumptions:

- **The owner's access decides, not the trigger's.** Whoever triggers a run (a
  schedule, a webhook, a host event, the owner, an `execute`-grantee) only
  supplies task text, and a non-owner supplies coding task text only when the
  owner enabled `allowWebhookTaskOverride`; the owner controls the tools,
  secrets and repository. A repository is a binding: only the owner (or an
  admin's explicit approval) sets it, never a `write`-grantee.
- **A task can steer a coding agent to any repository on its list.** A caller
  who may pass `repository` (for `trigger_agent`, the owner, or anyone when
  `allowWebhookTaskOverride` is on; for a webhook, whoever created it, and only
  when `allowWebhookTaskOverride` is on), and a lead that delegates to the
  agent, can pick any listed repository, and the agent's one toolchain,
  services and package allowlist apply to all of them. Keep the list small, and keep
  repositories with different trust levels on separate agents. Refusals never
  repeat the requested value, and a lead sees a sub-agent's list only when it
  has the same owner or may choose (execute access and the opt-in).
- **Owner-less agents never hold a repository**, even admin-approved: there is
  no owner whose GitHub access can be checked. Assign an owner first.
- **Checked where it's used.** Every coding run (before its workspace is
  prepared, and again right before it pushes), every `repo_*` call, and every
  host-event dispatch re-checks a `host_permission` authorization against the
  current owner, with a 5-minute cache. A GitHub error refuses the use; for a
  run already under way, a transient error (5xx, timeout, rate limit) is
  retried once, then refused with its own category
  (`repo_access_unavailable`). Set-time checks never retry.
- **Approvals stay with the owner they were granted under.** Admin and
  grandfathered authorizations are not re-checked while the agent keeps its
  owner; revoke them by unlinking or changing the repository. `make_owner` to
  a different owner converts them into checks of the next owner's own GitHub
  access; only an owner-less agent's first owner keeps them.
- **Admins approve explicitly, on any owned agent.** `adminOverride` works on
  agents the admin doesn't own (the admin role can already reassign any
  agent); it is always recorded with the approver. On another's agent an
  admin can change only the repository.
- **Public repositories:** GitHub reports read access for everyone, so any
  linked principal may create a `read` link to a public repository the App is
  installed on. Only public data is exposed that way.
- **Identity is proven, not claimed.** Linking uses the App's OAuth web flow
  with single-use state, S256 PKCE, and a one-time confirmation code that
  only the initiating principal can submit, so a victim clicking an attacker's
  link can't bind their GitHub account to the attacker. wardby keeps only the
  GitHub numeric user id and login; the user token is revoked immediately.
  Permission checks use the App's installation token. One GitHub account links
  to one principal.
- **Mentions need push access.** An `@<app-slug>` mention runs an agent only
  when its author has write access to the repository, checked live by user id.
- **Checks are bound to the dispatched PR.** A review publishes a check only on
  the pull request its run was dispatched for; fork PRs are never dispatched.

Before upgrading, find owner-less agents that have a repository link or a
coding profile (`list_agents`, `list_repositories`) and give each an owner
with `make_owner` (or `wardby grants adopt-public`), or they stop running. See
[code-review-agents.md](code-review-agents.md#who-may-give-an-agent-a-repository)
for the App settings (callback URL, client ID and secret).

## Migration and rollback

Migration `20260906040000_secure_self_hosted_oauth` deliberately drops the two
legacy OAuth tables and recreates incompatible secure state. All legacy
clients, codes, access tokens, refresh tokens, and login credentials must be
reissued. The verifier also rejects the legacy token shape, even with retained
signing material. No application principal or owned business data is deleted.

Stop issuance, take a backup of unrelated data, and use `prisma migrate deploy`
from a trusted migration job. Never use `db push` or edit an applied migration.
The schema adds users, hashed login keys, sessions, form challenges,
authorization interactions/codes, serialized refresh families/grants, and
shared throttling. Foreign keys and indexes are declared in both SQL and Prisma.

Restoring a full pre-fix backup would resurrect usable compromised credentials.
The secure recovery alternative restores unrelated tables only, with issuance
stopped. For a schema rollback, recreate empty legacy OAuth placeholders
before reapplying the security migration; never restore their contents. The
rehearsal script exercises migration, unrelated-data restoration, and
re-migration against synthetic data in an isolated container:

```sh
node scripts/security-migration-rehearsal.mjs
```

That script deliberately targets only container `wardby-security-20260906`,
database `wardby_security`, and freshly generated temporary schemas. Its
temporary schemas are removed after verification. It is not a production
backup or rollback command. Have a second reviewer inspect production backup,
recovery, auth identity derivation, CSRF, transactions, and SSRF before rollout.

## Durable executor

`EXECUTOR=dbos` tables live outside Prisma's migration chain: DBOS creates and
migrates its own `dbos` schema (`DBOS_SCHEMA`) at `launch()`. On a fresh
schema that starts with `CREATE SCHEMA IF NOT EXISTS`, which Postgres checks
against `CREATE` on the _database_ even when the schema already exists, so a
server role limited to data access cannot launch DBOS on its own. Either give
the server's role that privilege, or migrate the schema out of band as a
privileged role with `npm run dbos:migrate` (`dbos schema "$DATABASE_URL"`)
and grant the server's role `USAGE` on the schema plus `SELECT`, `INSERT`,
`UPDATE` and `DELETE` on its tables, with default privileges for tables a
later SDK version adds. Once the schema is current, `launch()` changes
nothing. The GKE module does the latter (`deploy/gke/database-grants.sql`).

`DBOS_EXECUTOR_ID` must be unique per running _process_ — two processes
sharing an id each believe they own the other's in-flight runs and re-drive
them at launch. Left unset, each process generates a random one, which is the
safe default: a process that replaces a dead one does not need its id,
because the reconciler adopts any live workflow whose run's heartbeat has gone
stale, whichever executor id owns it. Set a fixed id only for a single,
long-lived process that should re-drive its own runs at launch rather than
after the heartbeat timeout.

An owner that is stalled but still alive (event-loop or database-pool
starvation long enough for its heartbeat to go stale) can overlap the attempt
another process adopted. The first attempt to record a step keeps the run; the
other stops at that step without writing the run or sending any
notifications, and DBOS parks it as a duplicate execution. That stopped step's
model spend is discarded rather than counted against the run, so look for the
`run_ownership_lost` warning in the server logs (it carries the run id, the
step, and the discarded usage when known) to see how often this happens.

**New data at rest.** Durable execution checkpoints every step's result into
`dbos.operation_outputs`: each turn's assistant text, every tool call's
arguments, every tool result in full, and the `load` step's pinned agent
fields plus each attached tool's source and `paramsZod`. That is the same
class of data as the `Run`/`Tool` tables — prompt content, tool output, and
anything a tool returned from a secret-bearing call — and it accumulates for
the life of every workflow record, with no retention limit of its own. Give
the `dbos` schema the same encryption-at-rest, access control, backup, and
backup-retention handling as the application schema, and prune completed
workflows periodically: `DBOS.deleteWorkflow(workflowID, deleteChildren?)`
removes one workflow and its step records (irreversible), or delete rows
directly from the schema's tables for a bulk retention job. Prune only
workflows in a finished status — deleting a PENDING record makes its run
unrecoverable, and the reconciler will reap it as `lost`.

**Version pinning across upgrades.** DBOS gates both recovery and dequeue on
`application_version`, which it computes from the registered code unless
`DBOS__APPVERSION` is set. After an SDK bump or any change to the workflow
wrapper, workflows recorded under the old version are never dequeued by the
new process: pin `DBOS__APPVERSION` per deploy, or drain in-flight runs before
upgrading. The executor no longer loops on those runs — `recover()` reports
the run `lost` as soon as it sees a version mismatch, and otherwise gives up
after three adoption attempts. That attempt counter is in memory and per
process, so it resets on restart.

**Rolling back, and rolling forward again.** Rolling back to
`EXECUTOR=in-process` is safe at any time: any DBOS run still in flight is
reconciled to `lost` once its heartbeat times out, because no executor is left
to recover it, and nothing else in the deployment depends on the `dbos`
schema. The return trip is the part to know about: those workflows are still
PENDING in the `dbos` schema, and re-enabling `EXECUTOR=dbos` with the same
executor id re-drives them at launch. (With a random per-process id, nothing
re-drives them: they stay PENDING until pruned.) They no longer re-spend — `executeRun`
short-circuits on any run whose row is already terminal, so a re-driven
workflow whose run was reaped as `lost` does no work and leaves the row
`lost` — but the workflows do wake up and run to completion in DBOS's own
records. Delete them (see pruning above) if you want the rollback to be final.

## Resource and networking limits

| Surface                        | Limit                                            |
| ------------------------------ | ------------------------------------------------ |
| MCP/webhook bodies             | 1 MiB raw bytes                                  |
| MCP tool-call arguments        | 100,000 array elements and object members        |
| Auth bodies                    | 64 KiB raw bytes                                 |
| Request completion / headers   | 15 seconds / 10 seconds                          |
| Sandbox invocation             | 32 MiB heap, 1 MiB stack, 10 seconds (see below) |
| Sandbox fetch                  | 8 MiB encoded and decoded, 5 redirects           |
| Bridge input / output          | 1 MiB / 12 MiB                                   |
| Parser input / console payload | 256 KiB / 16 KiB                                 |
| HTML links extracted           | 1000, with incremental result-byte accounting    |
| Random bytes                   | 65,536 bytes                                     |
| Host calls                     | 256 per invocation, at most 8 pending            |
| Datastore value / keys listed  | 1 MiB / 1000                                     |
| Datastore key / secret name    | 1024 bytes                                       |
| New secret plaintext           | 64 KiB                                           |

Oversized or malformed input fails explicitly. Existing oversized datastore
values/keys and secret ciphertext fail instead of entering Node allocations.
Response limits also apply after decompression. Fetch validates every redirect
and pins the validated DNS result to the connection while retaining Host and
TLS verification. Cross-origin redirects remove credentials, including custom
API-key headers; forwarding a request body across origins is rejected.

Every sandbox invocation, including the one that validates a custom tool's
call arguments against its `paramsZod`, runs in a fresh QuickJS runtime with the
heap, stack, and time limits above. One that hits a limit fails that tool call
only: the model receives a `validation_failed` or sandbox error result and the
run continues. The invocation runs on the thread of the process that hosts the
run (the server, or the run's worker with the native sandbox). Code that keeps
the thread busy is also stopped by the instruction budget, so a long time limit
mostly lets a call wait on slow requests.

For this release only, a custom tool's `paramsZod` is compiled with Zod 4's
built-in Zod 3 API (`zod/v3`) so that existing tools keep working; see
[native capabilities](../help/native-capabilities.md). `zod/v3` does not have
the fix for GHSA-mrhx-c7xc-m3w5: given an array, set, or map larger than its
`.max()`, it still checks every element and records an issue for each bad one.
For a tool's arguments that work stays inside the sandbox limits above, the same
limits that bound the tool's own code. Wardby's own validation uses Zod 4. A
tool whose schema the next release (Zod 4 only) would reject is flagged with a
`warnings` list in `create_tool`, `update_tool`, `dry_run_tool`, `list_tools`
and `get_agent` results (on tools the caller owns) and in one server log line
per tool at startup; a warning names only the tool and the removed Zod 3 methods.

**Custom tool health.** Every 5 minutes the scheduler leader checks custom tools
that are new, changed, or not checked since the server started (up to 20 per
pass). The check is static: it compiles `paramsZod` and derives its JSON Schema,
parses `code` as an async function body without calling it, and checks the
schema compiles with Zod 4. It runs in the same QuickJS sandbox with no host API
(no network, secrets or datastores). The result is a fixed code, never error
text: `tool_params_invalid` (fix the schema), `tool_code_invalid` (fix the
code's syntax), `tool_params_zod3` (rewrite the schema with Zod 4 before the
next release) or `tool_check_failed` (the check hit a sandbox limit). Changing a
tool's `code` or `paramsZod` resets it to unknown until the next pass. The
result appears as `health` (`status`, `checkedAt`, `code`) in `list_tools` and
`get_agent`; a change of status logs one `tool.health` line with the tool id and code. A tool without a
`probe` can still fail at run time: hosts, secrets and remote APIs are not
checked. A tool that declares a `probe` (see
[tools that declare requirements](tool-secrets.md#tools-that-declare-requirements))
is also called once on every pass with the probe's arguments, the declared
secrets, hosts and datastore prefixes and the tool's own time limit, with a
throwaway private datastore. It is Healthy only when the call ends without an
error, without an object result that has an `error` key and without
`ok: false`. A declared secret must resolve the way a consumer gets it: an
org-wide secret for a public or shared tool, the owner's own or an org-wide one
for a private tool. The extra codes are `tool_probe_failed`,
`tool_probe_timeout`, `tool_requirement_secret_missing`,
`tool_requirement_host_invalid` and `tool_probe_args_invalid`. Nothing the call
returns, prints or throws is stored or logged, and secret values are redacted by
exact value. See [custom tool health](../help/tool-health.md).

Every resolved address must be global. A tool's own `allowedHosts` only
narrows egress; it never opens a private, loopback or link-local destination.
Only the operator's `WARDBY_FETCH_ALLOWED_HOSTS` (exact normalized hosts) can,
and a non-wildcard tool must list the host too. Cloud metadata endpoints
(`169.254.169.254`, `169.254.169.252`, `169.254.170.2`, `169.254.170.23`,
`100.100.100.200`, `fd00:ec2::254`, `fd00:ec2::23`, `fd20:ce::254`, their
mapped/NAT64/6to4 IPv6 forms, `metadata.google.internal`, `metadata`) are
always blocked, even if listed.
The network layer cannot back this up for the control plane on GKE, because
Workload Identity needs the metadata server.
Sandbox code can explicitly log secrets it has been given; log size limits do
not provide automatic redaction. Keep tool-authoring privileges restricted.
Public/non-owner tool listings expose only id/name/description/timeoutMs; owners retain
their source and schema. Private agents are indistinguishable from missing IDs.

Cancellation stops bridge delivery, sleep timers, and in-flight network work.
Prisma's query interface does not accept an AbortSignal (still true on Prisma
7's `pg` driver adapter): an already-dispatched database operation may finish
after sandbox cancellation. Its returned data is
bounded before entering Node, but cancellation is not a transaction rollback.
Set a short database statement/lock timeout on the dedicated application role,
bound connection pools and concurrent invocations, and review a cancellable
database adapter or isolated worker if strict immediate termination is required.
Do not claim these per-invocation caps establish a whole-process memory ceiling.

### Tools exposed to MCP clients

A tool its owner exposed with `expose_tool` runs in the process that serves MCP
(`wardby serve` with `MCP_TRANSPORT=http`; in the reference deployments, the
control plane), not in a run. Each `call_exposed_tool` runs the tool once in the
same sandbox, with the same fetch policy and time limit as a run, and with the
secrets and hosts the tool's owner granted on the exposure. Plan for that
process:

- **Network.** It makes the tool's `fetch` calls, so it needs outbound access to
  each exposed tool's hosts. A host that resolves to a private address (for
  example a service inside your cluster) also needs to be in
  `WARDBY_FETCH_ALLOWED_HOSTS` on this process, and your network policy must
  allow that egress. The GKE Autopilot overlay's control-plane policy allows
  HTTPS to public addresses only, so an in-cluster host needs an extra egress
  rule there.
- **Time limit.** `WARDBY_TOOL_MAX_TIMEOUT_MS` (below) applies to these calls
  too, so set it on this process.
- **Load.** Each caller may have at most 4 calls running at once on each
  replica. A call holds a sandbox for up to the tool's time limit, so size the
  process for the tools you expose.
- **Logs.** One `exposed tool call` line per call: the caller, the tool and the
  version of it that ran (`toolVersion`), a fixed outcome, the duration and sizes. It never logs the arguments, the result or
  a secret value.

Exposing a tool doesn't make it read-only: anyone with `use` on it can make it
do whatever its code does with the granted secrets and hosts. See
[Call Wardby tools from your own MCP client](../help/tools-over-mcp.md).

### Public (system) tools and server connections

A public tool keeps its owner, a person or a team, who stays responsible for it
and can change or delete it. Public means an everyone grant at `use`: everyone
can see and attach it, never read its code. An admin makes a tool public with
`make_tool_public` (`agents:admin` with the admin role; `wardby tool
make-public` for the operator), and the owner can make it private again by
revoking that grant, which also detaches it from other owners' agents and drops
its server connections. A tool made by the operator's CLI (`wardby tool
create`) or published before owners were kept has no owner: only the operator
and admins over MCP (`update_tool`, `delete_tool`) change it, until
`wardby grants adopt-ownerless` gives it one. Updating a public tool clears the
capability grants (secrets, hosts) of every attachment and run hook on another
owner's agent, in the same transaction, so changed code never runs with an
owner's secrets that owner didn't re-approve. Restoring an earlier version is
the exception (next section).

An admin can grant a public tool a server connection (`grant_tool_connection`,
`wardby tool grant-connection`). Slack is the only one: a run hook on the tool
can call `slack.post`, which posts with the server's own bot token
(`WARDBY_SLACK_BOT_TOKEN`). The token never enters the sandbox. The grant
limits the channels (a list, `linked`, or `*`); the text is masked by exact
value against the hook agent's secrets before it is posted; at most 20 posts
per delivery; each post is logged with the tool, hook, channel and outcome,
never the text. Agents' own tool calls never get the connection.

**Upgrading:** 0.9.12 adds the `ToolConnectionGrant` table and the nullable
`Tool.publishedById` / `Tool.publishedAt` columns; apply the migration with
`prisma migrate deploy`.

### Tool version history

Every change to a tool's `description`, `paramsZod`, `code`, `timeoutMs`,
`requires` or `probe` is kept as a numbered `ToolVersion` row, written in the
same transaction as the change; the latest 100 are kept per tool.
`list_tool_versions` shows metadata to anyone who can see the tool (the code's
size and the changed fields only to its owner); `get_tool_version` returns
`code` and `paramsZod` only to the tool's owner, the same rule as
`list_tools`. Snapshots are stored raw, as `Tool.code` is.

`restore_tool_version` (whoever may `update_tool` the tool) writes an earlier
version back as a new one. Unlike `update_tool`, it is not refused while the
tool is attached to other owners' agents, and it clears no one's capability
grants, on owned and public tools alike: an agent owner who granted the tool
secrets or hosts also trusts its owner to restore any earlier version of it,
including one from before they attached it. A restored `requires` wider than
what an agent owner accepted is still not granted until they accept it again.
See [Tool version history and rollback](../help/tool-versions.md).

**Upgrading:** 0.12.0 adds the `ToolVersion` table and backfills version 1 for
every existing tool; apply the migration with `prisma migrate deploy`.

### Tool time limits

A tool call has 10 seconds unless the tool sets its own `timeoutMs`
(`create_tool`, `update_tool`, `dry_run_tool`, `wardby tool create|update
--timeout-ms`, or `timeoutMs` in a bundle's `config/tools.json`). The limit
covers the whole call: each `fetch` may run until it, and a timer can't be set
for longer. A call never outlasts its run: stopping the run aborts it, and a
sandboxed run's deadline cuts it off.

| Variable                     | Default  | Meaning                                                                                                                                                                                                                                 |
| ---------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WARDBY_TOOL_MAX_TIMEOUT_MS` | `300000` | The longest `timeoutMs` a tool may set, in milliseconds (at least `10000`). A larger value is refused when the tool is saved. A run uses the lower of the tool's `timeoutMs` and this value, so lowering it also covers existing tools. |

Set it on every process that runs tools or serves the native sandbox gateway:
`wardby serve` (which also runs [tools exposed to MCP clients](#tools-exposed-to-mcp-clients)),
`wardby scheduler` and the gateway. An invalid value stops
start-up. On the native sandbox the gateway gives each of a tool's host calls
its limit plus 20 seconds, never past the run's deadline. A long limit lets one
call hold its run (and a sandboxed run's worker) for longer, so raise the
ceiling only as far as your tools need.

**Upgrading:** the release adds the nullable `Tool.timeoutMs` and
`HostProviderOperation.timeoutMs` columns; apply the migration with
`prisma migrate deploy` as with any upgrade. A sandboxed run passes a tool's
`timeoutMs` to its worker, so update the native worker image together with the
server: an older image refuses the run of an agent that has a tool with
`timeoutMs`. Tools without `timeoutMs` run on either image.

### Run steps

Runs record their steps (tool calls with a status, and what the model said, each
cut to one short line) for `get_run_steps`; see
[Run steps](debugging-agent-runs.md#run-steps). Only the control plane and the
native gateway write them, and only after removing every secret value of the
run's agent and every token-shaped value; a step whose agent secrets can't be
read is not stored. At `summary` tool output is never recorded. At `detail` (the instance and the
agent's owner must both choose it) the end of each tool's output is stored,
redacted as above; a secret that only exists in a file the run read, and that
matches no known shape, can remain. Detail is returned only to the agent's owner,
the run's starter and the stdio operator, never to the admin viewer. Set `WARDBY_RUN_STEPS=off` to
record nothing.

**Claude Code and Codex runs.** The coding proxy holds no secret values, so it
sends step text to the control plane's run-steps listener
(`WARDBY_RUN_STEPS_LISTEN` on `wardby serve`, `POST /internal/run-steps`)
unmasked. Neither side logs, stores or echoes that text or a request body; the
control plane redacts it by exact value (the same path as native runs) before
writing. The proxy sends nothing unless `WARDBY_RUN_STEPS_URL` is set and
`WARDBY_RUN_STEPS` is not `off`. It sends tool output (its last 4 KB) only for a
run at `detail`, and only when its own `WARDBY_RUN_STEPS` is `detail`; the same
listener conditions apply.

The listener is authenticated by the run's capability. The run's worker holds
that capability too (it is the worker's model API key), so it limits a caller to
its own run; it cannot tell the proxy from the worker. The network boundary keeps
workers off the port:

- **Kubernetes:** a NetworkPolicy admits ingress to port 8792 only from the
  proxy's pods, and the listener has its own ClusterIP Service, off any load
  balancer. Admit no worker pod to that port.
- **Docker backend:** the run's isolated network keeps run containers from
  reaching the listener. A proxy container reaches a server on the host at
  `host.docker.internal` (Docker Desktop). On Linux, add
  `extra_hosts: ["host.docker.internal:host-gateway"]` to the proxy's service. A
  `127.0.0.1` bind is unreachable from containers on Linux, and a `0.0.0.0` bind
  exposes the listener to your LAN: bind to the Docker bridge address, or
  firewall the port.

The proxy-to-listener hop is plain `http` on the cluster or host network by default; use `https`, or keep the listener on a trusted network, wherever the path leaves one.

Limits: a run's MCP token is masked only by its token shape. A write that times
out can still land, so a step's status can arrive before or after its step. A
cancelled run can post its last steps until its deadline.

| Variable                  | Read by          | Default | Meaning                                                                                                                    |
| ------------------------- | ---------------- | ------- | -------------------------------------------------------------------------------------------------------------------------- |
| `WARDBY_RUN_STEPS_LISTEN` | `wardby serve`   | unset   | `host:port` or `:port` of the run-steps listener. Unset: none. `wardby serve` is the only process that runs it.            |
| `WARDBY_RUN_STEPS_URL`    | the coding proxy | unset   | The listener's `http(s)` origin, without credentials or path. Unset: coding runs record no steps. Invalid: start-up stops. |

### Remote MCP servers

Owners can register a remote MCP server (Streamable HTTP, HTTPS only) and attach
an allowlisted subset of its tools to a native agent, which then calls them
through Wardby's control plane. `WARDBY_MCP_SERVERS` decides who may register
servers: `owners` (the default), `admins` (only `hosts:admin` holders), or `off`
to disable the feature. An agent can use a server only while its owner owns it or
holds `use` on it through a grant; revoking or lowering that grant detaches it. Secret values for a server are never sent to the model,
stored in run records, or returned by Wardby's MCP tools. See [Remote MCP servers](mcp-servers.md) for the
full guide.

Claude Code and Codex agents can use attached servers too. Their workers reach
the tools only through the coding proxy's `/mcp` route, which forwards to the
native sandbox gateway's `/coding-mcp` route; the proxy never sees a server's URL
or secrets. Codex agents get only tools the server marks `readOnlyHint: true`
(see [Coding worker isolation](coding-worker-isolation.md#remote-mcp-tools)).

| Variable                       | Read by                                                                                                  | Default       | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WARDBY_MCP_SERVERS`           | the server processes and the gateway                                                                     | `owners`      | Who may register remote MCP servers: `owners` (the default: owners may register servers), `admins` (registering, updating and refreshing a server needs `hosts:admin`), or `off` (every MCP-server tool except `detach_mcp_server` and `delete_mcp_server` is refused with a 403 that names this variable, and attached servers' tools are left out of runs). Any other value stops start-up.                                                                                                                 |
| `WARDBY_MCP_MAX_CALLS_PER_RUN` | the native gateway, which counts calls; also checked at start-up by the server processes and the gateway | `100`         | The most remote MCP tool calls one coding run (Claude Code or Codex) may make. Every call to one of the run's MCP tools counts, whatever its outcome; a call past the limit is refused with the [`mcp_call_limit`](../help/errors/mcp-call-limit.md) error, which the agent sees as the tool's result. A positive whole number; any other value stops start-up.                                                                                                                                               |
| `WARDBY_MCP_GATEWAY_URL`       | the coding proxy                                                                                         | unset         | The native sandbox gateway's base URL, for example `http://<gateway host>:<port>`. The proxy's `/mcp` route, which a coding run's worker uses as its MCP server, forwards each request to the gateway's `/coding-mcp` route; the proxy never sees an MCP server's URL or credentials. Unset, coding runs get no MCP tools: `/mcp` answers `503` with [`mcp_unavailable`](../help/errors/mcp-unavailable.md). An `http` or `https` URL without credentials, query or fragment; any other value stops start-up. |
| `WARDBY_MCP_TOKEN`             | the coding worker                                                                                        | set by Wardby | Don't set it. Wardby gives each coding run whose agent has MCP tools its own MCP token in this worker variable. It is valid only for the proxy's `/mcp` route, and only while the run is active and before its deadline; only its hash is stored, and it is never logged. On the Substrate launcher it holds a fixed placeholder; the token itself is injected on the wire.                                                                                                                                   |
| `WARDBY_MCP_TOKEN_HEADER`      | the coding worker                                                                                        | set by Wardby | Don't set it. Set only on the Substrate launcher, for a run with MCP tools: the worker sends its MCP token in this header (`x-wardby-mcp-token`) instead of `Authorization`.                                                                                                                                                                                                                                                                                                                                  |

## Documents, designs and the export renderer

This applies to Wardby 0.10.0 and later; the full behaviour is in
[Documents and designs](documents.md#security).

- **Page policy.** Document pages use a strict Content-Security-Policy with
  scripts only from the same origin or a per-request nonce. A design page also
  allows inline styles (`style-src 'unsafe-inline'`) and `data:` fonts, because
  its editor renders board CSS in `<style>` elements; it never needs
  `unsafe-eval`, and scripts still cannot run in boards. Bundle script tags carry
  Subresource Integrity hashes, and the editor's telemetry is off.
- **Boards.** Every board is sanitised on every write and is only shown in
  `srcdoc` frames with a `sandbox` that never includes `allow-scripts`. There is
  no separate content origin for boards yet.
- **Renderer.** The optional PNG/PDF renderer (`WARDBY_RENDERER_URL`) runs
  Chromium with its own sandbox off, because the container runtime's default
  seccomp profile blocks user namespaces. Isolation rests on gVisor, a non-root
  user, a read-only root filesystem, dropped capabilities, no egress and no
  database or secrets. On local Docker and kind (runc) only the container
  settings apply: keep a local renderer on localhost. It takes 500m CPU and
  2 GiB of memory on Kubernetes.

## Slack workflow notifications

This integration requires Wardby 0.6.0 or later.

Optional Slack workflow notifications add no inbound endpoint: wardby only
ever calls out to Slack's `chat.postMessage`/`chat.update`/`conversations.info`,
and the app manifest requests no event subscriptions or interactivity, so
nothing posted in Slack can start or affect a run. What reaches Slack is
limited to issue keys/titles and their links, pull request numbers and
links, agent names, review verdicts, fix-round numbers, a failed run's
reason (its first line, at most 200 characters), and (only when a link opts
in) the run's spend line — never code, diffs, review bodies, or run output.
Issue titles are posted regardless of Jira issue security, so link a project
only to a channel whose members may see every issue in it. The bot token is a provider credential like any other and never
reaches a sandboxed tool or coding-run worker. See
[Send workflow updates to Slack](slack-notifications.md).

Mention messages (Wardby 0.12.0 or later, only when `WARDBY_SLACK_CLIENT_ID`
and `WARDBY_SLACK_CLIENT_SECRET` are set) add one inbound path:
`/web/account/slack/callback`, where Sign in with Slack returns. It accepts
only a sign-in that the same signed-in member started, checks the ID token's
issuer, audience, nonce, expiry and workspace, and keeps only the Slack user id
and name; Slack's access token is revoked at once and never stored. Sending
adds `conversations.open` (the `im:write` scope) to the calls above. A message
carries the author's name, the document title and link, and at most 200
characters of the comment, run through the secret redactor first.

## Coding runs on Kubernetes

`JOB_LAUNCHER=kubernetes` runs each coding agent in its own pod instead of a
container. The trust model is unchanged — the worker is untrusted, holds no
provider credential, and may reach only the coding proxy — but a cluster
enforces that differently from a Docker host, and two controls exist because a
cluster's configuration cannot be taken on trust.

**The pod is attested before the worker runs.** The pod and NetworkPolicy read
back from the API server are compared field by field against what wardby built.
Any difference fails the launch closed. This is what catches a mutating
admission controller, or anyone with cluster access, weakening a pod's isolation
between creation and start. Only an explicit list of known server defaults is
normalized away; nothing else is tolerated.

**Enforcement is proven, not assumed.** A cluster accepts a NetworkPolicy
whether or not its CNI enforces one, and even where enforcement works it is
programmed seconds after a pod starts. Before releasing the worker, the launcher
connects from inside the pod to a destination that must be blocked and requires
three consecutive refusals. A cluster that does not enforce policy, or has not
yet programmed this pod's rules, never reaches the point of running agent code.
The same check runs at startup against a throwaway canary pod, which also
verifies the pod cannot reach DNS, the internet or the cloud metadata endpoints.

**RBAC.** The control plane needs a namespace Role (`pods`, `pods/exec`,
`pods/log`, `secrets`, `configmaps`, `networkpolicies`, `services`) and a
ClusterRole granting `get` on the single namespace it runs in, because the
preflight's namespace read is cluster-scoped. Workers get a dedicated
ServiceAccount with no permissions and no mounted token. Reference manifests are
in `deploy/kind-coding/manifests/`.

**Sandboxing.** The spec requires gVisor on GKE; the reference `kind` harness
has none, so that configuration is development-only and says so. Set
`KUBERNETES_RUNTIME_CLASS` to the cluster's sandboxed runtime class in
production; the launcher warns loudly when it is unset.

The `eks` platform profile (Amazon EKS with a gVisor node group) also requires
the `gvisor` runtime class. The cluster supplies a RuntimeClass `gvisor`
(handler `runsc`) whose scheduling block targets nodes labelled
`wardby.dev/sandbox=gvisor` and tainted `sandbox=gvisor:NoSchedule`; coding-pod attestation
forgives that node selector and toleration and nothing else. The startup canary
and the native sandbox gate probe the cloud metadata endpoints
`169.254.169.254`, `169.254.170.23` and `fd00:ec2::23` (EKS Pod Identity agent, IPv4 and IPv6) and
`fd00:ec2::254` (EC2 IPv6), all on port 80, and require every one to be unreachable.

The `gke-autopilot` platform profile contains narrow admission allowances
captured from a real cluster and requires the `gvisor` runtime class. A dry-run
capture cannot observe labels added after pod scheduling, so live-run behavior
is pinned separately by tests. Run `wardby coding preflight` against every
target cluster before accepting work; it fails closed when admission or network
behavior differs from the reviewed profile.

Before production deployment, review the
[current Kubernetes limitations](coding-worker-isolation.md#known-limitations).
Per-run record ConfigMaps currently require operator-managed garbage collection,
and the real-cluster suite does not yet cover every Docker containment
scenario.

## Database authentication

By default `DATABASE_URL` carries the database password. On Amazon RDS (or
Aurora) for PostgreSQL, set `DATABASE_AUTH=rds-iam` to authenticate with IAM
database authentication instead: the password is a short-lived token signed with
the workload's AWS credentials (for example EKS Pod Identity), minted when a
connection opens. Any other value is refused with
[`database_auth_invalid`](../help/errors/database-auth-invalid.md).

Under `rds-iam`:

- `DATABASE_URL` must be `postgresql://` (or `postgres://`) with the database
  user and no password, and must contain `sslmode=verify-full` and
  `sslrootcert=<path to the RDS CA bundle>`. The port defaults to 5432.
- The region comes from `DATABASE_AWS_REGION`, else `AWS_REGION`.
- The database user must be granted `rds_iam` and the workload's IAM role must
  allow `rds-db:connect` for it.
- Tokens are valid for 15 minutes and only for opening a connection; Wardby
  reuses one for 10 minutes, and open connections outlive their token.
- It applies to every app connection: the Prisma clients (server, scheduler,
  coding proxy, native gateway), the DBOS system database
  (`DBOS_SYSTEM_DATABASE_URL`, else `DATABASE_URL`, under the same rules) and
  the viewer's LISTEN connection. The DBOS system pool holds up to 10
  connections; count it in the database's connection budget.
- URL parameters that are carried over: `application_name`,
  `fallback_application_name`, `options`, `client_encoding`,
  `statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout`,
  `query_timeout`. `connection_limit` and `pool_timeout` still size and bound
  the pool, `connect_timeout` (seconds) applies to the DBOS pool, and `schema`
  is accepted with no run-time effect, as in password mode. Every other
  parameter is refused by name, including `sslcert`, `sslkey`, `ssl`, `host` and
  `pgbouncer`; the Cloud SQL `sslcert=` advice does not apply to RDS.
- A misconfigured setup fails at process start, for every `wardby` command,
  because the database module is loaded at start.
- `prisma migrate deploy` and `dbos schema` take a URL, not a connection
  config, so they are not covered. Mint a short-lived URL with the helper
  shipped in the migration image and run them within its 15 minutes:

  ```bash
  DATABASE_URL="$(node scripts/rds-iam-url.mjs)" && export DATABASE_URL && npm run prisma:migrate && npm run dbos:migrate
  ```

  The helper reads `DATABASE_URL`, `DATABASE_AWS_REGION`/`AWS_REGION` and the
  ambient AWS credentials, and prints a URL containing a credential: never log
  its output. `wardby quickstart` does not support `rds-iam`.

## Coding package registry

Enabling a coding agent's package allowlist widens the trusted proxy's own
egress, not the worker's: the proxy (the only host any worker can reach) is
additionally permitted to reach `registry.npmjs.org`, `pypi.org`,
`files.pythonhosted.org`, and `api.osv.dev`, through the same pinned HTTPS
fetch used for everything else it calls out to (no private or IP-literal
addresses, and no redirects, except the one signed-URL redirect a configured
Artifactory may answer a download with, which is followed once without the
credential: see [Installing packages in coding runs](coding-packages.md)). The worker's own network reachability is unchanged: it
still reaches only `wardby-proxy:8787`. See
[Installing packages in coding runs](coding-packages.md) for the full model,
including its per-run download limits.

Two of that page's safeguards are worth calling out for an operator: npm
install scripts are disabled only by a configuration default
(`npm_config_ignore_scripts=true`) that the proxy cannot enforce against a
downloaded tarball, so treat it as a documented limit rather than a
guarantee; and the OSV vulnerability audit fails **closed**
(`503 wardby_audit_unavailable`) when OSV can't be reached, unless the
operator explicitly sets `REGISTRY_AUDIT_FAIL_OPEN=true` to allow installs
through unaudited during an OSV outage. For names in a configured private
scope, OSV being unreachable never fails an install (see the private
packages section of `docs/coding-packages.md`). The private registry's
credential (`REGISTRY_UPSTREAM_USERNAME` / `_PASSWORD`) is read only by the
proxy and sent only to the private registry's host; it is never placed in a
worker's or tool runner's environment.

## Native sandbox

A native agent set to `nativeExecutionMode=sandbox` runs its turn loop and user
tools in a single-use container with no credentials, database access, Docker
socket, or network except the native gateway. The gateway is a trusted
component: it holds the LLM credentials and integration settings, so give it
the database and provider settings it needs and nothing else, never the Docker
socket, and do not publish its port outside the Docker host. Only the server,
which launches workers, needs Docker access (or, on Kubernetes, permission to
create pods in the run namespace). See
[Native sandbox](native-sandbox.md).

## Images and dependencies

```sh
docker build -f deploy/Dockerfile --target runtime -t wardby-runtime .
docker build -f deploy/Dockerfile --target migration -t wardby-migration .
```

The runtime runs as uid 1000 and contains the generated Prisma client (compiled
into `dist/generated/prisma`) with `@prisma/client`'s runtime and the `pg`
driver adapter, but no Prisma CLI, `@prisma/config`, `deepmerge-ts` or `mysql2`
(the image build asserts this). Its manifest drops development dependencies and
omits optional peers before installation: `@prisma/client` declares the CLI as
an optional peer. The migration image keeps the full build tree -- the Prisma
CLI and `prisma.config.ts`.

**Development tree (repository, CI, build and migration images).** The Prisma
CLI (a devDependency since the Prisma 7 upgrade) still carries three flagged
packages, all forced to patched versions by `overrides` in `pnpm-workspace.yaml`
(pnpm ignores the `overrides` field of `package.json`):

```yaml
overrides:
  "deepmerge-ts": "8.0.2"
  "effect": "3.22.5"
  "mysql2": "3.24.4"
```

- `deepmerge-ts`: `@prisma/config` 7.10.0 still pins 7.1.5 exactly. The 8.x
  override is safe because `@prisma/config` calls only `deepmerge()`; the 8.0
  breaking changes are two type renames and `deepmergeInto`, which Prisma does
  not call.
- `mysql2` (GHSA-3f6p-5ww8-9rcr, GHSA-rgwj-5xj2-c3m3, high): `prisma` 7.10.0
  pins 3.15.3 exactly; it is used only by Prisma Studio's MySQL executor
  (`createPool` from `mysql2/promise`), never by wardby, which is
  PostgreSQL-only. 3.24.4 is the same major.
- `effect` (GHSA-7589-6fvf-x4pw, high): `@prisma/config` 7.10.0 pins 3.20.0
  exactly and uses it only to load and check `prisma.config.ts`, never at
  runtime. 3.22.5 is the same major. After changing any of these overrides,
  re-run `prisma generate`, `prisma validate`, the `migrate diff` drift check,
  and the migration image's `migrate deploy`.

ESLint and `typescript-eslint` still ask for `minimatch` 10, which is flagged
(GHSA-g3hv-75wg-m249, moderate, fixed in 11.0.1), so `overrides` also forces
`minimatch` to 11.0.4. It is development-only and never reaches a production
image. After changing it, confirm `npm run lint` checks the same files and
still reports problems.

`scripts/security-audit.mjs` carries no exceptions: with the overrides the full
and production audits are clean, and if a lockfile change ever dropped one, the
advisory would reappear and the security job would fail.

Prisma's npm `latest` dist-tag currently points at an 8.0 release candidate, so
pin exact versions (the build hides the CLI's update banner, which recommends
it).

Vitest and esbuild's additional development advisories were remediated by
supported tooling updates.

## Verification and rollout

Install the test browser with `npx playwright install chromium`; on this
machine `SECURITY_BROWSER_CHANNEL=chrome` uses installed Chrome in an isolated
headless profile. Database-backed and browser tests are not release evidence
when skipped. Use a disposable `DATABASE_URL`, then run typecheck, full tests,
contract tests, build, Prisma validation, migration replay/drift/recovery, and
`node scripts/security-audit.mjs`. The CI job runs database tests and archives a dependency tree.
After building, `node --expose-gc scripts/security-allocation-check.mjs` checks
stream abortion, read-ahead, and process-memory growth for an endless response.

Before external rollout, verify proxy TLS/Host normalization, blocked direct
ingress, egress policy, least-privilege encrypted database access, secret-manager
injection, credential-free access logs, and alerts for 401/403/413 responses,
blocked fetches, cleanup failures, and memory pressure. These deployment gates
cannot be established by local source tests alone.
