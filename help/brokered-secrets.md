---
id: brokered-secrets
title: Brokered secrets and the secret broker
summary: Let tools use a secret only by sending it to hosts you choose, without ever reading its value.
audience: operator
tags:
  [
    secrets,
    brokered,
    secret broker,
    security,
    tools,
    fetch,
    sigv4,
    set_secret_broker,
    basic auth,
    http basic,
    base64,
    jira token,
    api token,
    username,
    rotate secret,
    update secret,
    change secret value,
    re-enter secret,
    secret_link_superseded,
  ]
appliesTo: ">=0.6.0"
group: Security and access
---

# Brokered secrets and the secret broker

A readable secret hands its value to any tool that is granted it, so a tool with
untrusted code, or a prompt-injected agent, can send the value anywhere the tool
may fetch. A **brokered** secret never reaches tool code: you fix the hosts it
may be sent to and how it is placed, and the Wardby host adds it to the request.

## When to use it

Broker any secret that a tool only needs to send to an API, such as a bearer
token, an API key, or AWS credentials. Keep a secret readable only when the tool
must compute with the value itself.

## Set it up

1. Create the secret with a broker config, in one call or in the browser form's
   "Brokered" checkbox: `create_secret { name, broker }`. For an existing secret
   use `set_secret_broker { name, broker }`.
2. Attach it to the agent (`attach_secret`) and list its name in the tool
   attachment's `allowedSecrets` (`attach_tool`).
3. Include the host in the attachment's `allowedHosts` too. The normal fetch
   policy still applies on top of the broker.

The config is `{ hosts, pathPrefixes?, placement }`. Hosts are exact hostnames
such as `api.example.com`, and the request must use https on the default port.

## The five placements

- **header**: `{ "kind": "header", "name": "Authorization", "format": "Bearer {value}" }`
- **query**: `{ "kind": "query", "name": "api_key" }`
- **body**: `{ "kind": "body", "field": "token" }`, for a JSON-object or form body
- **basic**: `{ "kind": "basic", "username": "user@example.com" }`, for HTTP Basic
  auth. The host sends `Authorization: Basic base64(username:value)`
- **aws-sigv4**: `{ "kind": "aws-sigv4", "region": "us-east-1", "service": "s3" }`,
  where the value is JSON `{ "accessKeyId", "secretAccessKey", "sessionToken?" }`

### HTTP Basic auth (Jira, Confluence, Bitbucket and others)

Store only the token or password as the secret's value. Don't encode it and
don't include the username: the host builds and base64-encodes
`username:value` for each request, so rotating the token is just a new value.
The username is config, not a secret, and is shown wherever the config is.

```json
{
  "hosts": ["your-site.atlassian.net"],
  "pathPrefixes": ["/rest/api/"],
  "placement": { "kind": "basic", "username": "user@example.com" }
}
```

The username can't contain `:` or control characters and is at most 256
characters. It may be empty, for services that read only the password. A tool
must not set its own `Authorization` header on the same request.

## Use it in a tool

```js
const response = await fetch("https://api.example.com/v1/items", {
  secrets: ["EXAMPLE_API_KEY"],
});
```

`secrets.get("EXAMPLE_API_KEY")` on a brokered secret throws
[`secret_brokered`](errors/secret-brokered.md). Redirects are not followed, and
the value is scrubbed from responses and console output.

## Change or remove brokering

Changing the config (hosts, path prefixes, or placement) with
`set_secret_broker` or `create_secret` takes effect immediately and is not
confirmed in a browser. Anyone who can act as the owner over MCP can send the
value to another host they also grant through `attach_tool` `allowedHosts`; the
operator's fetch policy still applies.

Only removal is confirmed: `set_secret_broker { name, broker: null }` returns a
browser link, and a person confirms by typing the secret's name. The MCP call
alone never removes it. Every change is audited.

For OAuth-only services, see the oauth-secrets help article.

## Change a secret's value

Call `create_secret` again with the same name, with a new `value` or without one
for a new browser link. The secret keeps its attachments and its broker config,
unless you pass a new `broker` too. From 0.10.2 you can do this straight after
a wrong entry: once `create_secret` has reported a submitted value, the next call
returns a new link. A link created before a later entry or a delete is refused
with [`secret_link_superseded`](errors/secret-link-superseded.md).

## Related

- [Host providers](../docs/host-providers.md): a provider's credentials must be brokered
  secrets
- [Remote MCP servers](../docs/mcp-servers.md) (0.8.0+): a server's credentials are brokered secrets
- Full guide: [`docs/tool-secrets.md`](../docs/tool-secrets.md)
- Tools that declare requirements (`tool-requirements`): attach a shared tool with its
  secrets in one call
- [Use native agents, tools, and data](native-capabilities.md)
- Errors: [`secret_link_superseded`](errors/secret-link-superseded.md),
  [`secret_brokered`](errors/secret-brokered.md),
  [`secret_not_brokered`](errors/secret-not-brokered.md),
  [`secret_broker_destination_denied`](errors/secret-broker-destination-denied.md),
  [`secret_broker_conflict`](errors/secret-broker-conflict.md),
  [`secret_broker_body_invalid`](errors/secret-broker-body-invalid.md),
  [`secret_broker_value_invalid`](errors/secret-broker-value-invalid.md),
  [`secret_broker_changed`](errors/secret-broker-changed.md),
  [`secret_broker_config_invalid`](errors/secret-broker-config-invalid.md)
