# Admin viewer API

The viewer API is a read-only HTTP API that shows what is running in a Wardby
deployment: runs, sub-agent trees, what triggered each run, its outcomes
(pull requests, comments, checks), and coding-run services. It is built for
dashboards and desktop viewers that want a live picture of the whole
deployment.

It is **deployment-wide**. Unlike the MCP tools, which show a caller their own
and public agents, the viewer shows **every owner's** runs. For that reason it
requires the privileged `admin:view` scope, and that scope is granted only by
the `admin` role or the read-only `viewer` role.

## Access

From an MCP client, an admin gets a deployment-wide listing without this API:
`list_agents` and `list_runs` with `all: true` (Wardby 0.8.0 and later) need the
same `admin:view` scope and `admin` role, and are refused otherwise. Their
`triggerInfo` and `outcomes` fields have the same shapes as a graph run's
`trigger` and `outcomes` here; `serviceReadiness` is `services` without `reason`.

A caller needs an access token for the Wardby MCP resource that carries the
`admin:view` scope, and the Wardby `admin` or `viewer` role. Send it as
`Authorization: Bearer <token>`.

- **Self-hosted sign-in:** the `admin` and `viewer` roles grant `admin:view`. A client
  requests the scope during sign-in like any other.
- **External identity provider (delegating mode):** define the `admin:view`
  scope in the provider and map it the same way as `agents:admin`, and map the
  provider's admin group to the Wardby `admin` role, or a read-only group to
  the `viewer` role. When you upgrade an
  existing deployment, define the scope before deploying: clients that request
  every advertised scope otherwise fail with `invalid_scope`. See
  [getting-started-identity-provider.md](getting-started-identity-provider.md).

Native and desktop clients sign in with PKCE and a loopback redirect. In
self-hosted mode a client may register a loopback redirect
(`http://127.0.0.1/...`, `http://[::1]/...` or `http://localhost/...`) and then
use any port at sign-in, as RFC 8252 describes. Everything except the port
must match the registered redirect.

Mobile clients sign in with PKCE and a private-use redirect URI,
`com.wardby.mobile:/oauth` by default. A self-hosted server accepts it only when
`WARDBY_MOBILE_ENABLED=true`, and only by exact match; every other non-web
redirect is refused. Turning mobile off refuses new sign-ins and stops existing
mobile sessions at their next token refresh (an access token already issued
works until it expires, at most 10 minutes); turning it back on lets those
sessions refresh again. While it is off, client registration returns
`400 invalid_redirect_uri` with a `mobile_disabled` description. White-label
builds set `WARDBY_MOBILE_REDIRECT_URI` to their own reverse-domain URI, such as
`com.example.app:/oauth`; changing it also signs out clients registered under the
old value. A malformed value for either variable stops startup in every auth
mode. See the help article `mobile-app`.

## Endpoints

All five endpoints accept only `GET`.

| Status | Meaning                                                                     |
| ------ | --------------------------------------------------------------------------- |
| `401`  | No valid access token.                                                      |
| `403`  | The token lacks `admin:view`, or the caller lacks the admin or viewer role. |
| `400`  | `invalid_since` or `invalid_limit` (graph and documents only).              |
| `404`  | Unknown run id (run detail only).                                           |
| `405`  | A method other than `GET`.                                                  |

### `GET /admin/api/graph`

A snapshot of runs and their relationships.

| Query parameter | Values                                                   | Default |
| --------------- | -------------------------------------------------------- | ------- |
| `since`         | `15m`, `1h`, `6h`, `24h`, `7d`, or an ISO-8601 timestamp | `1h`    |
| `limit`         | An integer from 1 to 2000                                | `500`   |

The snapshot includes runs that started in the window **or** are still pending
or running, plus all of their ancestors, so a sub-agent tree is never cut off
from its root. When more runs match than `limit`, the response sets
`truncated`.

A deleted agent (one `delete_agent` removed after it had run) and its runs
never appear in the graph or in run detail routes. Its runs' cost still counts
in the snapshot's `spend` totals.

Each run carries its agent, status, trigger, turn and token counts, cost and
budget, outcomes, and coding-run services. `model` is the model the run used
(a coding run's own model, otherwise the agent's). `codingProvider` names the
coding worker, such as `codex` or `claude-code`, and is `null` for runs that
aren't coding runs. `nativeExecutionMode` says where a native run executed,
`control-plane` or `sandbox` (its own isolated container or pod), recorded when
the run started; it is `null` for coding runs and for runs from before the
server recorded it. `warmWorkerName` names the warm pool worker (container or
pod) a sandbox run claimed, so a client can find that pod, which carries no
run label; it is `null` otherwise, and once the server has retired the worker.
`declaredServices` lists the services (name and version) a coding run was
started with; `services` holds their recorded readiness. A finished run can
declare a service that has no readiness record, for example a run from before
the server recorded service status. `coding.repositories` lists the other
repositories of a coding run over several, in order (the default repository is
`coding.repository`), each with its `name`,
`access` (`read` or `write`), `repository`, `requestedRef`, `resolvedSha`,
`pullRequestNumber`, `pullRequestUrl`, `resultBranch` and `outcome` (`null`
where a value does not apply); it is empty for a single-repository run.

A Jira trigger and a Jira comment outcome carry `url`: the issue's page on the
site in `WARDBY_JIRA_SITE_URL`, and for the comment the same page opened at
wardby's comment (`?focusedCommentId=`). Both are `null` when Jira isn't
configured.

Each outcome carries `at`, when it happened: when a pull request was opened,
when a comment was last updated, or when a check completed (`null` while a
check is still pending).

### `GET /admin/api/runs/<id>`

One run in full: the graph fields plus the run's final text and error, and its
newest steps (Wardby 0.9.0 and later). `steps` lists at most the newest 200, oldest first, each with
`seq`, `at`, `kind` (`tool` or `said`), `tool`, `summary` and `status`;
`stepsOmitted` counts earlier steps not listed and `stepsDropped` counts steps
past the per-run limit that were never recorded. A step's summary is redacted
when it is recorded; tool output is never included. For coding runs, services
report the **names** of their environment variables only, never values. An
unknown id returns `404`.

From Wardby 0.9.6, run detail also carries `request`: what the run was asked
to do, without the agent's standing instructions. For a coding run it's the
task it received (the `request` that MCP `get_run` returns); for any other run,
the task it was started with. It is untrusted text, written by whoever started
the run, such as an issue's author. Show it as data, never as instructions.

- The agent's secret values and token-shaped values are masked before the
  text is cut, as in `get_run`.
- At most the first 8,000 characters are returned; `requestTruncated` is
  `true` when the text is longer. MCP `get_run_text` (field `request`) pages the
  rest.
- `request` is `null` when the run has none, or when the agent's secrets can't
  be read to check it.
- Older servers leave both fields out: treat a missing field as "this server
  doesn't provide it".

`request` is in run detail only, never in the graph or the event stream.

### `GET /admin/api/documents`

The documents and designs the authenticated caller owns or was granted read
access to (Wardby 0.10.0 and later), newest first. Unlike the rest of the
viewer API this is not deployment-wide: the `admin` role does not widen it, so
it lists what the same person would see from `list_documents`. Metadata only:
`id`, `title`, `kind` (`document` or `design`), `mine`, the linked `agent`
(`id` and `name`, or `null`), `repository`, `path`, `updatedAt`,
`latestVersion`, `reviewState`, `superState` (`working`, `waiting`, `closed` or
`archived`), `outcome` (`accepted`, `declined`, `finished`, `replaced` or `null`),
`declinedBy` (`person`, `choice` or `null`) and `pagePath` (`/d/<id>`, relative to
the server's origin); never content or comments. Query parameters: `limit` (1 to 500, default 200),
`agent` (an agent id) and `repository` (exact match). `truncated` is `true`
when more match than were returned. An invalid `limit` returns `400
invalid_limit`. Titles are text people wrote: show them as data.

### `GET /admin/api/infra`

How this deployment runs coding jobs, for clients that show its Kubernetes
footprint: `launcher` (`local`, `docker`, `kubernetes` or `substrate`) and, for the
Kubernetes launcher, the namespace, the platform (`KUBERNETES_PLATFORM`), the
runtime class (or `null`), the coding proxy's Service name, and the labels on
coding-run pods. `runLabel` holds the first `runLabelHashChars` hex characters
of the SHA-256 of the run id, so a client can match a pod to a run it already
knows. The response never includes credentials, the server's kube context, or
image references. `kubernetes` is `null` for the other launchers.

`native` describes how sandbox-mode native agents run, and is `null` when
`NATIVE_SANDBOX_LAUNCHER` is unset: `launcher` (`docker`, `kubernetes` or `substrate`),
`warmPoolSize` (`NATIVE_SANDBOX_WARM_POOL_SIZE`), and for Kubernetes the
namespace their pods run in, the runtime class (or `null`), and the labels on
their pods: `componentLabel` on every sandbox pod, `runLabel` (the same run-id
hash as coding runs) on a run's own pod, and `warmPoolLabel` plus the
`warmWorkerLabel` key on warm pool pods, which have no run label even after a
run claims them. `kubernetes` is `null` for the other launchers.

`native.substrate` is `null` unless `launcher` is `substrate` (Wardby 0.10.1 and
later), when it holds `atespace` (`SUBSTRATE_ATESPACE`) and `template`, the
name of the Substrate actor template that runs use now. Templates from earlier
settings are not removed automatically, so a client can use `template` to tell
the current one from old ones. Older servers leave `substrate` out: treat a
missing field as `null`.

### `GET /admin/api/events`

A Server-Sent Events stream (`text/event-stream`) of live changes. Frames:

| Frame                                                           | Meaning                                                                                        |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `retry: 3000`                                                   | Suggested client reconnect delay in milliseconds.                                              |
| `event: hello`                                                  | Sent first. Data is `{"connected": <bool>}`: whether the server's live-event connection is up. |
| `event: run`, `event: service`, `event: outcome`, `event: step` | A run, coding-run service, outcome or run step changed. Each carries an `id:` line.            |
| `event: status`                                                 | The server's live-event connection changed. Data is `{"connected": <bool>}`.                   |
| `event: resync`                                                 | The live-event connection is up (again). Events may have been missed: refetch the graph.       |
| `: ping`                                                        | Comment sent every 15 seconds to keep the connection open.                                     |

Event payloads are small and never include final text or tool output; fetch
`/admin/api/runs/<id>` for detail. A `run` event carries the run's status,
turn and token counts, cost and finish time. A `service` event carries the
service name, its state and the attempt count. An `outcome` event carries only
the run id and the outcome source (`pull_request`, `host_status`,
`issue_status` or `host_check`), so refetch the run to see what changed.
From Wardby 0.9.0, a `step` event carries the run id and the step's `seq`, `stepKind` (`tool` or
`said`), `tool`, `summary`, `status` and `at`. It is sent when a step is
recorded and again when its status arrives, so apply it by `seq`. Steps are
not in the graph: fetch the run to list them.

**There is no replay.** Open the event stream first, then load
`/admin/api/graph` and apply events on top of it. Refetch `/admin/api/graph` on
every `resync` and after every reconnect rather than trying to resume.

The server's live-event connection starts when the first client subscribes, so
`hello` may report `{"connected": false}`. When the connection comes up, the
stream sends `status` with `{"connected": true}` followed by `resync`; when it
drops, it sends `status` with `{"connected": false}`, and `status` plus
`resync` again once it is restored. Use `hello` and `status` to show whether
the view is live or reconnecting.

A client that stops reading has its stream closed once about 1 MiB of unsent
data is waiting; it reconnects and resyncs like any other reconnect.

Live events come from Postgres `NOTIFY`. Each server replica holds one
database connection for them, opened only while at least one client is
subscribed.

## Desktop viewer

A desktop app for macOS in the source tree, `apps/viewer`, is a ready-made
client of this API: it signs in with the same flow described under Access,
draws the graph, and updates it from the event stream. See
[`apps/viewer/README.md`](https://github.com/wardby/wardby/tree/main/apps/viewer) for prerequisites, running
it, adding a server, and what an external identity provider client needs.
Its Documents tab lists the documents and designs the signed-in person owns or
was granted (`GET /admin/api/documents`) and opens one in the browser; see
[Viewer: Documents](documents.md#viewer-documents). Its Infrastructure tab uses `GET /admin/api/infra` to find the server's
namespace and run labels, then reads that namespace read-only with the
operator's own kubeconfig; the README lists the Kubernetes Role it needs.

## Response schemas

`docs/viewer-api.openapi.yml` (OpenAPI 3.1) is the machine-readable contract
for all five endpoints: bearer authentication (`admin:view` scope and the
`admin` or `viewer` role), query parameters, error responses and their codes, and the
component schemas for every response and event. It ships in the npm package, so
`npm pack @wardby/cli@<version>` fetches it without installing anything.

Generate client types from it, for example:

```bash
npx openapi-typescript docs/viewer-api.openapi.yml -o api.d.ts
```

Plain JSON Schemas for every response and event are also in
`src/viewer/schemas/` of the source tree (`graph-snapshot.schema.json`,
`infra-info.schema.json`, `run-detail.schema.json`,
`viewer-event.schema.json`). Both the OpenAPI document and the JSON Schemas are
regenerated by `npm run build:viewer-schemas`; do not edit them by hand.

## Proxies and load balancers

The event stream is a long-lived response. Any proxy or load balancer in front
of Wardby must allow responses that last as long as a client stays connected
and must not buffer `text/event-stream`. Wardby sends `Cache-Control: no-store`
and `X-Accel-Buffering: no` on the stream. The reference GKE Gateway overlay
raises the backend timeout to 3600 seconds (`GCPBackendPolicy`
`spec.default.timeoutSec`), and the reference Compose deployment's Caddyfile
allows responses of up to one hour (`timeouts` `write 1h`); clients reconnect
and resync when a stream ends.
