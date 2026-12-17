# Bring your own identity provider

This guide connects a deployed Wardby control plane to an existing OAuth/OIDC
identity provider for remote MCP access. Wardby calls this **delegating mode**:
your provider authenticates users and issues access tokens; Wardby acts only as
the protected resource that verifies those tokens and enforces their scopes.

Use this mode for a shared HTTPS deployment. Local stdio MCP created by
`wardby quickstart` trusts the local operator and does not use OAuth.

## What Wardby requires

Your provider must issue signed JWT access tokens with:

- `iss` exactly equal to the configured issuer;
- `aud` equal to Wardby's canonical MCP URI;
- a stable, nonblank `sub` identifying the user or workload;
- a future `exp` expiration; and
- Wardby permissions in either the `scope` or `scp` claim.

The signing key must be published at an HTTPS JWKS endpoint reachable from the
Wardby control plane. `email` and `roles` are retained when present, but tool
authorization is based on scopes, not those optional claims.

Wardby does not call the provider's user-info endpoint, exchange authorization
codes, refresh tokens, or administer users in delegating mode. The MCP client
performs the provider's authorization flow and sends the resulting bearer
access token to Wardby.

## 1. Choose the canonical resource

Use the final public HTTPS MCP URL as the resource identifier. For example:

```text
https://wardby.example.com/mcp
```

Use that exact value for all three of these:

- the IdP API, resource, or audience identifier;
- `MCP_CANONICAL_URI`; and
- `AUTH_AUDIENCE`.

Wardby refuses to start when the two environment values are not the same
normalized URL. A trailing slash on a non-root path is significant, so prefer
copying the canonical URI exactly rather than typing it separately in each
system.

## 2. Register Wardby as an API or resource

Create an API, resource server, or equivalent object in the identity provider.
Set its audience or identifier to the canonical URI and configure signed JWT
access tokens for that audience.

Create these scopes in the provider:

| Scope                 | Capability                                                                                                                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents:read`         | Inspect agents, models, runs, memory, and attached resources; read the server version (`get_version`) and your own identity, roles and scopes (`whoami`); report friction and list your own reports (`report_friction`, `list_friction_reports`). |
| `agents:write`        | Create and modify agents, schedules, and sub-agent relationships.                                                                                                                                                                                 |
| `runs:trigger`        | Start agent runs.                                                                                                                                                                                                                                 |
| `tools:write`         | Create, attach, and manage tools.                                                                                                                                                                                                                 |
| `datastore:write`     | Create, attach, query, and modify datastores.                                                                                                                                                                                                     |
| `secrets:write`       | Create, attach, rotate, and remove secret bindings.                                                                                                                                                                                               |
| `webhooks:write`      | Create and manage webhook triggers.                                                                                                                                                                                                               |
| `budget_groups:write` | Create and manage shared budget groups.                                                                                                                                                                                                           |
| `packages:approve`    | Approve coding agents' package allowlists.                                                                                                                                                                                                        |
| `services:manage`     | Create, update and delete coding-run service catalog entries.                                                                                                                                                                                     |
| `agents:admin`        | Reassign agent ownership, BYO worker images, system tools, friction report triage (`update_friction_report`); admins only.                                                                                                                        |
| `memory:write`        | Set and delete agent memory entries.                                                                                                                                                                                                              |
| `admin:view`          | Read every owner's runs through the admin viewer API, and every friction report (`list_friction_reports` with `all: true`); admins and viewers only.                                                                                              |
| `models:admin`        | Add, override, disable and reset model catalog entries.                                                                                                                                                                                           |
| `power:manage`        | Read low-power state and sleep the proxy/gateway now; admins only.                                                                                                                                                                                |
| `hosts:admin`         | Register host providers and approve their tools; admins and host managers only.                                                                                                                                                                   |
| `teams:manage`        | Create, rename and delete teams and edit their members; admins and team managers only.                                                                                                                                                            |
| `documents:read`      | Read and list documents and comment threads, and list share links.                                                                                                                                                                                |
| `documents:write`     | Create documents, publish versions, reply, resolve, share and send to an agent.                                                                                                                                                                   |

MCP clients discover this list from Wardby's protected-resource metadata and
may request every advertised scope. Define all nineteen in the provider even when
policy grants a particular client or user only a subset. Ensure granted scopes
are emitted in the access token's `scope` or `scp` claim; defining them only in
the provider UI is not sufficient.

Wardby also accepts four tier scopes that each cover a group of permissions and
include the tiers below them: `wardby:read` (`agents:read`, `documents:read`),
`wardby:write` (the other non-privileged permissions), `wardby:admin` (the
privileged permissions except `owner:all`) and `wardby:owner` (`owner:all`).
`wardby:viewer` covers `admin:view` only. A token carrying one of the scopes in
the table above is treated as carrying its permission's tier, so a token with
any write scope reaches every write-tier operation its roles and resource access
allow. A scope never grants a privileged permission on its own: the role
requirements still apply, and `owner:all` still needs the `wardby_owner` role.
The tier scopes are accepted but not yet advertised, so keep defining the
scopes in the table above in the provider.

`memory:write` was added after the first ten scopes. When you upgrade an
existing deployment, define it in the provider too. Otherwise, clients that
request every advertised scope may fail with `invalid_scope`.

`services:manage` was added after `memory:write`. When you upgrade an existing
deployment, define it in the provider too, for the same reason.

`admin:view` was added after `services:manage`. When you upgrade an existing
deployment, define it in the provider too and map it like `agents:admin`;
otherwise clients that request every advertised scope fail with `invalid_scope`.

`models:admin` was added after `admin:view`. When you upgrade an existing
deployment, define it in the provider too; otherwise clients that request
every advertised scope fail with `invalid_scope`.

`power:manage` was added after `models:admin`. When you upgrade an existing
deployment, define it in the provider too and map it like `agents:admin`;
otherwise clients that request every advertised scope fail with `invalid_scope`.

`documents:read` and `documents:write` were added after `hosts:admin`. When you upgrade an
existing deployment, define both in the provider too; no Wardby role is needed. Otherwise
clients that request every advertised scope fail with `invalid_scope`. See [documents.md](documents.md).

`hosts:admin` was added after `power:manage`. When you upgrade an existing
deployment, define it in the provider too and map it like `agents:admin`;
otherwise clients that request every advertised scope fail with `invalid_scope`.

`teams:manage` was added after `hosts:admin`. When you upgrade an existing
deployment, define it in the provider too and map it like `agents:admin`;
otherwise clients that request every advertised scope fail with `invalid_scope`.

### Wardby roles

A scope only delegates. `agents:admin`, `packages:approve`, `services:manage`,
`admin:view`, `models:admin`, `power:manage`, `hosts:admin`, `teams:manage` and `owner:all` take effect only for a caller who also holds a Wardby role that grants them:

| Wardby role        | Grants                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin`            | `agents:admin` (`make_owner`, BYO `workerImageRef`, system tools: `make_tool_public`, `grant_tool_connection`; friction triage: `update_friction_report`), `packages:approve`, `services:manage`, `admin:view` (read every owner's runs, see [viewer-api.md](viewer-api.md), and every friction report), `models:admin` (model catalog), `hosts:admin` (host providers), `teams:manage` (teams and their members; only an admin assigns a team's roles) and `power:manage` (`power_status`, `power_sleep`; see [getting-started-gke.md](getting-started-gke.md#low-power-mode)) |
| `wardby_owner`     | Everything `admin` grants, plus `owner:all`: read and write on every owner's agents, runs, tools, budget groups, MCP servers, documents, webhooks, grants, datastores and secret metadata, as if it owned them, including owner-only fields, bindings and run tasks; and `set_secret_org_wide` (org secrets, see [tool-secrets.md](tool-secrets.md#org-secrets)). No tool returns a secret value (see below)                                                                                                                                                                    |
| `package-approver` | `packages:approve` (package allowlist and policy approval)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `service-manager`  | `services:manage` (coding-run service catalog changes)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `model-manager`    | `models:admin` (model catalog changes: `set_model`, `disable_model`, `reset_model`; see [models.md](models.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `host-manager`     | `hosts:admin` (`register_host_provider`, `approve_host_provider_tools`, `test_host_provider`; see [host-providers.md](host-providers.md))                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `team-manager`     | `teams:manage` (`create_team`, `rename_team`, `delete_team`, `add_team_member`, `remove_team_member`; not `set_team_roles`; see [teams.md](teams.md))                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `viewer`           | `admin:view` (read-only admin viewer API: every owner's runs, without the rest of `admin`; see [viewer-api.md](viewer-api.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

`wardby_owner` is the broadest role. A caller holding it with the `owner:all`
scope on the token acts as the owner of every other owner's management
resources, so it can update or delete anyone's agent, read their runs, stop
them, and manage their grants, tools, budget groups, MCP servers, webhooks and
datastores without a grant or `make_owner` first. It also changes owner-only
fields (the coding profile, repository, kind, budget group and run steps
level), attaches its own secrets and datastores to any agent, reads any run's
task, changes an agent's owner with `make_owner`, and holds every privileged
scope without a separate consent. A repository it sets is approved as an
admin's, recorded with it as the approver. No tool ever returns a
secret value, for this role as for any other, and an agent that everyone can
write still cannot have anything bound to it. secret value. Assign it to named people, not broad teams or groups, and define
the `owner:all` scope at your provider the same way as `agents:admin`.

If your provider cannot issue the `owner:all` scope yet, set
`AUTH_OWNER_ALL_ROLE_ONLY=true` on the control plane. A caller whose Wardby
roles include `wardby_owner` then acts as owner-all without the scope on the
token. Unset or `false` keeps the scope required, and any other value stops the
server at startup. While it is on, every client holding that person's token acts
as owner of everything, because the scope no longer limits what a client may
do, so give the role (through a team, with `set_team_roles`, or the provider's
role claim) only to named people, and drop the setting once the provider
defines `owner:all`.

The roles come from a claim in the caller's **access token**, which you map to
Wardby roles:

```dotenv
AUTH_ROLE_CLAIM=groups   # claim name or dotted path
AUTH_ROLE_MAP=wardby-admin=admin,wardby-packages=package-approver,wardby-services=service-manager,wardby-models=model-manager,wardby-hosts=host-manager,wardby-viewers=viewer,wardby-owners=wardby_owner
# Optional: browser sign-in for document pages (OIDC authorization code + PKCE).
WEB_OIDC_CLIENT_ID=your-web-client-id
# WEB_OIDC_CLIENT_SECRET=...  (confidential clients only; omit for a public client)
# WEB_OIDC_SCOPES=openid profile email  (the default)
# WEB_OIDC_SUBJECT_CLAIM=sub  (the default; see below)
```

For browser sign-in, register a web client at the provider with the redirect
URI `https://wardby.example.com/web/callback` (the origin of
`MCP_CANONICAL_URI`), and make sure its ID tokens carry the same `sub` as the
access tokens MCP clients receive, so both sign-ins map to the same Wardby
principal. Some providers cannot do this: their ID token `sub` is always the
provider's own user id (Okta's `00u…`), while the access token's `sub` can be a
username. Then set `WEB_OIDC_SUBJECT_CLAIM` to an ID token claim you add at the
provider carrying the access token's `sub` value. The claim's value must be a
string, and only administrators should be able to change it: whoever can set it
can sign in as that person. A sign-in without a usable value fails with `web_login_failed` and never falls back to `sub`.

Wardby looks up `AUTH_ROLE_CLAIM` in two steps:

1. It first looks for a top-level claim with that exact name. This covers names
   that themselves contain dots or slashes, such as
   `https://wardby.example/roles`.
2. If there is none and the name contains `.`, it follows the name as a dotted
   path through nested objects, such as `realm_access.roles`.

The claim can be a single string or an array of strings. Each value that
`AUTH_ROLE_MAP` lists gives the caller the mapped Wardby role:

- Values the map doesn't list are ignored.
- A missing claim, or one of any other type, gives the caller no roles.
- Matching is exact and **case-sensitive**. `Wardby-Admin` does not match
  `wardby-admin`.
- A space-separated string counts as one value, not a list.
- Whitespace around `AUTH_ROLE_CLAIM`, and around entries in `AUTH_ROLE_MAP`,
  is ignored.

**Map only IdP values that users can't create or assign to themselves.** Anyone
who can put a mapped value into their own token becomes an admin. Avoid group
names in providers that allow self-service groups or user-editable profile
attributes. Prefer application roles, or group IDs that only administrators
manage.

A dotted path splits on every `.`, so it can't address a Keycloak
`resource_access.<client-id>` whose client ID itself contains a dot. Use realm
roles in that case.

Wardby refuses to start if:

- only one of the two variables is set, or
- the map names an unknown Wardby role.

`AUTH_ROLE_CLAIM` and `AUTH_ROLE_MAP` are ignored in self-hosted mode, and
Wardby logs a warning at startup if they are set there.

With neither variable set, no caller has a role and the privileged operations
are refused. The claim is read on every request, from the bearer token validated
for Wardby's issuer and audience. Configure the provider so that only access
tokens carry that audience. Removing someone's group or role takes effect with
their next token.

Provider examples:

- **Okta** (custom authorization server): create five groups, `wardby-admin`,
  `wardby-packages`, `wardby-services`, `wardby-models`, `wardby-hosts` and `wardby-viewers`. Add a `groups` claim
  to the access token, filtered to those groups. Set `AUTH_ROLE_CLAIM=groups` and
  `AUTH_ROLE_MAP=wardby-admin=admin,wardby-packages=package-approver,wardby-services=service-manager,wardby-models=model-manager,wardby-hosts=host-manager,wardby-viewers=viewer`.
  Optionally, add access policy rules so only those groups can obtain
  `agents:admin`, `packages:approve`, `services:manage`, `admin:view`, `models:admin`, `power:manage`, `hosts:admin` and `teams:manage`.
- **FusionAuth:** create six application roles, `admin`,
  `package-approver`, `service-manager`, `model-manager`, `host-manager`, `team-manager`, `viewer` and `wardby_owner`. They appear in the
  access token's top-level `roles` claim. Set `AUTH_ROLE_CLAIM=roles` and
  `AUTH_ROLE_MAP=admin=admin,package-approver=package-approver,service-manager=service-manager,model-manager=model-manager,host-manager=host-manager,viewer=viewer`.
- **Keycloak:** create realm roles such as `wardby-admin`, `wardby-packages`,
  `wardby-services`, `wardby-models`, `wardby-hosts` and `wardby-viewers`. Realm roles appear under
  `realm_access.roles`. Set `AUTH_ROLE_CLAIM=realm_access.roles` and
  `AUTH_ROLE_MAP=wardby-admin=admin,wardby-packages=package-approver,wardby-services=service-manager,wardby-models=model-manager,wardby-hosts=host-manager,wardby-viewers=viewer`.
  For client roles, use `resource_access.<client-id>.roles`. The
  [local Keycloak harness](../deploy/keycloak-test/README.md) sets this up.
- **Auth0:** add the user's roles to the access token as a namespaced custom
  claim from an Action, such as `https://wardby.example/roles`. Set
  `AUTH_ROLE_CLAIM=https://wardby.example/roles` and an `AUTH_ROLE_MAP` naming
  your Auth0 role names.

## 3. Register an MCP client

Most enterprise providers disable anonymous dynamic client registration. In
that case, register the MCP client manually as a **public/native application**:

- require authorization code flow with PKCE S256;
- do not issue or embed a client secret in a desktop client;
- register the client's exact loopback callback URI;
- enable the refresh-token grant and allow the `offline_access` scope, so the
  client receives a refresh token (desktop clients need one to keep a session);
  and
- allow it to request the Wardby audience and scopes.

To let the Wardby mobile app sign in, also register its private-use redirect
URI, `com.wardby.mobile:/oauth` (or your white-label build's redirect, such as
`com.example.app:/oauth`), as an allowed redirect URI on the IdP client that
requests `admin:view`. Wardby needs no setting for this in delegating mode.

For Claude Code, a fixed callback port makes the redirect URI predictable:

```sh
claude mcp add --transport http wardby-mcp https://wardby.example.com/mcp \
  --client-id YOUR_PUBLIC_CLIENT_ID \
  --callback-port 8765
```

Register the callback URI shown by the client for port `8765` in the identity
provider. Other MCP clients need an equivalent way to supply a pre-registered
public client ID. If a client supports only dynamic registration, either enable
that feature with suitable provider-side restrictions or use Wardby's
self-hosted authentication mode.

The Wardby viewer desktop app signs in on a fixed loopback callback,
`http://127.0.0.1:8585/callback`; register that exact URI on its public/native
client. Some providers match a loopback redirect by its exact port rather than
the port-agnostic rule of RFC 8252 §7.3 — for those, this precise port must be
registered, because a port-less or wildcard loopback entry will not match it.

## 4. Configure Wardby

Inject these settings through the deployment's secret/configuration mechanism:

```dotenv
MCP_TRANSPORT=http
MCP_HTTP_BIND=0.0.0.0:8080
MCP_CANONICAL_URI=https://wardby.example.com/mcp

AUTH_PROVIDER=delegating
AUTH_ISSUER=https://identity.example.com/your-tenant/
AUTH_JWKS_URI=https://identity.example.com/your-tenant/.well-known/jwks.json
AUTH_AUDIENCE=https://wardby.example.com/mcp
# Optional: Wardby roles (see "Wardby roles" above).
AUTH_ROLE_CLAIM=groups
AUTH_ROLE_MAP=wardby-admin=admin,wardby-packages=package-approver,wardby-services=service-manager,wardby-models=model-manager,wardby-hosts=host-manager,wardby-viewers=viewer
# Optional: browser sign-in for document pages (OIDC authorization code + PKCE).
WEB_OIDC_CLIENT_ID=your-web-client-id
# WEB_OIDC_CLIENT_SECRET=...  (confidential clients only; omit for a public client)
# WEB_OIDC_SCOPES=openid profile email  (the default)
# WEB_OIDC_SUBJECT_CLAIM=sub  (the default; see below)
```

For browser sign-in, register a web client at the provider with the redirect
URI `https://wardby.example.com/web/callback` (the origin of
`MCP_CANONICAL_URI`), and make sure its ID tokens carry the same `sub` as the
access tokens MCP clients receive, so both sign-ins map to the same Wardby
principal. Some providers cannot do this: their ID token `sub` is always the
provider's own user id (Okta's `00u…`), while the access token's `sub` can be a
username. Then set `WEB_OIDC_SUBJECT_CLAIM` to an ID token claim you add at the
provider carrying the access token's `sub` value. The claim's value must be a
string, and only administrators should be able to change it: whoever can set it
can sign in as that person. A sign-in without a usable value fails with `web_login_failed` and never falls back to `sub`.

Copy `AUTH_ISSUER` exactly from the token's `iss` claim or the provider's
metadata. Copy `AUTH_JWKS_URI` from the provider's metadata rather than
guessing its path. Keep the application port private behind the TLS-terminating
proxy or load balancer; only the public HTTPS hostname should be reachable by
MCP clients.

`AUTH_SIGNING_KEY`, `AUTH_CREDENTIAL_HASH_KEY`, local login keys, and
`wardby auth user` commands belong to self-hosted mode and are not used here.
`SECRET_APP_KEY` remains required because it encrypts Wardby's stored
application secrets.

For the portable container deployment, place these values in the protected
production environment described by
[the production boundary](../deploy/production/README.md). The GKE deployment
helper uses self-hosted authentication by default; replace the control-plane
secret's auth settings with the delegated values, including `AUTH_ROLE_CLAIM`
and `AUTH_ROLE_MAP`, before rollout, and preserve
that customization in your deployment automation so a later `up.sh` does not
restore self-hosted mode.

## 5. Verify discovery

After deploying, request Wardby's protected-resource metadata:

```sh
curl --fail --silent --show-error \
  https://wardby.example.com/.well-known/oauth-protected-resource/mcp | jq
```

Confirm that:

- `resource` is the canonical MCP URI;
- `authorization_servers` contains the external issuer; and
- `scopes_supported` contains all nineteen Wardby scopes.

An unauthenticated MCP request must return `401` with a `WWW-Authenticate`
challenge pointing back to that metadata document.

## 6. Verify a provider token

Obtain an access token through the registered MCP client or your provider's
approved test flow. Inspect its claims locally; do not paste a production token
into a third-party JWT debugger:

```sh
TOKEN='REPLACE_WITH_SHORT_LIVED_TEST_TOKEN' node -e '
const token = process.env.TOKEN;
const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url"));
console.log(JSON.stringify({
  iss: payload.iss,
  aud: payload.aud,
  sub: payload.sub,
  exp: payload.exp,
  scope: payload.scope ?? payload.scp
}, null, 2));
'
```

Check that the issuer and audience match the configured values and that the
token carries the scopes needed by the requested Wardby operation. Then connect
the MCP client and list agents. Wardby creates a local `Principal` for the
validated `sub` on first use; users remain managed entirely in the external
provider.

## 7. Rehearse locally with Keycloak

Before changing a production provider, exercise the complete delegated flow
with the repository's disposable Keycloak harness:

```sh
docker compose -f deploy/keycloak-test/docker-compose.yml up -d
./deploy/keycloak-test/setup-realm.sh
```

The script recreates a local realm, API audience, all Wardby scopes, a machine
client, and a public PKCE client, then prints the exact environment and Claude
Code command to use. It uses development HTTP and hardcoded credentials; never
expose it or reuse it for production. See
[the harness documentation](../deploy/keycloak-test/README.md) for the full
test procedure and cleanup.

## Troubleshooting

| Symptom                                       | Most likely cause                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------ |
| Authorization fails with `invalid_scope`      | One or more advertised Wardby scopes do not exist in the provider.                   |
| Wardby returns `401 Invalid token`            | Wrong issuer/audience, expired token, missing `sub`, unknown key, or bad signature.  |
| Wardby returns `403 insufficient_scope`       | The token is valid but `scope`/`scp` lacks the operation's required permission.      |
| Client registration returns `403`             | Anonymous dynamic registration is disabled; pre-register a public client.            |
| Browser flow rejects the redirect             | The provider's registered loopback callback does not exactly match the client.       |
| Mobile sign-in fails with a redirect error    | The IdP client doesn't list the mobile redirect URI.                                 |
| Wardby cannot validate any newly issued token | The control plane cannot reach the JWKS URI, or provider key rotation is incomplete. |
| One person appears as multiple principals     | The provider is emitting different or pairwise `sub` values for different clients.   |
| Document pages show `document_not_found`      | The browser sign-in's `sub` differs from MCP's; set `WEB_OIDC_SUBJECT_CLAIM`.        |

Keep JWKS access on the deployment egress allowlist, use short-lived access
tokens, map Wardby roles only to trusted administrators, and monitor
authentication failures without logging bearer tokens. Review the broader
[security deployment guide](security-deployment.md) before production use.
