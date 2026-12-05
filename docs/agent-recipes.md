# Agent recipes

Two complete agent setups you can ask your MCP client to build, made only from
shipped Wardby features:

- [Recipe A: an architecture keeper](#recipe-a-an-architecture-keeper), three
  cooperating agents that keep a repository's architecture knowledge accurate.
- [Recipe B: a builder per language](#recipe-b-a-builder-per-language), a
  coding agent that turns an `@mention` into a draft pull request, with notes for
  Node/TypeScript, Python, and other languages.
- [Recipe C: a document loop with labels](#recipe-c-a-document-loop-with-labels),
  a router that runs a write, QA and approve loop over documents and labels
  where each one stands.
- [Recipe D: research reports](#recipe-d-research-reports), a coding agent that
  publishes what it finds as finished report documents, and a native lead that
  combines several sources into one document of its own.

Each recipe gives the one-paragraph ask you paste into Claude or Codex, the
configuration that results, and what it produces. Both use `your-org/your-repo`
as a placeholder repository.

Agent names are unique across the whole instance, so the examples use
repo-scoped names such as `<repo>-architect`. The sub-agent bound names
(`architect`, `builder`) stay fixed so the delegate tools keep their names.

## Before you start

These recipes go beyond the quickstart. Check each item.

1. **Version.** The recipes require Wardby 0.4.0 or later. The knowledge note in
   coding runs, `wardby knowledge check`, and the `push` trigger are not in
   earlier releases.
2. **Coding-agent setup.** The quickstart's optional coding step sets up coding
   agents on a local git repository only; it does not install a GitHub App.
   Both recipes use coding agents triggered by GitHub events, so complete
   [Coding-agent setup](coding-agent-setup.md) first: a GitHub App
   installed on the repository, a worker image, the coding proxy, and a Docker or
   Kubernetes job launcher. Run `wardby coding preflight` to check it. For a
   hosted deployment, [Getting started on GKE](getting-started-gke.md) covers
   this.
3. **A GitHub account link.** Link your GitHub account once with
   `link_host_account`. Creating a coding agent or linking a repository checks
   that you have write access to the repository
   ([details](code-review-agents.md#who-may-give-an-agent-a-repository)).
4. **A public HTTPS URL for GitHub webhooks.** The event triggers (`push` for the
   merge watcher, `pull_request` for the reviewer, `mention` for the router) work
   only when GitHub can deliver webhooks to your Wardby instance. Set the App's
   webhook URL to `https://<your-host>/hosts/github/events` and its webhook
   secret to the value of `GITHUB_APP_WEBHOOK_SECRET`
   ([registering the App](code-review-agents.md#registering-the-github-app)). A
   laptop install is not reachable from GitHub by default, so it needs a public
   HTTPS endpoint in front of it (the
   [runtime architecture](architecture-runtime.md) diagram shows an HTTPS tunnel
   in front of the local server) or a hosted deployment such as
   [GKE](getting-started-gke.md). Scheduled and manually triggered runs need no
   webhook.
5. **App events.** Tick the events each trigger needs in the App's settings:
   Pull request, Check run, and Check suite for reviews; Issue comment, Pull request review
   comment, and Issues for mentions; and **Push** for the merge watcher. Each is
   its own checkbox
   ([registering the App](code-review-agents.md#registering-the-github-app)).
6. **Models.** Pick ids from `list_models` ([Models and pricing](models.md)). The
   examples use `claude-sonnet-5` for the capable coding model and
   `claude-haiku-4-5` for the small fast one; use whatever your deployment has
   enabled. A coding agent's model must be supported by its coding provider.

## Recipe A: an architecture keeper

**What it does.** Keeps `docs/knowledge/` (see
[Architecture knowledge bundles](knowledge.md)) accurate and growing, and lets
coding agents and reviewers use it. **Triggers:** the architect runs weekly on a
schedule; the merge watcher runs on every merge to the default branch; the
reviewer step runs on every pull request.

### The MCP ask

> Set up an architecture keeper for `your-org/your-repo`. Create a Claude Code
> coding agent called `<repo>-architect` with the reference architecture-agent prompt
> from the Wardby knowledge guide and a $3 per-run budget. Trigger it once and
> show me the run; don't schedule it yet. After I've reviewed its first pull
> request, schedule it for Mondays at 6:00 AM. Then create a small, cheap native
> agent called `<repo>-merge-watcher` with the reference watcher prompt, attach
> `architect` to it as a sub-agent named `architect`, and link it to the
> repository with the `push` trigger. Finally, add the reviewer step to my
> existing code-review agent's prompt.

### The resulting configuration

Do the steps in this order; each depends on the one before.

1. **Create the architect.**
2. **Trigger it once by hand** (`trigger_agent`) and review the draft pull
   request it opens.
3. **Schedule it** (`set_schedule`).
4. **Create the watcher**, attach the architect, tick **Push** in the App's
   events, and link it with `push`.
5. **Add the reviewer step** to your review agent's prompt.

<details>
<summary>Architect (coding agent)</summary>

| Setting           | Value                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| `name`            | `<repo>-architect`                                                                                       |
| `kind`            | `coding`                                                                                                 |
| `model`           | a capable coding model, for example `claude-sonnet-5` with `provider: "claude-code"`                     |
| `budgetUsd`       | `3` per run (docs-only work)                                                                             |
| `codingProfile`   | `provider`, `repository: "your-org/your-repo"`, `baseRef` (your default branch), and `defaultTask` below |
| `schedule`        | `0 6 * * 1` with your `timezone`, set after the first manual run (`set_schedule`)                        |
| Tools, sub-agents | None                                                                                                     |
| Repository checks | May be skipped; the work is docs-only                                                                    |
| System prompt     | The architect prompt in [Architecture knowledge bundles](knowledge.md#set-up-an-architecture-agent)      |

`defaultTask`, required before a coding agent can be scheduled:

```text
Weekly knowledge review. Run the full cycle described in your instructions for
this repository. Your file changes are collected into a pull request for review;
don't try to commit or open one yourself.
```

The prompt is published once, in the knowledge guide, so this page cannot drift
from it. Copy it from there, unchanged, as the agent's `systemPrompt`.

</details>

<details>
<summary>Merge watcher (native agent)</summary>

| Setting       | Value                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `name`        | `<repo>-merge-watcher`                                                                                                         |
| `kind`        | `native`                                                                                                                       |
| `model`       | a small fast model, for example `claude-haiku-4-5`                                                                             |
| `budgetUsd`   | Sized for the architect's per-run cost: the run tree shares one budget, so at least `3` plus a little for the watcher itself   |
| Sub-agent     | `attach_subagent` with `parentAgentId` the watcher, `childAgentId` the architect, `boundName: "architect"`                     |
| Link          | `link_repository` with `access: "write"`, `triggers: ["push"]`, no `checkName`                                                 |
| System prompt | The reference watcher prompt in [Drift runs on merge](knowledge.md#set-up-the-merge-watcher), copied unchanged from that guide |

The bound name gives the watcher a `delegate_to_architect` tool, which the
reference prompt calls.

```json
{
  "agentId": "<watcher agent id>",
  "repository": "your-org/your-repo",
  "access": "write",
  "triggers": ["push"]
}
```

Only pushes to the default branch start it. If the watcher already has a run
pending or running, the next merge starts nothing; the weekly run catches up.

</details>

<details>
<summary>Reviewer knowledge step</summary>

Append the "Reviewer step" section from
[Architecture knowledge bundles](knowledge.md#reviewer-step) to the system
prompt of a code-review agent ([Code-review agents](code-review-agents.md)). No
other setting changes. It makes reviews read the bundle's index, apply the
concepts that match the changed files, and report stale citations on knowledge
pull requests as suggestions only.

</details>

### What it produces

- A weekly draft pull request that touches only `docs/knowledge/` and an
  `AGENTS.md` pointer, adding cited concepts and re-anchoring stale ones. A
  person reviews and merges it.
- After each merge that touches a concept's files, a drift run limited to the
  affected concepts, as another draft pull request.
- Reviews that cite the relevant concepts.
- Every later coding run for the repository (Recipe B) receives the knowledge
  index and base commit automatically.

Run `wardby knowledge check` locally or in CI to validate the bundle. The
format, the check's codes, and drift behavior are in
[Architecture knowledge bundles](knowledge.md).

## Recipe B: a builder per language

**What it does.** Turns an `@mention` on an issue or pull request into a draft
pull request. A native router agent reads the request and delegates to a coding
builder agent. **Trigger:** the router is linked with `mention`; only people with
write access to the repository can start it.

### The MCP ask

> For `your-org/your-repo`, create a Codex coding agent called `<repo>-builder` with a
> $5 per-run budget and a 30 minute timeout, starting from the default branch.
> Allow it to install these packages from the registry: (your dependencies).
> Then create a small native agent called `<repo>-router` with a $6 budget, attach
> `builder` to it as a sub-agent named `builder`, and link it to the repository
> with the `mention` trigger. The router should ask for details when a request is
> unclear and otherwise delegate one precise task to the builder. Never merge
> anything.

Pick the language section below for the toolchain and package settings.

### Common configuration

<details>
<summary>Router (native agent)</summary>

| Setting     | Value                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------ |
| `name`      | `<repo>-router`                                                                                        |
| `kind`      | `native`                                                                                               |
| `model`     | a small fast model, for example `claude-haiku-4-5`                                                     |
| `budgetUsd` | The builder's budget plus a little: the run tree shares one budget                                     |
| Sub-agent   | `attach_subagent` with `parentAgentId` the router, `childAgentId` the builder, `boundName: "builder"`  |
| Link        | `link_repository` with `access: "write"`, `triggers: ["mention"]` (one `mention` agent per repository) |

```json
{
  "agentId": "<router agent id>",
  "repository": "your-org/your-repo",
  "access": "write",
  "triggers": ["mention"]
}
```

System prompt:

The prompt is published once, in the [builder-agent help article](../help/builder-agent.md#router-prompt). Copy it unchanged as the agent's `systemPrompt`.

The router's final reply is posted where the mention was, so never instruct it
to include secrets or internal details. See
[What the mention agent receives](code-review-agents.md#what-the-mention-agent-receives).

</details>

<details>
<summary>Builder (coding agent) fields that matter</summary>

| Field (`codingProfile`)       | What to set                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model` (agent field)         | A capable coding model the chosen provider supports, for example `gpt-5.6-terra` with `codex` or `claude-sonnet-5` with `claude-code`; a mismatch is refused                                                                                                                                                                                                                                      |
| `provider`                    | `codex` or `claude-code`; the agent's `model` must be one that provider supports                                                                                                                                                                                                                                                                                                                  |
| `repository`                  | `your-org/your-repo`; your linked GitHub account needs write access                                                                                                                                                                                                                                                                                                                               |
| `baseRef`                     | The branch runs start from, usually your default branch                                                                                                                                                                                                                                                                                                                                           |
| `toolchain`                   | `node` or `node-python` (per language below)                                                                                                                                                                                                                                                                                                                                                      |
| `toolchainVersion`            | `"3.12"` for `node-python`; omit for `node`                                                                                                                                                                                                                                                                                                                                                       |
| `packageAllowlist`            | Top-level packages per ecosystem (`npm`, `pypi`). Needs `packages:approve` or `agents:admin`                                                                                                                                                                                                                                                                                                      |
| `packagePolicy`               | Optional `minReleaseAgeDays` (0 to 30)                                                                                                                                                                                                                                                                                                                                                            |
| `services`                    | Catalog service names the agent may start, for example `["postgres"]`; see [Services](coding-services.md)                                                                                                                                                                                                                                                                                         |
| `protectedPaths`              | Globs a run may not change, for example `[".github/**", "CODEOWNERS"]`. `.wardby/**` is always protected except `.wardby/services.yaml`                                                                                                                                                                                                                                                           |
| `timeoutSec`                  | 60 to 7200; for example `1800`                                                                                                                                                                                                                                                                                                                                                                    |
| `workerImageRef`              | Digest-pinned custom image; needs `agents:admin` (see "Other languages")                                                                                                                                                                                                                                                                                                                          |
| `defaultTask`                 | Needed only to schedule the agent                                                                                                                                                                                                                                                                                                                                                                 |
| Agent `budgetUsd`             | Per-run budget, reserved at dispatch, for example `5`                                                                                                                                                                                                                                                                                                                                             |
| Agent `allowedOverrunPercent` | Optional whole percent (0 to 100, default 0) beyond `budgetUsd`, for example `10`. On a coding agent it raises each run's limit; on a lead agent that delegates, it raises its run tree's ceiling for coding sub-agents. It is never reserved: a run is topped up past its base only from room its budget group and run tree have when it needs it. Native runs' own model calls are not affected |

To allow a small overrun on an existing coding agent, call `update_agent`
(it needs the same permission as changing `budgetUsd`):

```json
{ "id": "<coding agent id>", "allowedOverrunPercent": 10 }
```

See [Budgets](coding-agent-setup.md#budgets).

The agent's `systemPrompt` is placed ahead of each request as standing
instructions. The template below is generic.

</details>

<details>
<summary>Builder system prompt template</summary>

The prompt is published once, in the [builder-agent help article](../help/builder-agent.md#builder-prompt), so this page cannot drift from it. Copy it unchanged as the agent's `systemPrompt`.

Adjust the numbered rules to your project; keep rules 1, 5, and 6.

</details>

Package error codes are in [Installing packages in coding runs](coding-packages.md).
Make sure the repository's `AGENTS.md` lists the test and lint commands, because
the builder takes them from there.

### Node / TypeScript

Use the stock worker image: `toolchain: "node"`, no `toolchainVersion`. The
agent runs `npm ci` or `npm install` through the registry proxy, so enable the
packages your project needs (top-level entries only; the dependency graph is
added automatically):

```json
{
  "provider": "codex",
  "repository": "your-org/your-repo",
  "baseRef": "main",
  "toolchain": "node",
  "timeoutSec": 1800,
  "packageAllowlist": {
    "npm": ["react@^19", "vitest", "@testing-library/*"]
  },
  "packagePolicy": { "minReleaseAgeDays": 3 },
  "protectedPaths": [".github/**", "CODEOWNERS"]
}
```

Test commands come from `AGENTS.md` (for example `npm test` and `npm run lint`).
Lockfile installs are verified against the registry before npm runs; see
[Installing packages in coding runs](coding-packages.md).

### Python

Use the `node-python` toolchain with version `3.12`, which adds Python 3 with
`pytest` and `ruff` next to Node. Pip installs go through the registry proxy
into a virtual environment, and only wheels are served (source distributions are
refused), so allow packages that publish wheels. Extras such as `[binary]` are not accepted in an allowlist entry; list the wheel package's own name instead (`psycopg-binary`, not `psycopg[binary]`):

```json
{
  "provider": "codex",
  "repository": "your-org/your-repo",
  "baseRef": "main",
  "toolchain": "node-python",
  "toolchainVersion": "3.12",
  "timeoutSec": 1800,
  "packageAllowlist": {
    "pypi": ["flask>=3", "sqlalchemy>=2", "psycopg-binary>=3"]
  },
  "services": ["postgres"]
}
```

`services` is optional. When the tests need a database, commit
`.wardby/services.yaml` to the base branch:

```yaml
services:
  postgres: "16"
```

Each run then gets a fresh, empty PostgreSQL instance and a `DATABASE_URL`
variable; say so in `AGENTS.md` so tests read it. See
[Services for coding runs](coding-services.md) for the catalog, variables, and
errors. For Claude Code on `node-python`, the operator also sets
`CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON_3_12` (see
[Coding-agent setup](coding-agent-setup.md)).

### Other languages (Go, Java, Rust, ...)

Wardby ships worker images only for `node` and `node-python`. For any other
toolchain, build your own image on Wardby's driver base image and point the
agent at it with `workerImageRef`, a digest-pinned reference (a mutable tag is
rejected). Setting it needs the `agents:admin` scope and the admin role. The
Dockerfile shape, the driver image, and what Wardby does and does not verify are
in [Bring-your-own worker images](coding-worker-byo-images.md). For a Claude
Code agent, build the image on the release's tool runner image instead; see
[Codex and Claude Code](coding-worker-byo-images.md#codex-and-claude-code).

```json
{
  "provider": "codex",
  "repository": "your-org/your-repo",
  "baseRef": "main",
  "toolchain": "node",
  "workerImageRef": "registry.example.com/your-org/worker-go@sha256:<64 hex>",
  "timeoutSec": 1800
}
```

`toolchain` is still required; the worker image's own toolchain is what runs.

What the package registry covers: only **npm and PyPI** are mediated. A Go,
Maven, Cargo, or other ecosystem has no registry proxy, and the worker has no
direct network access, so those dependencies must be baked into your image or
already vendored in the repository. The registry still applies to any npm or
pip use inside the same run, and `packageAllowlist` has no entry for other
ecosystems. If services are allowed, the image must be built on driver v11 or
later.

### Fanning out to several builders

A router delegates once per run by default: it routes a request to exactly one
sub-agent and never retries into a second. To have one native agent split a
request across several repositories, attach one builder per repository and set
the lead's `maxDelegationsPerRun` (1 to 20) with `create_agent` or
`update_agent`:

```json
{ "id": "<lead agent id>", "maxDelegationsPerRun": 6 }
```

- A run delegates to each sub-agent and repository at most once: a second call
  to the same sub-agent in the same run (for a coding sub-agent with a list of
  repositories, in the same repository) is refused with `already_dispatched`.
  A delegation waiting for budget (see below) also holds its place against
  `maxDelegationsPerRun`: a call beyond the limit is refused with
  `already_dispatched` and a message naming both counts, e.g. "This run
  reached its limit of 6 delegations: 4 made and 2 waiting for budget."
- By default the calls run one after another, in the order the lead makes
  them. To run them at the same time, also set `parallelDelegations`:

  ```json
  { "id": "<lead agent id>", "maxDelegationsPerRun": 6, "parallelDelegations": true }
  ```

  Only the **consecutive** `delegate_to_*` calls of one model turn start
  together: `[delegate_a, delegate_b]` starts both at once, but
  `[delegate_a, jira_comment, delegate_b]` runs `delegate_a`, then the
  `jira_comment` call, then `delegate_b` one at a time — nothing is
  reordered, and a non-delegation call between two delegations splits them
  into separate steps. The lead gets every call's result, in the same order
  the calls were made, before its next turn. Tell the lead to make all of
  its independent delegations consecutively, in one turn, with no other
  tool call between them. A prompt that asks for delegations "in dependency
  order", one per turn, still runs them one after another. Use
  `parallelDelegations` only when every builder's task already carries the
  whole cross-repository contract, so no builder needs another's output.

- With `parallelDelegations`, builders compete for coding slots: runs beyond
  `CODING_MAX_CONCURRENT` (or beyond a Kubernetes quota set with
  `KUBERNETES_RESOURCE_QUOTA`) wait in the queue and start as others finish.
  A builder that waits longer than `CODING_QUEUE_TIMEOUT_SEC` fails with
  `coding_queue_timeout`, and the lead sees that in its result.
- Each coding sub-agent's result tells the lead its `status`, its summary
  (`finalText`), cost and tokens, and, when it opened or pushed to a pull
  request, `pullRequest` (`outcome` `opened` or `updated`, `repository`,
  `number`, `url`) taken from Wardby's own record of the run. A failed builder's
  result also carries `errorCode`, the leading code of its error (such as
  `coding_queue_timeout`); the full error stays on the run (`get_run`). A lead
  prompt can ask the agent to report those links and codes.
- The whole run tree shares one budget: give the lead a `budgetUsd` that
  covers every builder it may start, plus its own planning. Builders started
  together each reserve their own `budgetUsd` up front, so the ones admitted
  last get what the earlier ones leave. A builder admitted after the tree's
  budget is spent waits for a still-running sibling to finish and free its
  reservation, then retries — up to its own normal wait bound, so the total
  wait can run to roughly twice that bound before it gives up. With no
  sibling still running, it is refused immediately with `run_tree_exhausted`.
  The check behind that wait is an estimate, so a retry can still end in the
  same refusal. Size the lead for the sum of its builders' budgets.
- Each builder works only in its own repository and can't see the others, so
  the lead's task to each one must carry everything that crosses a repository
  boundary (routes, field names and types, error codes), word for word the same.
- Wardby adds a **Related pull requests** section to each pull request the
  builders open, listing the others with links, states (open, draft, merged,
  closed) and the originating issue. With a Jira or GitHub issue, the list
  covers every pull request recorded for that issue in any run. When no pull request in the
  set carries a `mergeOrder` (see below), open ones are numbered as a
  **Suggested merge order** — the order the lead delegated in, not a
  guarantee. When any pull request in the set carries one (open, merged or
  closed), the open ones that have a `mergeOrder` are numbered under
  **Merge order (set by the delegating agent; equal steps can merge in either
  order)** and labelled "step k of n" (equal values share a step), and any
  open pull request without one is listed after under **Not ordered**. If
  only merged or closed pull requests carry a `mergeOrder`, the open ones are
  all listed under **Not ordered**, with no **Merge order** heading. Steps
  are counted over the whole set, merged and closed pull requests included,
  so a label stays the same as earlier steps merge. Merged and closed pull
  requests are always listed separately as context, with their step label
  when they have one. A pull request lists the ones opened before it as
  soon as it is opened; when the lead run finishes, and whenever a later run
  pushes to one of them, every open one is rewritten with the full list. Text
  you add inside the section is replaced; the rest of the description is not
  touched. Only pull requests the App opened and that are still open are
  edited. With Wardby 0.6.0 or later, a reviewer linked to one of these repositories
  also holds its review of such a pull request until the lead run finishes,
  however it ends, so every pull request of the request is open by the time
  any of them is reviewed. When the lead finishes normally the section above
  has been rewritten by then; when it is ended another way (for example,
  cancelled), reviews start without that rewrite, and reviewers use
  `repo_pr_read`'s `relatedPullRequests` either way — see
  [Reviewing a pull request a delegated run
  opened](code-review-agents.md#reviewing-a-pull-request-a-delegated-run-opened).
- When the lead was started by a mention or a Jira event, a fresh coding
  sub-agent run gets the lead's original request (the issue or pull request,
  the request comment, and their title and description) appended to its task
  as untrusted context, so a lead prompt does not need to copy the issue body
  into the delegated task: describe the change and let wardby hand over the
  original. See
  [the coding task](coding-worker-isolation.md) for the framing and the 64 KiB
  budget it is cut to.
- Each `delegate_to_<name>` call to a coding sub-agent can carry a
  `mergeOrder`: an integer from 1 to 99, where 1 merges first. Give a
  repository that other repositories' changes depend on a lower number than
  the ones that call it — for example a service `1`, the API in front of it
  `2`, the client `3` — and give two changes the same number when there is no
  order between them. Set it whenever one change spans several repositories
  and the pull requests must land in a particular sequence; leave it unset
  and the set keeps the delegation-order "Suggested merge order" above. A
  native sub-agent has no pull request to order, so it ignores `mergeOrder`
  and the tool result notes that it did. Each pull request shows the value
  most recently set for it, by the run that opened it or a later
  continuation of it: a `continuePriorRun` call that omits `mergeOrder`
  keeps that value, and one that sets `mergeOrder` replaces it. A
  bad value (not an integer, or outside 1-99) is refused as a tool error
  rather than silently ignored.
- With Wardby 0.6.0 or later, once a set has more than one distinct
  `mergeOrder`, each open or draft pull request Wardby opened in it also
  gets a check run named exactly `wardby merge order`: `in_progress` while
  an earlier step hasn't merged, `success` once every earlier step has
  (or there is none), and `failure` if an earlier step was closed without
  merging. Above the set's lowest step, a would-be `success` stays
  `in_progress` ("waiting for the delegating run to finish") while the
  delegating (lead) agent's run is still running — it may still add or
  reorder steps. A coding run that continues one of the pull requests on
  its own (a review fix round, an `@` mention) never holds it. Posting it never
  blocks a merge by itself: add `wardby merge order` as a required status
  check in branch protection to gate on it. See
  [The wardby merge order check](../help/merge-order-check.md).
- With Wardby 0.7.0 or later, set `markReadyWhenPassing: true` on the
  lead's write link (`link_repository`) to have Wardby mark the draft pull
  requests its builders open ready for review once they pass, instead of
  leaving that to a person; the coding builders need no link of their own.
  With a `mergeOrder` set, a later step only becomes ready this way once the
  `wardby merge order` check above reports `success` on it — that is, once
  the steps it depends on have merged. See [Mark ready
  when passing](code-review-agents.md#mark-ready-when-passing-markreadywhenpassing).
- The section, and the follow-up hints below, list every pull request in the
  set by repository name and number. A request that spans repositories of
  different visibility can therefore show a private repository's name in a
  public repository's pull request: if you mix public and private
  repositories, keep that work in separate requests (separate Jira issues, or
  separate lead agents).

#### One coding agent, several repositories

Instead of one builder per repository, give one coding builder a list: its default in
`codingProfile.repository`, and each other repository with `link_repository`
(`access: "write"`, no triggers). The lead then names the repository on each
call, and may delegate to the same builder once per repository:

```json
{ "task": "Add the /quotes endpoint the client will call.", "repository": "your-org/api", "mergeOrder": 1 }
```

```json
{ "task": "Add the quotes page that calls /quotes.", "repository": "your-org/web", "mergeOrder": 2 }
```

Set `maxDelegationsPerRun` (up to 20) for the number of calls, and use
`mergeOrder` where the pull requests must land in order. A call without
`repository` is refused with `repository_required` when the builder has extra
repositories (unless it continues a prior run with `continuePriorRun`), and a
repository not on the list with `repository_not_listed`. A native sub-agent
refuses `repository` with `repository_requires_coding_agent`. The lead sees the
list in the tool definition only when it has the same owner as the builder, or
another owner with execute access to a builder that sets
`allowWebhookTaskOverride`. All repositories share the builder's toolchain,
budget and prompt.

Being on the list lets a run work in a repository; it starts nothing there. Link
the lead and the reviewer on each listed GitHub repository with the triggers
they need, or a pull request opened there gets no review, mention follow-up, fix
round or mark-ready.

#### Follow-ups across the set

A human-triggered follow-up task (an `@<app-slug>` mention, or a Jira issue
event — never an automatic review fix round) lists every open sibling pull
request in the set, each as `owner/name#n (url): … pass continuePriorRun set
to exactly "<run id>"`. Recommend this line in your lead agent's own prompt
too:

    Continue the pull request you were asked about, and any listed open
    sibling the change requires; never open a new pull request in a
    repository that already has an open sibling for this request.

The usual delegation rails still apply on top of this: `maxDelegationsPerRun`
caps calls per run; a run delegates to each sub-agent and repository at most
once, and a second such call is refused with `already_dispatched`; dispatch
re-checks every
`continuePriorRun` id (refusing with `continuation_refused` when this
deployment can't continue the run it names — for example it belongs to a
different owner's agent); every push to a sibling pull request still gets its
own review; and fix rounds stay capped and run one at a time per pull
request. A continuation whose pull request has since been merged or closed
fails with category `continuation_closed` and pushes nothing — see
[Continuation's pull request is no longer open](../help/errors/continuation-closed.md).

#### Limits

- If two executions of one delegation step overlap (for example a stalled
  process and the process that took the run over) and the call id is already
  held by a run of a different sub-agent, the call returns
  `delegation_conflict` to the lead without starting a run or failing it; see
  [Delegation conflict](../help/errors/delegation-conflict.md).
- Cancelling the lead run does not stop a native sub-agent that is already
  running; it keeps running to completion. A coding sub-agent is stopped.
- If Wardby restarts mid-batch, the batch's delegation calls replay and each
  one already dispatched reports `already_dispatched`, so the lead does not
  get those sub-agents' results. A native sub-agent that was running stops
  with the restart and is marked `lost`, as is a coding sub-agent whose
  replica crashed. Check the run tree with `get_run` and re-trigger the lead.
- The lead's own remaining (unspent) budget is not reserved against its
  children's dispatch, so give the lead's `budgetUsd` headroom beyond the
  plain sum of its builders' budgets, not just that sum exactly.
- With nested fan-out — a native sub-agent that itself has
  `parallelDelegations` and delegates further — two branches dispatching at
  the same time can briefly both see the same remaining run-tree budget and
  both be admitted against it.

### Fork sync: one coding agent, git history and a remote

A scheduled agent can keep a fork up to date with its upstream. It needs Wardby
0.9.13 or later. The recommended setup uses
[git history](coding-agent-setup.md#git-history-in-a-run), so the sync is a real
`git merge` and its merge commit moves the merge base forward: the next run only
merges what is new.

1. **The agent.** A coding agent with `codingProfile.repository` set to
   `your-org/your-fork`, a `defaultTask` (needed to schedule it) and
   `gitHistory: { "depth": "full" }`. Codex and Claude Code both have git in
   their standard images; a custom `workerImageRef` image needs `git` and, for
   Codex, `driver-v31` or later.
2. **The upstream as a remote**, read-only and in the default set:

   ```json
   {
     "agentId": "<agent id>",
     "repository": "upstream-org/upstream",
     "access": "read",
     "name": "upstream",
     "ref": "main",
     "inDefaultSet": true,
     "as": "remote"
   }
   ```

   The commit appears as the remote ref `upstream/main`.

3. **The task** (`defaultTask`), in your own words, says: run
   `git merge upstream/main`, resolve every conflict by reading both sides
   (never leaving conflict markers), run the fork's tests, and commit. No marker
   file is needed.
4. **Schedule it** with `set_schedule`, for example `0 6 * * 1` with your
   `timezone`. A scheduled run is top-level, and its pull request appears in
   `run_completed.pullRequests`, so a run hook can post it to a channel.

The run opens one pull request in the fork whose commits are the agent's merge
commit and fix-ups, with upstream's commits as parents of the merge. Commit
authors become `Wardby`. Review the first runs by hand. See also the
[fork-sync help article](../help/fork-sync.md).

#### Without git history: three folders

If git is not available in your agent's image, or you prefer not to turn history
on, use two read-only folders and a marker file instead.

The run holds three copies of code, with no git history:

| Folder            | What it is                                         | Access    |
| ----------------- | -------------------------------------------------- | --------- |
| `/workspace`      | the fork, `your-org/your-fork`, on its base branch | writable  |
| `/repos/base`     | `upstream-org/upstream` at the last-synced commit  | read-only |
| `/repos/upstream` | `upstream-org/upstream` at its `main`              | read-only |

The fork keeps a one-line marker file at its root, `upstream-sync`, holding the
upstream commit the fork was last synced to: a full 40-hex commit SHA (or a
release tag that never moves), never a branch. The sync never
needs history: it merges each changed file three ways from the fork's version,
the last-synced version and the new upstream version, then moves the marker.

1. **The agent.** A coding agent with `codingProfile.repository` set to
   `your-org/your-fork` and a `defaultTask` (needed to schedule it).
2. **Two read links to the same upstream repository** under different names,
   both in the default set:

   ```json
   {
     "agentId": "<agent id>",
     "repository": "upstream-org/upstream",
     "access": "read",
     "name": "base",
     "ref": { "fromFile": "upstream-sync" },
     "inDefaultSet": true
   }
   ```

   ```json
   {
     "agentId": "<agent id>",
     "repository": "upstream-org/upstream",
     "access": "read",
     "name": "upstream",
     "ref": "main",
     "inDefaultSet": true
   }
   ```

   `base` reads its commit from the fork's `upstream-sync` file at dispatch, so
   it follows the marker with no change to the agent. The first time, create
   the marker in the fork with the commit your fork currently matches. If the
   file is missing or does not hold a valid commit, the run is refused with
   `repository_ref_unreadable` and nothing starts.

3. **The task** (`defaultTask`), in your own words, says:
   - compare `/repos/base` with `/repos/upstream` and list the files that
     changed upstream;
   - for each, merge it three ways into the fork's file at `/workspace`;
   - resolve every conflict by reading both sides, never leaving conflict
     markers;
   - write `upstream`'s full commit SHA into `upstream-sync` as a single line.
     The run's task text carries one line per extra repository, giving its
     folder, repository, full 40-hex commit and access (for example
     `Extra repository /repos/upstream: upstream-org/upstream at <commit>, read-only.`);
     the agent copies the value from there. Never write a branch name such as
     `main`: the next run would then read `base` at the same commit as
     `upstream`, see no changes, and the fork would silently stop syncing;
   - run the fork's tests.

4. **The merge command.** Use
   `git merge-file <fork file> <base file> <upstream file>`, which writes the
   merged result into the fork file and exits non-zero while conflicts remain.
   Both Codex and Claude Code's tool runner have git. Alternatively,
   `diff3 -m -E <fork file> <base file> <upstream file>` prints the merge
   (redirect it into the fork file) and exits 1 when conflict markers were
   written. State the one you want in the task.
5. **Schedule it** with `set_schedule`, for example `0 6 * * 1` with your
   `timezone`. A scheduled run is top-level, and its pull request appears in
   `run_completed.pullRequests`, so a run hook can post it to a channel.

The run opens one pull request in the fork. The read-only folders are not
collected or pushed. Keep the budget generous enough for a large upstream
change, and review the first runs by hand. See also
[Several repositories in one run](coding-agent-setup.md#several-repositories-in-one-run).

### Together with Recipe A

Coding runs automatically receive the repository's knowledge index and base
commit when `docs/knowledge/index.md` exists on the base branch
([how coding runs use the bundle](knowledge.md#how-coding-runs-use-the-bundle)),
so the builder works from recorded pitfalls and invariants. Recipe A keeps that
bundle current.

### What it produces

A mention from someone with write access gets a "Working on it" status comment
from the App. The router either asks a question or delegates, the builder
pushes a unique branch and opens at most one draft pull request, and the App
edits the status comment with the pull request link or the failure. The
link carries ⚠️ instead of ✅ when any of the builder's own checks failed in
the run; the pull request description says which. A deliberate test-first run
(reported `expected_failure`, or labelled "before fix") doesn't count as a
failure, and a check the builder couldn't run is reported as skipped; see
[Run status comments](../help/status-comments.md#checks-a-coding-run-reports). A person
reviews and merges; Wardby never merges for you. A later mention on that pull
request continues the same branch.

When a mention run finishes without opening a pull request or failing a
sub-run and its reply is longer than about 2,000 characters (for example a
plan), the status comment does not cut the reply short. It says "✅ Finished
without opening a pull request. The full reply follows in the next
comment(s)." (in a review thread: "...follows in this pull request's
conversation."), and the reply is posted in up to four numbered comments
("Reply, part i of n") of about 60,000 characters each, split at headings,
paragraphs or lines. Anything beyond four parts is cut with a note; the full
text stays on the run (`get_run`, `finalText`). `@`-mentions in the reply are
defused. Each part is posted once; if one cannot be posted, the rest are
skipped. Shorter replies, and runs that opened a pull request or had a failed
sub-run, keep the status comment that quotes up to 2,000 characters.

## Recipe C: a document loop with labels

A router, a writer and a QA agent keep a loop of documents moving, and the
router's labels say where each document stands. It uses
[review states](documents.md#review-states), [loop labels](documents.md#loop-labels)
and the [review routing](documents.md#review-routing) feature, so it needs
Wardby 0.12.0 or later.

### The ask

> Set up a document loop. Create a native agent `spec-router` with `router: true`,
> `documentTools` with write access and a description "Runs the spec loop". Create
> two native agents with `documentTools` write access, `spec-writer` and
> `spec-qa`, and attach them to the router with `attach_subagent`. Give the
> router these loop labels and a 3 working day waiting threshold.

### The router's configuration

```json
{
  "router": true,
  "waitingThresholdDays": 3,
  "loopLabels": [
    { "name": "Drafting", "superState": "working" },
    { "name": "QA: Fail", "superState": "working" },
    { "name": "QA: Pass", "superState": "waiting" },
    { "name": "Signed off", "superState": "closed", "outcome": "accepted" },
    { "name": "Superseded", "superState": "closed", "outcome": "replaced" }
  ]
}
```

Send it with `update_agent`. Each label is tied to a super state and, for
Closed, an outcome, and labels never change behaviour.

### The loop

1. A person asks the router for a spec (`request_work`). It starts `spec-writer`
   with a task. The writer creates the document in a set
   (`doc_create` `set`) and labels it `Drafting` with `doc_set_label`.
2. The writer submits it (`doc_submit_for_review`). The router is told and starts
   `spec-qa`, which reads the document and either labels it `QA: Fail` and
   comments, or `QA: Pass`. Labels clear when the document's state no longer
   fits them.
3. A person approves. The router labels it `Signed off`. When QA round 2
   replaces round 1, the writer passes `replaces` on `doc_create`, and the
   older document becomes **Closed · Replaced**, labelled `Superseded`.
4. Working notes the next stage reads, such as a research outline, are finished
   with `doc_finish` instead of being submitted.

The work index filters on a label (`label`), and a Waiting document past three
working days is highlighted.

To show each set by its stage on the issue view instead of its long set name,
the router's owner declares the stages in order with `update_agent`
`loopStages` (for example `["Brief", "Spec", "QA"]`), and the router passes
`stage` with `set` on `doc_create`. Keep the feature in the set name: the
router still matches on it. See [Stage labels](documents.md#stage-labels). To let `spec-qa` close low-risk gates itself, see
[Agent levels and gate tiers](../help/agent-levels-and-gate-tiers.md): the
router's owner sets `levelRules` and `gateKinds`, and every agent close is
spot checked at the rate the owner chooses.

## Recipe D: research reports

Some questions are answered by reading code, not changing it: where a feature
lives, what an upgrade would touch, how a service is wired. A coding agent in
**report mode** answers them as Wardby documents nobody has to approve. Needs
Wardby 0.12.0 or later.

### One source: a coding agent in report mode

> For `your-org/your-repo`, create a Codex coding agent called `<repo>-researcher`
> with a $3 budget. Give it `planDocument` with `review: "none"` and
> `pin: true`. It answers questions about the code and changes nothing.

```json
{
  "codingProfile": {
    "repository": "your-org/your-repo",
    "planDocument": { "store": "wardby", "review": "none", "pin": true }
  }
}
```

Each run on an issue (or with `planNumber` from a lead) writes its findings to
`/tmp/wardby-plan` (`plan.md` first, more `*.md` files as needed). Wardby
publishes them as a report: every document **Finished by author**, never in a
Waiting list, never built from, and `plan.md` pinned to the issue's project page.
A later run on the same number versions the documents, which stay finished. See
[report mode](coding-agent-setup.md#plan-documents).

### Several sources: a native lead writes its own document

When the answer needs more than one repository, or the repository plus other
material, let a native lead do the synthesis:

> Create a native agent `<repo>-analyst` with `documentTools` write access. Attach
> `<repo>-researcher` to it as a sub-agent named `researcher`. For a question,
> delegate one precise search to the researcher per source, read the reports it
> publishes, then write one document of your own with `doc_create` that answers
> the question with links to the reports, and finish it with `doc_finish`.

The lead's own document is working material it finishes itself
([Finishing and replacing](documents.md#finishing-and-replacing)); the
researcher's reports are its inputs, linked from it. Nobody is asked to review
either. Use a planner with `review: "required"` instead when a person must
decide before anything is built.

## Prompt history and rollback

Every change to an agent's system prompt is kept as a numbered, unchangeable
version; the newest always equals the live prompt. A version is added by
`create_agent`, by `update_agent` with a changed `systemPrompt`, by a restore, by
the CLI and by an import that creates the agent. Existing agents start with
their current prompt as the first version. Saving identical text adds nothing.
Only the prompt is versioned, not the model, budget or schedule.

| Tool                           | Scope          | What it does                                                                     |
| ------------------------------ | -------------- | -------------------------------------------------------------------------------- |
| `list_agent_prompt_versions`   | `agents:read`  | Metadata per version, newest first (`limit` 50 by default, 200 at most), no text |
| `get_agent_prompt_version`     | `agents:read`  | One version's text in `systemPromptText`, with the agent's secret values masked  |
| `restore_agent_prompt_version` | `agents:write` | Makes an earlier prompt live as a new version "Restored v<N>"                    |

Pass `promptSummary` (1 to 200 characters) to `update_agent` to label the version
it records. `restore_agent_prompt_version` takes `versionNumber` and a required
`baseNumber` (the latest version you saw); it answers
`agent_prompt_version_conflict` if the prompt changed since,
`agent_prompt_version_is_latest` if that text is already live, and
`agent_prompt_version_not_found` for an unknown number. Stored text is raw, like
the live prompt, so a restore puts back exactly what ran; text returned by
`get_agent_prompt_version` is masked. History has no retention limit and is deleted
with the agent. Runs do not record which version they used.

## Next steps

- [Architecture knowledge bundles](knowledge.md)
- [Code-review agents](code-review-agents.md)
- [Coding-agent setup](coding-agent-setup.md)
- [Models and pricing](models.md)
