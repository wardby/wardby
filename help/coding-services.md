---
id: coding-services
title: Give coding runs the services their tests need
summary: Let coding runs on the Kubernetes, Docker or Substrate launcher start fresh PostgreSQL, Redis or MySQL instances declared in the repository's .wardby/services.yaml; startCommand and substrateImage for Substrate; a rootless Docker daemon (docker kind) on Kubernetes with gVisor; a headless browser service reaching the web through the run's CONNECT tunnel.
audience: operator
tags:
  [
    coding-agents,
    services,
    postgres,
    redis,
    valkey,
    mysql,
    substrate,
    startCommand,
    substrateImage,
    docker,
    docker compose,
    bind mount,
    browser,
    chromium,
    playwright,
    cdp,
    tunnel,
  ]
appliesTo: >=0.2.1
---

# Give coding runs the services their tests need

A coding run can have a PostgreSQL, Redis or MySQL instance next to it for the
length of the run. Three parties agree before a service starts:

- **The repository** declares it in `.wardby/services.yaml` on its base branch,
  for example `services: { postgres: "16" }`. Wardby reads the file from the
  run's base branch (the agent's `baseRef`, or a `baseRef` given to
  `trigger_agent` for that run), never from the run's own branch, so a change
  to the declaration takes effect only once it is merged into that base.
- **The service catalog** says what each name and version is: a digest-pinned
  image, its readiness check, resources, and the variables the agent's shells
  receive (`testEnv`, such as `DATABASE_URL`). `list_services` and
  `get_service` need `agents:read`. `create_service`, `update_service` and
  `delete_service` need `services:manage` and the `admin` or
  `service-manager` role. Built-in entries (`postgres` 15, 16 and 17, `redis`
  7, `mysql` 8) cannot be changed over MCP. `redis` 7 runs Valkey 8.1
  (BSD-3), a drop-in fork of Redis 7.2; add your own entry to run Redis.
- **The agent's owner** lists the catalog names its runs may use in
  `codingProfile.services`. An empty list, the default, allows none.

An agent with an empty list never reads the repository's declaration at all —
wardby only looks at `.wardby/services.yaml` for an agent that allows at least
one service. Such an agent's runs simply start without services, whatever a
repository declares, and none of the errors below can apply to them.

Services need the Kubernetes job launcher with Kubernetes 1.29 or later (each
service runs as a native sidecar in the run's pod), the Docker job launcher
(each service runs as its own container sharing the run's network namespace)
or the experimental Substrate job launcher (see
[Substrate launcher](#substrate-launcher)); all three start them for Codex,
Claude Code and Gemini CLI agents. Each run gets its own empty
instance, reachable on `127.0.0.1`; the run's sandbox and network policy do
not change, and the instance is deleted with the run. Each service's CPU,
memory and disk count toward the run: on Kubernetes toward its pod, namespace
quota and what a managed cluster bills; on Docker toward the host's memory,
because its data is kept in memory.

A bring-your-own worker image
([`docs/coding-worker-byo-images.md`](../docs/coding-worker-byo-images.md))
needs driver v11 or later to run with services.

Catalog values are visible to anyone with `agents:read`. Use throwaway test
credentials only; never put a real secret in `serviceEnv`, `testEnv` or `startCommand`.

Every run protects `.wardby/**` except `.wardby/services.yaml`, so a coding
agent may propose a declaration change in its pull request but cannot change
other `.wardby/` files. An agent's own `protectedPaths` exceptions (entries
starting with `!`) must be literal file paths and cannot unprotect `.wardby/`.

When upgrading a deployment that delegates to an identity provider, define the
`services:manage` scope in the provider first; see
[Configure identity and privileged access](identity-and-access.md).

For a repository on the wardby host (`local:/absolute/path`), the declaration is
read from the committed file at the run's base ref, never the working tree; see
[Use local git repositories](local-repositories.md).

To run migrations or load seed data before the agent starts, declare a setup
job; see [Run migrations or seed data before a coding agent starts](coding-setup-jobs.md).

To run the agent's commands in your team's own dev image instead of next to it,
declare a toolchain; see
[Run a coding agent's commands in your own dev image](coding-toolchain.md).

If a run is refused or fails over its services, read the page for its code:

- [`service_declaration_invalid`](errors/service-declaration-invalid.md)
- [`service_declaration_unavailable`](errors/service-declaration-unavailable.md)
- [`service_unknown`](errors/service-unknown.md)
- [`service_not_allowed`](errors/service-not-allowed.md)
- [`service_launcher_unsupported`](errors/service-launcher-unsupported.md)
- [`service_kind_unsupported`](errors/service-kind-unsupported.md)
- [`service_unready`](errors/service-unready.md)
- [`coding_setup_failed`](errors/setup-failed.md)

Read [`docs/coding-services.md`](../docs/coding-services.md) for the file
format, catalog fields, built-in variables, custom entries, and capacity.

## Codex and Gemini CLI agents

Sidecars, `docker` services and setup jobs work the same for every provider.
A toolchain needs a separate tool runner (Claude Code): a Codex or Gemini CLI
run whose repository declares one is refused with
[`service_launcher_unsupported`](errors/service-launcher-unsupported.md).

A Gemini CLI run reserves the variables its worker sets or blanks for the CLI
(for example `GEMINI_MODEL`, `OTEL_EXPORTER_OTLP_ENDPOINT`, any name starting
`GEMINI_CLI_` or `GEMINI_TELEMETRY_`, and `GOOGLE_CLOUD_LOCATION` on a Vertex
AI model). A service whose `testEnv` sets one refuses the run with
[`service_declaration_invalid`](errors/service-declaration-invalid.md). The
full list is in
[`docs/coding-services.md`](../docs/coding-services.md#errors).

## Substrate launcher

From release 0.10.1 the experimental `JOB_LAUNCHER=substrate` starts services
too, for Claude Code, Codex and Gemini CLI. Each service is a container in the run's
workspace actor (the tool actor, or the Codex or Gemini CLI actor), reachable on
`127.0.0.1`, and the agent's shells receive the same variables as on the other
launchers.

- **`startCommand`.** Substrate does not run an image's own entrypoint, so
  every catalog entry a run uses needs a `startCommand`: the argv that starts
  the service (at most 16 arguments, each one line of at most 4096 bytes).
  Docker and Kubernetes ignore it. Built-in entries have one; give a custom
  entry one with `update_service`, or dispatch refuses the run with
  [`service_launcher_unsupported`](errors/service-launcher-unsupported.md).
- **`substrateImage`.** A service runs as its image's default user with almost
  no Linux capabilities, so an entrypoint that runs `chown` or
  switches user (`gosu`) fails. An entry's optional `substrateImage`, pinned by
  registry digest (`repo@sha256:<64 hex>`), is the image Substrate runs
  instead of `image`; Docker and Kubernetes ignore it. Use an image whose
  default user is non-root and start the server directly. It requires
  `startCommand`. `get_service` shows both fields; `list_services` shows
  `substrateImage` only when it is set. Neither can be cleared with
  `update_service`: delete the entry and create it again.
- **Setup done.** An entry with `substrateImage` must create the file named by
  `$WARDBY_SERVICE_SETUP_DONE` once its setup is done (database and users
  created), then keep the server running. On Substrate it is ready only when
  its readiness command succeeds and that file exists. For example, a
  PostgreSQL entry's script ends with:

  ```sh
  createdb -h 127.0.0.1 -U "$POSTGRES_USER" "$POSTGRES_DB" || exit 1
  : > "$WARDBY_SERVICE_SETUP_DONE"; wait "$pid"
  ```

  (In the entry each argument is one line: join the commands with `;`.)

- **Size limits.** A service's start script, with its environment, may be at
  most 16 KiB, and a run's services 64 KiB together (JSON-escaped). A larger
  one is refused at dispatch.
- **Built-ins.** `postgres` 15, 16 and 17 run CloudNativePG's PostgreSQL image
  on Substrate, `mysql` 8 runs Percona Server 8.4 with its telemetry off, and
  `redis` 7 starts the catalog's redis image directly. Docker and Kubernetes
  keep the official images.
- **Sizing.** The workspace actor is sized with its services: their CPU, and
  as memory each one's memory plus 64 MiB per writable path plus 64 MiB.
  Writes to the data path don't count against memory; writes anywhere else
  do. `diskMib` is not enforced as a disk limit. MySQL needs about
  730 MiB idle.
- **No restart, no warm rounds.** A service that exits is not restarted, and a
  run with services is never kept between warm rounds: its actors are removed
  when it finishes, and the next round starts with empty services.
- **Network.** A service container shares its workspace actor's access to the
  coding proxy; use only service images you trust as much as the code your
  agents run.

See [On the Substrate job launcher](../docs/coding-services.md#on-the-substrate-job-launcher)
and the `job-launcher-substrate` help article.

## Services that reach the internet (a headless browser)

A service shares the run's network but not the agent's environment: it gets no
`HTTPS_PROXY` and no tunnel token, so alone it reaches only the run's other
services. For a service that must load outside pages, such as a headless
Chromium the agent drives to check a web app, the agent passes the run's
[CONNECT tunnel](coding-proxy-tunnel.md) at use time. Give the agent the app's
hosts (often `*.example.com`) in `codingProfile.tunnelHosts`, within the
operator's `CODING_TUNNEL_AGENT_HOSTS`, then with Playwright over CDP:

```js
import { chromium } from "playwright-core";

const tunnel = new URL(process.env.HTTPS_PROXY); // carries the token: never print it
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const context = await browser.newContext({
  proxy: {
    server: `${tunnel.protocol}//${tunnel.host}`,
    username: decodeURIComponent(tunnel.username),
    password: decodeURIComponent(tunnel.password),
  },
});
await (await context.newPage()).goto("https://app.example.com/");
```

Each host a page loads is then checked like any tunnel: anything outside the
server list and the agent's entries is refused
([`tunnel_host_not_allowed`](errors/tunnel-host-not-allowed.md)), plain
`http://` is refused, and private addresses stay blocked. See
[Services that reach the internet](../docs/coding-services.md#services-that-reach-the-internet-a-headless-browser).

## Docker in coding runs (`docker` kind)

A catalog entry of kind `docker` gives each run a rootless Docker daemon, so
the agent can `docker build`, `docker run`, run `docker compose` and scan the
images it builds. Its shells receive
`DOCKER_HOST=unix:///wardby/docker/docker.sock`.

- **Where.** Only the Kubernetes job launcher with
  `KUBERNETES_RUNTIME_CLASS=gvisor`. Everywhere else (the Docker and Substrate
  launchers, Kubernetes without gVisor) dispatch refuses the run with
  [`service_kind_unsupported`](errors/service-kind-unsupported.md). At most
  one `docker` service per run.
- **Image.** `wardby-docker-service`, pinned by digest: build it from
  `src/docker-service/Dockerfile` (Docker's rootless image plus a user and
  subordinate id range for uid 10001) and push it to a registry your cluster
  pulls from.

- **Entry.** `create_service` with `kind: "docker"` takes only `name`,
  `version`, `image` and `resources` (`diskMib` sizes images and build
  cache); wardby sets the daemon's arguments, environment, security context,
  volumes and readiness, and refuses `port`, `serviceEnv`, `testEnv`,
  `readiness`, `startCommand`, `substrateImage`, `dataPath` and
  `writablePaths`. No `docker` entry is built in.
- **CLI.** The Claude Code tool runner image, the Codex worker driver
  image and the Gemini CLI worker image ship the `docker` CLI and
  `docker compose` plugin. A bring-your-own
  image built on an older base needs them installed.
- **With a toolchain.** A Claude Code run may declare a toolchain and a
  `docker` service together. Its commands run in the toolchain, so Wardby
  mounts the socket there and supplies the CLI (`DOCKER_HOST`,
  `DOCKER_CONFIG=/opt/wardby-cmd/docker`, appended to `PATH`); the team image
  needs no Docker CLI.
- **Pulls and pushes.** Through the run's CONNECT tunnel, like any HTTPS
  client in the run: the daemon gets the run's `HTTPS_PROXY`, `HTTP_PROXY` and
  `NO_PROXY` from the run's Secret, and the interception CA when one is set, so
  an intercepted registry gets its credential from the proxy. Only the hosts in
  `CODING_TUNNEL_ALLOWED_HOSTS` and the agent's own `codingProfile.tunnelHosts`
  are reachable; with the tunnel off, none. No
  registry mirror. `RUN` steps get the proxy only with
  `--build-arg HTTPS_PROXY --build-arg HTTP_PROXY`.
- **Only this daemon.** The agent's `docker` CLI reaches only this socket: no
  other catalog entry may set `DOCKER_HOST`, `DOCKER_CONTEXT`, `DOCKER_CONFIG`,
  `DOCKER_TLS`, `DOCKER_TLS_VERIFY` or `DOCKER_CERT_PATH` in its `testEnv`.
- **Bind mounts.** The daemon sees the checkout at `/workspace` (and each
  extra repository at its usual path), so a compose file's `.:/app` mounts
  the run's files. No other part of the run's storage is visible to it.
- **Networking.** Host networking only: `docker build --network=host`,
  `docker run --network=host`, `network_mode: host` in compose. The default
  network has no DNS. Containers it starts cannot reach the run's other
  services on `127.0.0.1`.
- **Security.** The daemon is rootless (root inside its containers is the
  run's unprivileged user outside). With the tunnel on, its one secret value is
  the run's tunnel-only token in its proxy URL, which the agent's shells hold
  too; never the capability. Its socket gives
  the agent's shell control of that daemon inside the run's gVisor sandbox;
  gVisor stays the boundary to the node.

See [Docker in coding runs](../docs/coding-services.md#docker-in-coding-runs-docker-kind)
and [The docker service container](../docs/coding-worker-isolation.md#the-docker-service-container).
