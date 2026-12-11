# Secrets and tools

> **Brokered secrets require Wardby 0.6.0 or later.** The readable-secret
> guidance applies to earlier releases.

A native agent's tools can use secrets such as API keys. This guide covers how
secrets reach tools, the difference between readable and brokered secrets, and
how to make a secret brokered so a tool can send it to hosts you choose without
ever reading its value.

## Secrets and tools

1. **Create** the secret with `create_secret`. Omit `value` to enter it through a
   one-time browser link instead of passing it as a plaintext argument. Secrets
   are encrypted at rest and never returned by any MCP tool; `list_secrets`
   returns names, metadata, and any broker config only.
2. **Attach** it to an agent with `attach_secret`. You can attach under an alias
   with `alias`; the alias is the name tools use.
3. **Grant it to a tool** by listing its name in the `allowedSecrets` of the
   tool's attachment (`attach_tool`). A tool can use only the secrets its own
   attachment lists.
4. A tool reads a readable secret with `await secrets.get("NAME")`.

Only the agent's owner can bind secrets and grant them to tools. A binding
resolves only while the secret's owner is the agent's current owner.

A tool that declares its requirements (next section) replaces steps 2 and 3 with
one `attach_tool` call.

## Tools that declare requirements

A tool's owner can declare what it needs, so a tool and its secrets travel as one
package and consumers do not work out secrets, hosts or datastores themselves.
Pass these to `create_tool` or `update_tool` (`null` clears either):

- `requires`: `{ "secrets": ["YOUR_API_KEY"], "hosts": ["api.example.com"],
"datastorePrefixes": ["your-tool/"] }`. Each list is optional and holds at most
  20 entries. Hosts are bare hostnames: `*`, patterns, schemes, ports and paths
  are refused, so a declaration cannot open the fetch allowlist. Datastore
  prefixes apply to the agent's private datastore; shared datastores cannot be
  declared.
- `probe`: `{ "args": { ... } }`, the arguments of one read-only call of the
  tool's own code (for example `{ "action": "version" }`). They must satisfy the
  tool's `paramsZod`. See [custom tool health](../help/tool-health.md).

A declaration is a request and grants nothing by itself. The agent's owner
accepts it with `attach_tool { agentId, toolId, acceptRequirements: true }`, with
no other argument. That grants exactly the declared secrets, hosts and datastore
prefixes to the attachment, binds the declared secrets to the agent, and lists
what was granted in the result's `granted`. Only the agent's owner can do this;
anyone else gets the same 403 as for any capability field, and an agent that
everyone can write is refused.

- Each declared secret must be the owner's own or an
  [org-wide secret](#org-secrets); if any is neither, the call fails with 409
  naming each missing secret and attaches nothing. Prefer a brokered org-wide
  secret: the tool then sends it with `fetch(url, { secrets: [name] })` and the
  consumer never holds or sees the value.
- The grant follows the declaration, evaluated on every run. Rotating a secret's
  value, or the tool's owner updating its code while keeping `requires`, needs no
  action. If `requires` is widened, only what the owner already accepted is
  granted until the owner runs `attach_tool` with `acceptRequirements` again. If
  it is narrowed, the removed items stop at once. When the agent changes owner,
  the new owner accepts again.
- Capability fields you pass explicitly (`allowedSecrets`, `allowedHosts`, ...)
  keep working beside it. Lowering a tool's sharing grant to `read` detaches it
  from the agents that can no longer use it, and the acceptance goes with the
  attachment. Detaching does not unbind the secrets.

### Changing a secret's value

To change a value, for example after pasting the wrong token, call
`create_secret` again with the same name. Pass the new `value`, or omit it to get
a new browser link. The secret keeps its id, its attachments, and its broker
config, unless you pass a new `broker` in the same call.

From 0.10.2 you can re-enter a value straight away. Each browser link is answered
once: the `create_secret` call that reports a submitted value is the last one to
return it, and the next call with that name returns a new link. Before 0.10.2 the
same name returned the earlier result for 10 minutes.

A browser link is refused with
[`secret_link_superseded`](../help/errors/secret-link-superseded.md) when it
was created before a later value was submitted for that name, or before the
secret was deleted. An older form left open in a tab cannot overwrite a newer
value or bring back a deleted secret. Submitting the same link again answers
with what it did the first time and writes nothing.

## Readable vs brokered

A **readable** secret (the default) hands its value to tool code. Any tool that
is granted it can read the value and send it anywhere the tool is allowed to
fetch. That includes a tool with untrusted code, and a tool that a
prompt-injected agent talks into sending the value somewhere unintended.

A **brokered** secret never reaches tool code. The owner fixes where the value
may be sent (exact hosts, optional path prefixes) and how it is placed in the
request. The tool names the secret in a `fetch` call and the Wardby host adds
the value to the outgoing request itself. Reading a brokered secret with
`secrets.get` fails with [`secret_brokered`](../help/errors/secret-brokered.md).

Brokering guarantees the value is only ever sent to the destinations in the
broker config, and is scrubbed from what the tool receives back. It does not
stop a tool from misusing the access that the sent request itself grants; see
[Limits and choosing destinations](#limits-and-choosing-destinations).

## Org secrets

A secret belongs to one owner, and only that owner's agents can use it. An
**org secret** is the exception: a wardby owner (a caller holding the
`owner:all` scope with the `wardby_owner` role) makes one existing secret
usable by every owner's agents, so a shared credential is stored once.

- `set_secret_org_wide { id, orgWide: true }` opens it;
  `set_secret_org_wide { id, orgWide: false }` makes it private again. An
  `admin` is refused with a 403, even with the `owner:all` scope.
- Any owner attaches it to their own agents by name with `attach_secret`, and
  names it in an MCP server's `secretNames` (it must be brokered to the
  server's host). Tools send it with `fetch` or, if it is readable, read it with
  `secrets.get`. Its value is redacted from run output for every agent it
  reaches.
- Other owners see only `{ name, orgWide: true }` in `list_secrets`. Only its
  owner changes its value or broker config.
- **Name rule:** an owner's own secret of a name wins over the org secret of
  that name. There is at most one org secret per name
  ([`org_secret_name_taken`](../help/errors/org-secret-name-taken.md)).
- Opening is refused for a secret a host provider uses, and for a secret with no
  owner.
- Making it private again detaches it from every agent not owned by its owner,
  in the same change. Other owners' MCP servers naming it then fail with "not
  found".
- An org secret cannot be deleted
  ([`secret_org_wide`](../help/errors/secret-org-wide.md)); make it private
  first.

A readable org secret can be read by any owner's tool code that binds it, so
`set_secret_org_wide` returns a warning for one. Broker org secrets whenever the
tools only send them to an API. See the help article
[Org secrets](../help/org-secrets.md).

To move a private secret to a team, so agents that use it can move there with `make_owner`, use `transfer_resource`
([Teams](teams.md#moving-resources-to-a-team)).

## Making a secret brokered

There are three ways to set a broker config:

- **At creation**: `create_secret { name, broker }`, with or without `value`.
- **In the browser form**: the value-entry link shows a "Brokered
  (recommended)" checkbox with the config fields. The form warns that an
  unbrokered secret can be read and sent anywhere its tools can fetch, and that
  brokered secrets only work with tools that use `fetch(url, { secrets })`.
- **On an existing secret**: `set_secret_broker { name, broker }`.

The config has these fields. Unknown fields are rejected.

| Field          | Required | Meaning                                                                                                                                                           |
| -------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hosts`        | yes      | 1 to 20 exact hostnames, for example `api.example.com`. No scheme, port, wildcard, or IP address (including short forms such as `127.1` or `0x7f.0.0.1`).         |
| `pathPrefixes` | no       | Up to 20 paths that each start with `/`, with no `?`, `#`, backslash, control character, `%2F`, or `%5C`. When set, the request path must start with one of them. |
| `placement`    | yes      | How the value is added to the request: `header`, `query`, `body`, `basic`, or `aws-sigv4`. See [Placements](#placements).                                         |

A config that fails validation is refused with
[`secret_broker_config_invalid`](../help/errors/secret-broker-config-invalid.md).
Setting a config also checks the stored value against it, so a value that
cannot be brokered is refused with
[`secret_broker_value_invalid`](../help/errors/secret-broker-value-invalid.md).
Every change is audited.

Updating a config with `set_secret_broker` returns the config before and after
and, when an attached tool still reads the secret with `secrets.get`, a
`warnings` list. `attach_tool` returns the same kind of warning when you grant a
brokered secret to a tool whose code calls `secrets.get`. The warnings are a
best-effort text scan and never block the call.

**The tool attachment's `allowedHosts` must also include the host.** The tool's
normal fetch policy still applies on top of the broker: a brokered request to a
host the attachment does not list is refused like any other fetch.

## OAuth secrets

Some services, such as a hosted MCP server, only offer OAuth sign-in and give
you no API key to paste. An **OAuth secret** connects one of them once, as a
shared service identity: you sign in as a dedicated service user, and Wardby
keeps the resulting access token (and refresh token) as a brokered secret.
Agents then use the service as that user, so create or pick a service account
whose permissions are what you want every agent using the secret to have.

### Connect

1. Call `create_secret { name, oauth: { resource, scope?, clientId? } }`.
   `resource` is the service's URL, for example `https://mcp.example.com/mcp`
   (https only). Do not also pass `value` or `broker`; Wardby sets the broker
   itself: the access token as `Authorization: Bearer {value}` to the
   resource's host only.
2. The call returns `status: "pending"` and a `url`. Open it in your browser
   and sign in as the service user.
3. The page shows a confirmation code. Call
   `create_secret { name, confirmationCode }` with the same name. The result is
   `{ name, kind: "oauth", status: "connected", expiresAt }`. The code is checked against the
   same owner who started the sign-in, and has a limited number of attempts;
   when they run out or the request expired, start again from step 1.

Connecting needs Wardby's HTTP transport, because the provider sends the
browser back to `https://<your-wardby-host>/oauth/callback` (the host of
`MCP_CANONICAL_URI`). Over stdio the call is refused.

Provider requirements:

- The service publishes OAuth metadata in one of two shapes. Otherwise the
  call fails with
  [`secret_oauth_discovery_failed`](../help/errors/secret-oauth-discovery-failed.md),
  whose article lists every URL Wardby tries.
  - Protected-resource metadata (RFC 9728), from the service's `401`
    challenge or its `/.well-known/oauth-protected-resource` path, naming an
    authorization server whose metadata supports PKCE `S256`.
  - With no protected-resource metadata at all (the MCP authorization spec of
    2025-03-26, used for example by Atlassian's hosted MCP server):
    authorization-server metadata at the resource's own origin, whose `issuer`
    is exactly that origin, with PKCE `S256`. `list_secrets` shows such a
    secret's `oauth.discovery` as `"legacy-origin"`, and the connect's audit
    entry records `oauthDiscovery: "legacy-origin"`. Nothing in this shape
    binds the token to the resource, so only the resource's own origin is
    trusted as its authorization server. Default endpoint paths are never
    guessed.
- Wardby registers itself with the provider (dynamic client registration). If
  the provider does not offer that, register a client yourself with the redirect
  URI `https://<your-wardby-host>/oauth/callback` and pass its id as
  `oauth.clientId`; without it the call fails with
  [`secret_oauth_client_id_required`](../help/errors/secret-oauth-client-id-required.md).
  From 0.9.12, a provider that refuses the registration fails with
  [`secret_oauth_registration_failed`](../help/errors/secret-oauth-registration-failed.md),
  which names the provider's error code and the HTTP status (its description goes
  only to the operator log).
- `oauth.resource` must be an `https` URL with a host name (not an IP address); otherwise the call fails with
  [`secret_oauth_resource_invalid`](../help/errors/secret-oauth-resource-invalid.md). A secret name, scope or
  client id over its length limit fails with
  [`secret_oauth_input_too_long`](../help/errors/secret-oauth-input-too-long.md).
- If the provider sends the browser back with an `iss` (issuer) that differs from the provider's own issuer,
  the sign-in is refused ("The sign-in came back from a different issuer."); start again from step 1.
- Send `confirmationCode` on its own with the name; combining it with `value`, `broker` or `oauth` is refused.
- `oauth.scope` asks for specific scopes. Omit it to use what the provider
  grants by default; pick the narrowest scope that does the job, since the
  signed-in user's access is what every agent gets.
- Wardby's requests to the provider send `User-Agent: wardby/<version>`.

### Providers that accept only loopback callbacks

From 0.9.12. Some providers accept dynamic client registration only for loopback
redirect addresses (`127.0.0.1` or `localhost`), their own app, or a few known
connectors, so the default flow's `https://<your-wardby-host>/oauth/callback`
is refused. BrowserStack's hosted MCP server is an example. You need this flow
when connecting fails with
[`secret_oauth_registration_failed`](../help/errors/secret-oauth-registration-failed.md)
and `invalid_redirect_uri`; on the default flow that message says the provider may
accept only loopback callbacks.

1. Call `create_secret { name, oauth: { resource, scope?, clientId?, callback: "loopback" } }`.
   It works over HTTP and stdio. It returns `status: "pending"`, a `command`
   (`npx @wardby/cli@latest secret connect -`), a `link` and an `expiresAt`. Do
   not also pass `value`, `broker` or `confirmationCode`. For BrowserStack:

   ```json
   {
     "name": "BROWSERSTACK",
     "oauth": { "resource": "https://mcp.browserstack.com/mcp", "callback": "loopback" }
   }
   ```

2. On your own computer, run the `command` in a terminal and paste the `link` when it
   asks "Paste the connect link:". The CLI listens on a random port on
   `127.0.0.1`, opens your browser to the provider (add `--no-browser` to have it
   print the address instead), and catches the redirect. Sign in as the service
   user. The CLI then prints `Confirmation code: XXXX-XXXX` and the exact
   `create_secret` call to make.
3. Call `create_secret { name, confirmationCode }` with the same name, as for the
   default flow.

What the CLI needs:

- Node.js 24 or later (for `npx`), and a browser on the same machine, because the
  provider sends the browser to `127.0.0.1` on that machine. With no browser
  there, use `--no-browser` and open the printed address on the same machine, or
  forward the port (for example `ssh -L <port>:127.0.0.1:<port> <host>`; the CLI's
  listener binds `127.0.0.1` only), or use another sign-in method.
- Network access to your Wardby server at its canonical URL
  (`MCP_CANONICAL_URI`; over stdio, the local address the stdio server opens).
  The server must be reachable from that machine; the CLI refuses a link that
  points at a plain `http` address unless it is `127.0.0.1`, `localhost` or `[::1]`.
- Nothing else of Wardby's: the CLI needs no database or credentials.

If a reverse proxy, load balancer or WAF sits in front of Wardby, it must pass
`POST /oauth/loopback/start` and `POST /oauth/loopback/complete` to Wardby, the same
as `/oauth/callback`.

Security:

- The `link` is a credential for 10 minutes. It names one owner, one secret name
  and one resource. Do not share it, post it or commit it; the CLI takes it from
  standard input so it stays out of shell history and the process list.
- The link alone cannot finish the connection. Only the owner named in the link
  can redeem the confirmation code, so someone who gets the code or the link
  cannot connect a secret for you. A link can start a few sign-ins (at most 5
  waiting at once for your account); an unused sign-in expires after 10 minutes.
- The CLI never prints the authorization code, state or link. The address it
  prints with `--no-browser` contains the sign-in state; do not share it.
- A sign-in started by the loopback flow cannot be finished through the web
  callback page, and the reverse.
- If the provider refuses even a `127.0.0.1` callback
  (`invalid_redirect_uri` on this flow), register a client with the provider yourself
  and pass it as `oauth.clientId`; it must allow `http://127.0.0.1:<any port>/callback`.

### Refresh, reconnect, disconnect

- **Refresh is automatic.** Wardby refreshes the access token when the secret is
  used within 60 seconds of its expiry or after it has expired (there is no background
  refresher), and once more, with a single retry of the request, when a
  brokered request to the service gets a 401. Refresh tokens that rotate are
  stored as they change. Uses of one secret that need a refresh at the same time
  on one Wardby server share a single refresh (from 0.9.12). A call that is
  stopped (its run stopped, or its MCP call timed out) stops waiting for the
  refresh at once: a tool's brokered `fetch` fails with
  [`secret_oauth_refresh_unavailable`](../help/errors/secret-oauth-refresh-unavailable.md),
  and an MCP tool call stopped while its secrets load fails with
  [`mcp_call_timeout`](../help/errors/mcp-call-timeout.md) ("The call was
  stopped."). A refresh no call still waits for is cancelled if it has not yet contacted the
  provider, leaving the secret unchanged, and the log records the reason
  `aborted`. A refresh already sent to the provider still completes and is
  saved, even if every call waiting for it was stopped.
- **When it cannot refresh.** If the provider refuses the grant or the client
  (`invalid_grant`, `invalid_client`), the token is past its expiry with no
  refresh token (`expired`), or (from 0.9.12) the service refuses the token
  before its expiry with an attributable 401 and there is no refresh token
  (`rejected`), the secret becomes `reauth_required` and uses of it fail with
  [`secret_reauth_required`](../help/errors/secret-reauth-required.md). A 401 is
  attributable only when the request carried that one OAuth secret and the
  response has `WWW-Authenticate: Bearer` with `error="invalid_token"`
  (RFC 6750). Any other 401 changes no secret with no refresh token: the request
  is not retried and the call gets the 401 back. A secret with a refresh token
  is still refreshed once, and the request retried once, on any 401.
  A provider that is only unreachable or answers badly leaves the secret as it
  was; see [`secret_oauth_refresh_unavailable`](../help/errors/secret-oauth-refresh-unavailable.md)
  and [`secret_oauth_refresh_failed`](../help/errors/secret-oauth-refresh-failed.md).
  If the provider issued new tokens but Wardby could not store them, the log
  records the reason `rotated_unsaved`: a provider that rotates refresh tokens
  may then refuse the stored one, and the secret will need connecting again.
- **Reconnect** by running the connect steps again under the **same name**. The
  secret is updated in place, so attachments and MCP servers that use it keep
  working.
- **Disconnect** with `delete_secret`. Wardby first revokes the tokens at the
  provider when it has a revocation endpoint (best effort: a failure does not
  stop the delete), and the disconnect is audited. A secret still used by an MCP
  server or host provider is not deleted until you update or delete them.
- `list_secrets` shows `kind: "oauth"` and an `oauth` object with the
  `resource`, `status` (`connected` or `reauth_required`), `expiresAt`,
  `connectedAt`, when reconnecting is needed `reauthReason`, and
  `discovery: "legacy-origin"` for a secret connected through origin
  authorization-server metadata. It never shows token values.

### Rules

- Token values are never readable: `secrets.get` fails as for any brokered
  secret, and they are scrubbed from responses and console output.
- The value and broker of an OAuth secret cannot be set by hand. `set_secret_broker` and
  similar changes are refused with
  [`secret_oauth_managed`](../help/errors/secret-oauth-managed.md); connect
  again instead.
- A name already used by an ordinary secret is refused with
  [`secret_oauth_name_taken`](../help/errors/secret-oauth-name-taken.md).
- Everyone an MCP server (or agent) is shared with uses the same service
  identity, with the owner's credentials: share it as carefully as the access
  of the signed-in user. If the owner's OAuth secret needs reconnecting (or its
  credentials otherwise can't be used), a user the server is shared with sees only
  "The MCP server's credentials can't be used; ask its owner to check it." They
  never see the owner's secret name or `secret_reauth_required`; only the owner
  sees the specific error and can reconnect. When the refresh only failed for
  now (the provider could not be reached, or another request held the secret
  too long), they see "The MCP server's credentials could not be refreshed just
  now; try again shortly." instead.

To use an OAuth secret with a remote MCP server, see
[OAuth-only servers](mcp-servers.md#oauth-only-servers).

## Placements

Each placement is one example config. Replace the host with your service's.

**Header.** `format` must contain `{value}` exactly once and no line breaks.
Header names such as `Host`, `Content-Length`, and `Transfer-Encoding` cannot be
used.

```json
{
  "hosts": ["api.example.com"],
  "pathPrefixes": ["/v1/"],
  "placement": { "kind": "header", "name": "Authorization", "format": "Bearer {value}" }
}
```

**Query parameter.**

```json
{
  "hosts": ["api.example.com"],
  "placement": { "kind": "query", "name": "api_key" }
}
```

**Body field.** The tool's request must have a body that is a JSON object with a
JSON `content-type` (`application/json` or `+json`), or a form body with
`application/x-www-form-urlencoded`. The host adds the field to it.

```json
{
  "hosts": ["api.example.com"],
  "placement": { "kind": "body", "field": "token" }
}
```

**HTTP Basic auth.** For APIs that take `Authorization: Basic
base64(username:token)`, such as Jira Cloud and Confluence (email and API
token), Bitbucket, Zendesk, Twilio and Artifactory. The secret's value is only
the token or password: the host joins `username:value`, base64-encodes its
UTF-8 bytes, and sets the `Authorization` header. Don't encode the value
yourself and don't add the username to it; rotating the token then only needs a
new value.

```json
{
  "hosts": ["your-site.atlassian.net"],
  "pathPrefixes": ["/rest/api/"],
  "placement": { "kind": "basic", "username": "user@example.com" }
}
```

The `username` is configuration, not a secret: it is stored in the broker config
and shown wherever the config is. Per RFC 7617 it can't contain `:` or control
characters, and it is at most 256 characters. It may be empty for a service that
reads only the password. A request that already sets `Authorization`, or names
another secret that places `Authorization`, is refused with
[`secret_broker_conflict`](../help/errors/secret-broker-conflict.md). The value,
the joined `username:value`, and its base64, unpadded base64 and base64url forms
are all scrubbed from responses, so an API that echoes the header does not leak
it.

Existing `header` placements with `format: "Basic {value}"` and a pre-encoded
value keep working. To move one to `basic`, set the new config and store the raw
token as the value.

**AWS SigV4.** The host signs the request with AWS's signer, so the tool gets an
authorized call without ever holding the keys. The secret's value must be JSON:

```json
{ "accessKeyId": "AKIA...", "secretAccessKey": "...", "sessionToken": "..." }
```

`sessionToken` is optional. The config names the region and service:

```json
{
  "hosts": ["my-bucket.s3.us-east-1.amazonaws.com"],
  "placement": { "kind": "aws-sigv4", "region": "us-east-1", "service": "s3" }
}
```

For `s3` the signer adds a payload checksum and does not double-encode the path;
other services use standard SigV4 path encoding. A request must not already set
`authorization`, `x-amz-date`, `x-amz-security-token`, or
`x-amz-content-sha256`. Give the secret an IAM identity with only the
permissions the tool needs, because the tool can make any call that identity is
allowed to.

## Using a brokered secret in a tool

Name the secret in the `secrets` option of `fetch`. The name is the one the tool
attachment grants in `allowedSecrets`.

```js
const response = await fetch("https://api.example.com/v1/items", {
  method: "GET",
  secrets: ["EXAMPLE_API_KEY"],
});
return await response.json();
```

A request can name up to 8 brokered secrets. Naming a secret that is readable,
or that the tool is not granted, fails with
[`secret_not_brokered`](../help/errors/secret-not-brokered.md).
`secrets.get("EXAMPLE_API_KEY")` on a brokered secret throws
[`secret_brokered`](../help/errors/secret-brokered.md), so update tools that read
the value to use `fetch` instead.

A host provider's credentials must be brokered secrets, placed in a header
(`header` or `basic`) or query parameter. See [host-providers.md](host-providers.md).

### Tools on Claude Code coding agents

A tool attached to a Claude Code coding agent runs in the native gateway, not in the coding worker,
so a brokered secret works there exactly as in a native run: the tool names it in `fetch`, and the
value never reaches the tool, the worker or the model. Before the result goes back to the worker,
the gateway removes every value of the secrets the attachment grants (readable and brokered) from
it. See [Native tools on Claude Code agents](mcp-servers.md#native-tools-on-claude-code-agents).

### Tools exposed to MCP clients

A tool's owner can expose it to people's own MCP clients with `expose_tool`, granting it secret
names (their own or org-wide) and hosts once, on the exposure. People with `use` on the tool then
call it with `call_exposed_tool`, and it runs in the Wardby server's sandbox. A brokered secret
works as in a run: the tool names it in `fetch`, and the value never reaches the tool, the caller
or their assistant. Before the result goes back, Wardby removes every value of the granted secrets
(readable and brokered) from it. Instead of listing secrets and hosts by hand, the owner can pass
`acceptRequirements: true` to grant what the tool declares in `requires` (secrets and hosts; an exposed tool has no
datastore), with the same rules as on `attach_tool`. The grants stop working if
the tool changes owner, until the new owner exposes it again. See [Call Wardby tools from your own MCP client](../help/tools-over-mcp.md).

## What the host enforces

- **https only**, to the default port. Any other scheme or port is refused with
  [`secret_broker_destination_denied`](../help/errors/secret-broker-destination-denied.md).
- **Exact hosts and path prefixes.** Every secret in the request must allow the
  request's host and, when it sets `pathPrefixes`, its path. A secret with
  `pathPrefixes` is also refused for a path containing an encoded slash or
  backslash (`%2F`, `%5C`), which a server could decode into a separator.
- **No redirects.** A 3xx response is returned to the tool as is. Following it
  is a new request that is checked against the broker config again.
- **No overrides.** If the tool already sets the header, query parameter, or body
  field that a broker places, or two secrets place the same spot, or a request
  names more than one SigV4 secret, the call fails with
  [`secret_broker_conflict`](../help/errors/secret-broker-conflict.md).
  Body placement on an unsuitable body fails with
  [`secret_broker_body_invalid`](../help/errors/secret-broker-body-invalid.md).
- **Response scrubbing.** The value is replaced with `[REDACTED]` in the response
  body, headers, status text, and final URL, including its base64, URL-safe
  base64, and percent-encoded forms.
  For SigV4 the secret access key and session token are scrubbed.
- **Console redaction.** The value is redacted from the tool's console output.
- **Minimum length.** A brokered value must be at least 6 characters, so that
  scrubbing cannot redact ordinary short text. For SigV4, the secret access key
  and session token must each be at least 6 characters.

## Changing and removing brokering

Changing a broker config takes effect immediately and is not confirmed in a
browser. `set_secret_broker` with a new config, or `create_secret` with a
`broker`, replaces the hosts, path prefixes, and placement at once. Anyone who
can act as the secret's owner over MCP can therefore send the value to another
host, as long as they can also grant that host to a tool through `attach_tool`
`allowedHosts`. The operator's fetch policy still applies to every brokered
request. Only removing brokering needs a person's confirmation.

Removing brokering makes the value readable by tools again, so it is never done
by an MCP call alone. `set_secret_broker { name, broker: null }` returns a
browser link. A person opens it, sees the current config, and types the
secret's name to confirm. Call `set_secret_broker` with `broker: null` again to
see the outcome.

The link is tied to the config it was created for. If the config changed after
the link was created, submitting it fails with
[`secret_broker_changed`](../help/errors/secret-broker-changed.md); request a
new link.

The browser confirmation raises the cost of removal but has a limit: an agent
that has its own browser or HTTP tools running on the owner's machine could
open and submit the link itself. Do not give an untrusted agent such tools on
the machine of the person who owns the secret.

Every broker change, whether through MCP or the browser, is recorded in the
`SecretBrokerChange` table with the actor, the config before and after, and
whether it came from `mcp` or `browser`.

## Limits and choosing destinations

Brokering controls where the value goes, not what the destination does with a
request. Choose destinations with that in mind:

- Changing the config is not browser-confirmed (see
  [Changing and removing brokering](#changing-and-removing-brokering)), so
  brokering protects against tool code, not against someone who holds the
  owner's MCP access.
- An endpoint on an allowed host that stores or publishes what you send (a
  paste service, a public bucket, a webhook relay, a log collector that
  indexes request headers) can still expose the placed value. Allow only hosts
  that do not echo or publish credentials, and narrow them with
  `pathPrefixes`.
- Responses are scrubbed only for the encodings listed above. A destination
  that returns a transformed copy of the value (hashed, split, or re-encoded)
  is not covered.
- A signing or token-minting endpoint, and SigV4 itself, give the tool
  authorized calls rather than the key. The tool can still make every call the
  credential permits, so scope the credential to the least access needed.
- Brokering does not change who can attach tools or grant secrets. Keep
  `allowedSecrets` and `allowedHosts` narrow on each attachment.

## Secret values are never stored

Wardby refuses to store a secret's value anywhere it could be read back. A
datastore or agent memory write (from a tool in either run mode, from the MCP
`datastore_set` or `set_agent_memory` tools, or from a bundle import) is refused
with [`secret_in_value`](../help/errors/secret-in-value.md) when the value or the key
contains the value of a secret attached to the agent. The error names the
secret, and nothing is stored. Store the secret's name and read the secret when
it is needed, with `secrets.get` or `fetch(url, { secrets })`.

- Matching is by exact value, including JSON-escaped forms and, for brokered
  secrets, the encoded forms the broker scrubs. Values shorter than 6
  characters are not matched.
- If the agent's secrets cannot be read to check a value, the write is refused
  with [`secret_check_unavailable`](../help/errors/secret-in-value.md) and nothing
  is stored.
- A bundle import skips a seeded datastore entry (per-agent or shared) whose key
  or value contains an attached secret's value and reports a warning that names
  the secret; the entry's key is withheld from the warning.
- A native run's final text and error, and comments, reviews, and Jira posts
  made through built-in tools, have attached secret values replaced with
  `[REDACTED]`. So does the task text of a `delegate_to_*` call, using the
  delegating agent's secrets, before the sub-agent's run is created, in both run
  modes. If the secrets cannot be read when a run ends, its stored final text
  and error are `[withheld: this text could not be checked for secret values]`.
  A posting tool or `delegate_to_*` call that cannot read the secrets returns
  `secret_check_unavailable` and posts nothing or creates no sub-agent run.
- Values that are split, re-encoded, or otherwise transformed are not detected,
  and values stored before this check existed are not scanned.

## Errors

| Code                                                                                       | Meaning                                                                    |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| [`secret_brokered`](../help/errors/secret-brokered.md)                                     | A tool read a brokered secret with `secrets.get`.                          |
| [`secret_not_brokered`](../help/errors/secret-not-brokered.md)                             | `fetch` named a secret that is not brokered or not granted to the tool.    |
| [`secret_broker_destination_denied`](../help/errors/secret-broker-destination-denied.md)   | The URL is not https, or its host, port, or path is outside the config.    |
| [`secret_broker_conflict`](../help/errors/secret-broker-conflict.md)                       | The request sets what a broker places, or brokers collide.                 |
| [`secret_broker_body_invalid`](../help/errors/secret-broker-body-invalid.md)               | Body placement needs a JSON-object or form-encoded body.                   |
| [`secret_broker_value_invalid`](../help/errors/secret-broker-value-invalid.md)             | The value is too short, or is not the JSON a SigV4 secret needs.           |
| [`secret_broker_changed`](../help/errors/secret-broker-changed.md)                         | A removal link was created before the broker config last changed.          |
| [`secret_link_superseded`](../help/errors/secret-link-superseded.md)                       | A value-entry link was replaced by a later entry or a delete.              |
| [`secret_broker_config_invalid`](../help/errors/secret-broker-config-invalid.md)           | The broker config failed validation.                                       |
| [`secret_reauth_required`](../help/errors/secret-reauth-required.md)                       | An OAuth secret must be connected again.                                   |
| [`secret_oauth_discovery_failed`](../help/errors/secret-oauth-discovery-failed.md)         | The service has no usable OAuth metadata.                                  |
| [`secret_oauth_managed`](../help/errors/secret-oauth-managed.md)                           | An OAuth secret's value or broker cannot be changed by hand.               |
| [`secret_oauth_name_taken`](../help/errors/secret-oauth-name-taken.md)                     | The name belongs to a secret that is not an OAuth secret.                  |
| [`secret_oauth_client_id_required`](../help/errors/secret-oauth-client-id-required.md)     | The provider needs a `clientId` you registered.                            |
| [`secret_oauth_registration_failed`](../help/errors/secret-oauth-registration-failed.md)   | The provider refused to register Wardby (from 0.9.12).                     |
| [`secret_oauth_encryption_failed`](../help/errors/secret-oauth-encryption-failed.md)       | The OAuth secret could not be encrypted or decrypted.                      |
| [`secret_oauth_provider_unavailable`](../help/errors/secret-oauth-provider-unavailable.md) | The provider could not be reached while connecting.                        |
| [`secret_oauth_refresh_unavailable`](../help/errors/secret-oauth-refresh-unavailable.md)   | The provider could not be reached to refresh the token.                    |
| [`secret_oauth_refresh_failed`](../help/errors/secret-oauth-refresh-failed.md)             | The provider did not refresh the token.                                    |
| [`secret_in_value`](../help/errors/secret-in-value.md)                                     | A datastore or memory write contains an attached secret's value.           |
| [`secret_check_unavailable`](../help/errors/secret-in-value.md)                            | The write or posting could not be checked because secrets were unreadable. |
| [`org_secret_name_taken`](../help/errors/org-secret-name-taken.md)                         | Another org secret already has this name.                                  |
| [`secret_org_wide`](../help/errors/secret-org-wide.md)                                     | An org secret can't be deleted; make it private first.                     |

See also the short help article
[Brokered secrets](../help/brokered-secrets.md).
