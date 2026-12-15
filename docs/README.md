# Documentation

- [Getting started](getting-started.md) runs Wardby locally from npm with
  containerized PostgreSQL and a budgeted sample agent.
- [Getting started on GKE](getting-started-gke.md) covers the supported Google
  Cloud deployment from project setup through verification and teardown.
- [Install with Helm](install-helm.md) installs and upgrades the Kubernetes
  workloads from the published chart on infrastructure you provide.
- [Bring your own identity provider](getting-started-identity-provider.md)
  configures an existing OAuth/OIDC provider to protect remote MCP access.
- [Runtime architecture](architecture-runtime.md) explains the control-plane,
  provider, persistence, and execution boundaries.
- [Models and pricing](models.md) covers the model catalog: the shipped models,
  adding or overriding one with `set_model`, disabling and resetting, and how
  runs are billed.
- [Agent recipes](agent-recipes.md) gives two copyable setups, an architecture
  keeper and a per-language builder, with the prerequisites each needs.
- [Debugging an agent run](debugging-agent-runs.md) triages a run that failed,
  opened no pull request, or missed what you expected.
- [Coding-agent setup](coding-agent-setup.md) configures the local trusted proxy
  and isolated Codex or Claude Code workers.
- [Claude Code plugin](claude-code-plugin.md) (0.8.0+) installs the `wardby`
  plugin's runs pane: your runs beside the chat, grouped by pull request, with
  run details and Continue locally.
- [Architecture knowledge bundles](knowledge.md) covers `docs/knowledge/`: the
  concept format, how coding runs and reviewers use it, `wardby knowledge check`,
  and the scheduled architecture agent.
- [Native sandbox](native-sandbox.md) (0.6.0+) runs a native agent's turn loop and user
  tools in a single-use, credential-free container behind a native gateway.
- [Secrets and tools](tool-secrets.md) covers readable and brokered secrets
  (brokered secrets require 0.6.0+):
  attaching secrets to tools, `set_secret_broker`, placements, and errors.
- [Remote MCP servers](mcp-servers.md) (0.8.0+) registers a remote MCP server and
  attaches an allowlist of its tools to a native agent.
- [Registered agent skills](skills.md) (0.10.2+) registers `SKILL.md` files from a public
  GitHub repository at a pinned commit and attaches them to Claude Code agents.
- [Host providers](host-providers.md) (0.8.0+) covers adding a code host with
  your own custom tools: registering, approving, testing and removing a
  provider.
- [Coding-worker isolation](coding-worker-isolation.md) documents the threat
  model and enforced worker boundary.
- [Bring-your-own worker images](coding-worker-byo-images.md) explains how to
  extend the reviewed worker image contract.
- [Installing packages in coding runs](coding-packages.md) covers the coding
  package registry: allowlists, safeguards, limits, and error codes.
- [CONNECT tunnel for coding runs](coding-proxy-tunnel.md) lets a run reach a
  short allowlist of HTTPS hosts through the coding proxy: settings, the
  checks and error codes, limits, and audit.
- [Services for coding runs](coding-services.md) gives coding runs fresh
  PostgreSQL, Redis or MySQL instances declared in `.wardby/services.yaml`:
  the catalog, per-agent permission, variables, and errors.
- [Jira agents](jira-agents.md) connects wardby to Jira Cloud with a service
  account and webhook, and links agents to projects.
- [Send workflow updates to Slack](slack-notifications.md) (0.6.0+) links a Slack
  channel to a Jira project or an agent to follow cards from pickup to merge.
- [Availability](availability.md) covers single-instance workloads, pod and
  node failures, recovery times, PodDisruptionBudgets, and running two
  control-plane copies.
- [Run hooks](run-hooks.md) (0.9.8+; posting through the server's Slack bot with a system tool, 0.9.12+) ties your own sandbox tool to an agent's
  events, such as `run_completed`, to send results to Slack, email or any API.
- [Subscribe to events](event-subscriptions.md) (0.12.0+) lets each person
  watch an agent or router (and the agents it starts) and get a Slack direct
  message or a linked-channel post when a run fails, a review asks for
  changes, a pull request merges, and more. A
  [notifier agent](event-subscriptions.md#notifier-agents) reads those events
  in batches and messages you only what your plain-words preferences ask for.
- [Documents](documents.md) (0.10.0+) covers Markdown documents with anchored
  comments, share links for guests, browser sign-in and sending comment threads
  to a coding agent or a native agent (`documentTools`).
- [States](states.md) covers the states a document, a stage and a project can be
  in, the words every surface shows for each, and the actions offered.
- [Observability](observability.md) covers Prometheus metrics, Grafana, cloud
  collectors, retention, and production ownership.
- [Release verification](release-verification.md) lists the automated and live
  checks for a release candidate.
- [Security deployment](security-deployment.md) covers authentication, secrets,
  networking, migrations, recovery, and known limitations.

Historical implementation plans, dated evidence, and internal design records
are intentionally maintained outside the public repository.
