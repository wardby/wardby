---
id: troubleshooting/coding-workers
title: Troubleshoot coding workers
summary: Investigate coding-worker setup, isolation preflight, and safe failure handling.
audience: operator
tags: [coding-agents, get_run, request, requestUnavailable, quota, coding_queue_timeout, docker, kubernetes, isolation, services, debug-trace, debugTraceMinutes, debugTraceMaxMb, maxOutputTokens, output-tokens, claude-code, codex, gemini-cli, memory, CODING_MEMORY_MB, CODING_CPUS, out-of-memory, command-timeout, timeout_ms, exit-code-124, CODING_BASH_DEFAULT_TIMEOUT_MS, CODING_BASH_MAX_TIMEOUT_MS, package-registry, coding-proxy, wardby_package_limit, wardby_plan_in_progress, wardby_package_not_allowed, proxy-restart]
appliesTo: >=0.2.1
---

# Troubleshoot coding workers

Before enabling a coding agent, configure an immutable worker image, the
trusted coding proxy, a scoped GitHub App installation, and the selected job
launcher. Run `wardby coding preflight` after changing the Docker or Kubernetes
configuration.

Wardby refuses to weaken an isolation profile when a required host feature,
network setting, mount, environment, or cleanup guarantee cannot be verified.
Investigate the host configuration instead of bypassing the refusal.

Codex, Claude Code and Gemini CLI workers have different supported launcher combinations.
Review the deployment guide for your target before assigning a coding profile.

On the experimental Substrate launcher, see the `job-launcher-substrate` help
article and its error articles (`substrate_unavailable`, `substrate_capacity`,
`substrate_provisioning_failed`, `substrate_startup_timeout`,
`substrate_collect_timeout`, `substrate_collect_failed`,
`substrate_result_missing`, `substrate_feature_unsupported`,
`substrate_image_not_digest`, `substrate_seed_too_large`,
`substrate_limits_too_small`, `substrate_image_unready`,
`substrate_bridge_incompatible` and `substrate_image_incomplete`).

For the specific isolation refusal, read [Coding-worker isolation unavailable](../errors/docker-isolation-unsupported.md).

## Cluster preflight at start-up (Kubernetes)

With `JOB_LAUNCHER=kubernetes`, a long-running server process (`wardby
serve`, `wardby mcp` over either transport, or `wardby scheduler`) starts
the cluster preflight as soon as it starts, instead of waiting for the
first coding run. Check the process's start-up log for the result: an info
line when the preflight passes, or a warning naming the failure code (the
same `kubernetes_isolation_unsupported:<check>` codes `wardby coding
preflight` reports) when it does not.

A failed start-up preflight is logged and retried on the next coding run,
not left failing until a restart: fix the underlying configuration and the
next run checks the cluster again on its own. If a run was already
starting at the moment the start-up preflight failed, that one run still
fails with the logged error — it was waiting on that same check — but the
run after it retries. This differs from a preflight failure a coding run
triggers itself (no start-up check ran, or the cluster is still broken when
the next run checks it): that failure does stick, failing every subsequent
run in that process until it is restarted. Run `wardby coding preflight` at
any time for a one-off check against the same cluster.

## Runs that stop at the turn limit

A Claude Code or Gemini CLI run whose failure category is `turn_limit` reached its agent's
turn limit (worker error `coding_turn_limit`): 200 model calls by default (on
Gemini CLI, the CLI's session turn limit). The
work was too large for the limit, or the agent was looping. Read the run's
summary and debug trace (`codingProfile.debugTraceMinutes`) to tell which;
raise `codingProfile.maxTurns` (up to 1000) with `update_agent` for the first,
or narrow the task for the second. Codex runs have no turn limit. See
[Coding run reached its turn limit](../errors/coding-turn-limit.md).

## Claude Code replies that exceed the output token maximum

A Claude Code run caps each model reply at 32000 output tokens by default,
thinking included. When a reply needs more, Claude Code ends with an error
that the response exceeded the output token maximum and the run fails as a
stream failure. Raise `codingProfile.maxOutputTokens` (1024 to 128000; `null`
restores the default) with `update_agent`, for example
`{ "id": "<agent id>", "codingProfile": { "maxOutputTokens": 64000 } }`. The
coding proxy reserves `maxOutputTokens` × the model's output price against the
run's budget for every model request, so a higher value needs a larger
`budgetUsd`; a request whose reservation does not fit ends the run as
`budget_exhausted` (see the help article `errors/budget-exhausted`), so a small
budget runs out sooner. Codex agents refuse the
setting. Gemini CLI agents take it too, with the same 32000 default and at most 65536. The default and the setting need a Claude Code worker image from
Wardby 0.7.0 or later: an older pinned image still caps replies at 4096 tokens
and rejects a run whose agent sets `maxOutputTokens`.

## Runs refused because the provider is out of credit

A diagnostic of `job_coding_stream_quota_exceeded` means the model provider
behind the coding proxy refused the run because its account is out of credit or
over a spend limit, not that the run's own budget ran out. Every run on that
account fails the same way until the limit is raised; see the help article
`errors/coding-stream-quota-exceeded`.

## Runs that die while running checks (out of memory)

A run that fails with `coding_failure_executor` while it runs a linter, a type
check or a test suite has often run out of memory. Each coding pod gets
`CODING_MEMORY_MB` (2048 MiB by default) and `CODING_CPUS` (1 by default). In a
Codex or Gemini CLI run the agent and its commands share that pod. In a Claude Code run the
commands run in a tool-runner container limited to at most 512 MiB and 0.25 CPU.

1. Turn on a debug trace (below) and run it again. A Node.js crash shows as
   `Aborted` with exit code 134 in a command's output.
2. Raise `CODING_MEMORY_MB` and `CODING_CPUS` on the control plane. On GKE, deploy
   with `CODING_MEMORY_MB=6144 CODING_CPUS=2 deploy/gke/up.sh` (see the GKE deploy
   guide). This applies to every coding run.
3. For a Claude Code agent with heavy checks, run it on Codex or Gemini CLI instead, since raising
   the pod's memory doesn't raise the tool runner's limit.

## Runs that fail when the coding proxy stops mid-request

A coding proxy that stops while a model request is in flight (a node loss, an
out-of-memory kill, or a shutdown that outlasts its grace period) cuts the
agent turn that was streaming through it, and the worker retries it. The request's budget hold is settled
at an estimate once its lease runs out, so it does not refuse the run's later
requests, and the worker's retry of the same request takes over as a new
attempt once the lease has run out (until then it is answered `503
wardby_request_in_progress` with a `Retry-After`). See
`troubleshooting/stopped-proxy-holds`.

## Claude Code commands that stop with exit code 124

A Claude Code command that returns exit code 124 ran out of time. Each command
gets 10 minutes by default and may ask for at most 10 minutes, both capped at
the run's `timeoutSec`. To give long builds or test suites more time, raise
`CODING_BASH_DEFAULT_TIMEOUT_MS` and `CODING_BASH_MAX_TIMEOUT_MS` (whole
milliseconds, 1000 to 7200000) on the control plane, and the agent's
`timeoutSec` if it's the lower limit. They map to Claude Code's
`BASH_DEFAULT_TIMEOUT_MS` and `BASH_MAX_TIMEOUT_MS`. Codex runs don't use them.
On a Gemini CLI run, `CODING_BASH_DEFAULT_TIMEOUT_MS` (capped at `timeoutSec`)
is an inactivity limit: a command is stopped once it has printed nothing for
that long, and `CODING_BASH_MAX_TIMEOUT_MS` has no effect.
A tool runner image older than Wardby 0.9.5 still stops every command after 2
minutes; see [Coding worker isolation](../../docs/coding-worker-isolation.md#control-plane-configuration).

## See what a run was asked to do

From Wardby 0.8.0, `get_run` returns a coding run's `request`: the task it
received from `trigger_agent`, a webhook or a lead, without the agent's standing
instructions. Use it to check what a lead told a coding agent. The agent's secret
values and token-shaped values are masked. If the secrets can't be read, you get
`requestUnavailable: true` instead of the text.

## Debug trace

When a run's fixed error code or a slow run doesn't say enough, an admin can
trace the agent's runs for a while:
`update_agent { "id": "<agent id>", "codingProfile": { "debugTraceMinutes": 30 } }`.
Each run dispatched in that window writes its whole agent stream, redacted, to
its worker container's log under a `debugTrace` key. That covers Codex events,
Gemini CLI stream events with the CLI's own error output (`cli_stderr`, redacted
by exact value), or, for Claude Code (Wardby 0.7.0 or later), every Agent SDK message:
each command the agent ran with its output, the final usage and duration, plus
stream failures in full. For Claude Code, the time between a command's
`tool_use` and its `tool_result` line is how long that command took. A run's
trace stops at 2 MiB by default; set `codingProfile.debugTraceMaxMb` (1 to 64,
admin only) for more. The trace can hold prompts and repository content, so
keep it on briefly. See
[the debug trace section](../../docs/coding-worker-isolation.md#debug-trace)
for where the log lives and what is redacted.

## Gemini CLI runs

A Gemini CLI run that fails at start or at the model usually has one of these
codes:

- `worker_agent_cli_incompatible` (help article `errors/worker-agent-cli-incompatible`):
  the image's Gemini CLI or its settings under `/etc/gemini-cli` are not the
  ones the worker expects (often a custom `workerImageRef`).
- `coding_context_file_refused` (help article `errors/coding-context-file-refused`): a
  `GEMINI.md`, `AGENTS.md` or `CLAUDE.md` in the repository is a link.
- `worker_run_settings_invalid` (help article `errors/worker-run-settings-invalid`): a
  run setting from the launcher was not a value the worker accepts.
- [`coding_proxy_refused`](../errors/coding-proxy-refused.md): the proxy
  refused a request, for example `vertex_project_unset`,
  `vertex_auth_unavailable` or `web_tools_not_allowed`.
- [`coding_stream_quota_exceeded`](../errors/coding-stream-quota-exceeded.md):
  Google reported `gemini_quota_exhausted` or `gemini_rate_limited`.
- [`coding_provider_not_configured:gemini-cli`](../errors/coding-provider-not-configured.md)
  or `coding_toolchain_unsupported:gemini-cli`: no Gemini CLI worker image for
  the agent's toolchain.

See the `gemini-cli-agents` help article.

## Runs that wait for cluster capacity

On Kubernetes, a run whose pod would not fit the namespace quota waits instead
of failing. With `KUBERNETES_RESOURCE_QUOTA` set, it is held before it starts;
without it, or if the quota fills up meanwhile, the cluster refuses the pod and
the run returns to the queue. Either way it stays `pending` with
`codingQueuedAt` set, like a run over `CODING_MAX_CONCURRENT`, and is retried
(a refused run no sooner than about a minute later). A refused run shows
`running` briefly, then `pending` again.

A run still waiting after `CODING_QUEUE_TIMEOUT_SEC` fails with
`coding_queue_timeout`. That can mean either the concurrency limit or the
namespace quota. To tell which, look for the control-plane log line
`coding run waiting for capacity: the cluster refused its pod` (quota), and run
`kubectl describe resourcequota -n <namespace>` to compare used against hard
limits. If the quota is full, raise it, lower the run pods' size, or lower
`CODING_MAX_CONCURRENT` so fewer runs compete; size the quota for
`CODING_MAX_CONCURRENT` times the run pod's requests. If the log line
`kubernetes_resource_quota_unconfigured` appears, set `KUBERNETES_RESOURCE_QUOTA`
to the named quota and grant the launcher `get` on it. See
[the queue section](../../docs/coding-worker-isolation.md#control-plane-configuration).

A lead agent with `parallelDelegations` starts several coding runs together;
expect some of them to queue when the lead fans out wider than the free slots.

## Runs whose changes were not pushed after a restart

A deploy or node loss can replace the control-plane copy that launched a coding
run. The copy that finishes it rebuilds the git checkout from what the launching
copy recorded, so the changes are pushed as usual. Two failures remain:

- [`vcs_rebuild_base_unavailable`](../errors/vcs-rebuild-base-unavailable.md):
  the recorded base commit could not be fetched again; nothing was pushed.
- [`coding_workspace_lost`](../errors/coding-workspace-lost.md): the run was
  launched before the base was recorded, so there is nothing to rebuild from.

## Package installs and the coding proxy restarting

The package registry's per-run state (files and bytes served, downloads in
flight, lockfile plans, and the plan fallback) is kept in PostgreSQL, so an
install carries on when the coding proxy restarts partway through it, and every
proxy pod enforces the per-run limits once in total. See
[Installing packages in coding runs](../../docs/coding-packages.md) and
[Availability](../../docs/availability.md#why-the-coding-proxy-runs-one-copy).

Two things can look like a stuck run for about a minute after a proxy pod dies,
and clear on their own:

- A download that was streaming still counts against the run's file and byte
  limits until its lease lapses (`REGISTRY_IDLE_TIMEOUT_MS` plus a minute). A
  run at its limit may see `429 wardby_package_limit` until then.
- A lockfile plan that was running still holds the run's one plan slot until its
  lease lapses (the plan's time bounds plus a minute). A new plan in that window
  gets `429 wardby_plan_in_progress`; the worker retries it.

## Service refusals and failures

A repository can declare services such as PostgreSQL in `.wardby/services.yaml`
on its base branch. Wardby checks the declaration, the service catalog, and the
agent's `codingProfile.services` before a run starts, and refuses the run with a
`service_*` code when they disagree. The run's `error` (from `get_run`) is the
code followed by a sentence the requester also sees on the run's status comment.

- [`service_declaration_invalid`](../errors/service-declaration-invalid.md):
  the file on the base branch is not a valid declaration.
- [`service_declaration_unavailable`](../errors/service-declaration-unavailable.md):
  Wardby could not read the file through the GitHub App.
- [`service_unknown`](../errors/service-unknown.md): the catalog has no such
  name and version.
- [`service_not_allowed`](../errors/service-not-allowed.md): the agent does not
  allow that service.
- [`service_launcher_unsupported`](../errors/service-launcher-unsupported.md):
  services need the Kubernetes or Docker job launcher.
- [`service_unready`](../errors/service-unready.md): the run started but a
  service never became ready (launcher error `coding_service_unready:<name>`).

See [Coding services](../coding-services.md).
