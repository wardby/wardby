---
id: gemini-cli-agents
title: Gemini CLI coding agents
summary: Run a coding agent on Gemini 4 with Google's Gemini CLI (provider gemini-cli), on Google AI Studio or Vertex AI, and set its web tools and sub-agents.
audience: all
tags:
  [
    coding-agents,
    gemini-cli,
    google,
    vertex-ai,
    ai-studio,
    webTools,
    subAgents,
    web search,
    sub-agents,
    google search grounding,
    sessionResume,
    wardby resume,
    CODING_GEMINI_WORKER_IMAGE,
    CODING_GEMINI_CREDENTIAL_REF,
    CODING_VERTEX_PROJECT,
    WARDBY_VERTEX_ADC_FILE,
  ]
appliesTo: ">=0.11.0"
---

# Gemini CLI coding agents

Set `codingProfile.provider` to `gemini-cli` and the agent's `model` to a Gemini 4 model:

- Google AI Studio: `google-ai-studio.gemini-4-neon`, `google-ai-studio.gemini-4-hydrogen`,
  `google-ai-studio.gemini-4-carbon` (the coding proxy needs `GEMINI_API_KEY`; the control plane's
  `CODING_GEMINI_CREDENTIAL_REF` names it, default `env:GEMINI_API_KEY`).
- Vertex AI: `gemini-4-neon` (and `-hydrogen`, `-carbon`), or the `us.` / `eu.` forms (the coding
  proxy needs Google credentials with `roles/aiplatform.user` and `CODING_VERTEX_PROJECT`, which
  falls back to `VERTEX_PROJECT`, then `GOOGLE_CLOUD_PROJECT`).

The worker never holds a Google credential: it sends the run's capability, and the coding proxy adds
the real key or token.

`create_agent` example:

    { "name": "gemini-builder", "kind": "coding", "model": "google-ai-studio.gemini-4-neon",
      "budgetUsd": 2, "codingProfile": { "provider": "gemini-cli", "repository": "your-org/your-repo" } }

The run works like a Codex run: the CLI and its commands share one sandboxed container, it opens a
pull request (or pushes a branch), and the same budget, run steps, packages and services apply.

## Images

`CODING_GEMINI_WORKER_IMAGE` is the worker image for the `node` toolchain, and
`CODING_GEMINI_WORKER_IMAGE_NODE_PYTHON_3_12`, `_3_13` and `_3_14` are the images for the
`node-python` toolchain, one per `toolchainVersion`. Without its image a Gemini CLI agent is refused
with [`coding_provider_not_configured:gemini-cli`](errors/coding-provider-not-configured.md), or, on
the `node-python` toolchain, with `coding_toolchain_unsupported:gemini-cli`. On Kubernetes and
Substrate each image must be a registry digest (`repo@sha256:...`). Releases publish
`wardby-gemini-coding-worker` and `wardby-gemini-coding-worker-node-python` (Python 3.12);
`npm run gemini:images:local` builds the `node` image and the Python 3.12 `node-python` image
locally.

## Settings

| Setting           | Default | On Gemini CLI                                                                                                                                                                                                                                                         |
| ----------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webTools`        | `off`   | `search`: Google Search grounding. `search-and-fetch`: also URL fetch. Takes effect on Gemini CLI only; Codex and Claude Code accept it with no effect yet. Google bills grounded queries separately; Wardby's budget does not see them. See [Web tools](#web-tools). |
| `subAgents`       | `true`  | The CLI's sub-agents (`invoke_agent`), on the run's model and budget. `false` turns them off. Shared with Claude Code. See [Sub-agents](#sub-agents).                                                                                                                 |
| `maxTurns`        | 200     | The CLI's session turn limit; reaching it fails with `coding_turn_limit`.                                                                                                                                                                                             |
| `maxOutputTokens` | 32000   | Per reply, thinking included; at most 65536.                                                                                                                                                                                                                          |
| `claudeBareMode`  | —       | Ignored.                                                                                                                                                                                                                                                              |
| `sessionResume`   | `false` | Keeps each run's redacted session transcript, served by `get_run_transcript`. `npx @wardby/cli@latest resume` continues it in your own `gemini`.                                                                                                                      |
| `workflow`        | —       | Claude Code only (refused).                                                                                                                                                                                                                                           |
| `workerImageRef`  | —       | A custom image built FROM `wardby-gemini-coding-worker`, keeping `/etc/gemini-cli` and the CLI version.                                                                                                                                                               |

### Web tools

- Google runs the search, and normally the fetch, itself, outside the run's tunnel hosts.
- **URL fetch does not work yet on the Kubernetes or Docker launcher.** The CLI looks up each URL's
  address itself before fetching and blocks the URL when that lookup fails; those runs have no
  outside name lookup, so the fetch tool returns an error, the run goes on, and `search-and-fetch`
  behaves like `search`. On the Substrate launcher it depends on whether the sandbox resolves public
  names.
- When Google's fetch fails or returns nothing, the CLI fetches the URL itself. That request goes
  through the run's [CONNECT tunnel](coding-proxy-tunnel.md) and its allowlist.

### Sub-agents

- Gemini CLI: the CLI's built-in sub-agents and any the repository defines in `.gemini/agents`, each
  pinned to the run's model. When a repository agent file cannot be read safely enough to pin it,
  sub-agents are turned off for that run (the worker logs a `gemini_sub_agents_disabled` warning).
- Claude Code: sub-agents (Claude Code's `Agent` tool) need `claudeBareMode: false`. In bare mode,
  the default, `subAgents: true` is accepted and has no effect. A sub-agent may start its own.
- A Claude Code agent created after the upgrade to this release defaults to `subAgents: true`;
  Claude Code agents that existed before it are set to `false` when the database is migrated, so they
  keep their behaviour. To turn sub-agents on for one, use `update_agent` with
  `"codingProfile": { "subAgents": true, "claudeBareMode": false }`.
- Every sub-agent's model calls go through the coding proxy and count against the run's budget.

### Budget and the per-request hold

Before each request the proxy holds the worst case against the run's budget: the prompt priced at the
model's input plus cache-write rates, and up to `maxOutputTokens` at the output rate. On OpenAI and
Gemini models the second request of each conversation (and of each sub-agent) also holds the worst
case, because only cache reads count there. Set `budgetUsd` well above one such hold, or lower
`maxOutputTokens`. A budget smaller than one hold ends the run before the first model call with
"budget exhausted". For example, 32,000 output tokens on a model whose output rate is $15 per million
tokens is $0.48 for the output part of one hold alone.

## What differs from Codex and Claude Code

- Repository instructions: `GEMINI.md`, `AGENTS.md` and `CLAUDE.md` all load. A link with one of those
  names fails the run (`coding_context_file_refused`).
- Skills: the repository's `.gemini/skills` and `.agents/skills` when `repoSkills` is on. A repository
  with neither folder runs with skills off, so the model is not offered the skill tool. The CLI's own
  built-in skills are never offered.
- MCP tools: named `mcp_wardby_mcp_<server name>__<tool name>`; read-only tools only, as on Codex. No
  native tools. The CLI cuts a name longer than 63 characters to its first and last 30 characters (run
  steps still show the full tool name). Two tools that come out the same refuse the run before it
  starts ([`coding_failure_mcp_tool_names_collide`](errors/coding-mcp-tool-names-collide.md)).
- `@` in the task text reaches the model as `\@`.
- Commands stop after `CODING_BASH_DEFAULT_TIMEOUT_MS` with no output (an inactivity limit).
- Never applied from the repository: `.gemini/settings.json`, `.env` files, extensions, hooks, a
  system prompt override and custom commands.
- Toolchain services need Claude Code; a service `testEnv` that sets a Gemini CLI variable refuses
  the run (`service_declaration_invalid`).
- Warm rounds on Substrate are not supported (as on Codex): every round starts a fresh worker.

## Vertex AI on the local Docker deployment

Set `CODING_VERTEX_PROJECT` and `WARDBY_VERTEX_ADC_FILE` in `.env.local`, then start the proxy with
`npm run coding:local:up:vertex` instead of `npm run coding:local:up`. `WARDBY_VERTEX_ADC_FILE` is
the absolute path of a Google credentials file (for example the one
`gcloud auth application-default login` writes); Docker Compose does not expand `~` and resolves a
relative path against `deploy/local`. The file is mounted read-only into the coding proxy only.

On Linux the proxy runs as the image's `node` user, so a credentials file with mode `600` owned by
another user can't be read. Leave the original as it is: copy it into a folder only you can open
(mode `700`), give the copy mode `644`, and point `WARDBY_VERTEX_ADC_FILE` at the copy.

## When a run fails

- [The coding agent CLI in the worker image is not the expected one](errors/worker-agent-cli-incompatible.md)
- [A repository context file is a link](errors/coding-context-file-refused.md)
- [The worker got a run setting it does not take](errors/worker-run-settings-invalid.md)
- [An extra repository was not mounted in the worker](errors/worker-repository-missing.md)
- [The coding proxy refused a request](errors/coding-proxy-refused.md) (Gemini codes listed there)
- [Coding provider out of credit or over its spend limit](errors/coding-stream-quota-exceeded.md)
  (`gemini_quota_exhausted`, `gemini_rate_limited`)
- [Coding provider not configured](errors/coding-provider-not-configured.md)

See also [Google Gemini models](gemini-models.md), [Choose a native or coding agent](creating-agents.md)
and [Troubleshoot coding workers](troubleshooting/coding-workers.md). The long-form guide is
[Gemini CLI agents](../docs/coding-agent-setup.md#gemini-cli-agents).
