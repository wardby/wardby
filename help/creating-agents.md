---
id: creating-agents
title: Choose a native or coding agent
summary: Decide whether a task should run as a native Wardby agent or an isolated Codex or Claude Code coding agent.
audience: developer
tags: [agents, native-agents, coding-agents, codex, claude-code, schedules, set_schedule]
appliesTo: >=0.2.1
group: Agents
---

# Choose a native or coding agent

Create a **native agent** when Wardby should run a model with explicit,
attached capabilities to produce a bounded operational result. Create a
**coding agent** when the task must inspect and change a Git repository, run
project checks, and optionally open a draft pull request.

| Choose       | Best for                                                                             | Execution model                                                                                    | Typical result                                                     |
| ------------ | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Native agent | Review, triage, analysis, reporting, workflow coordination, and API-backed tasks     | Wardby's managed native run loop with only its attached tools, secrets, datastores, and sub-agents | A structured result, report, decision, or bounded follow-up action |
| Coding agent | Repository changes, tests, dependency updates, implementation work, and PR revisions | An isolated Codex or Claude Code worker with a trusted proxy and Git finalization                  | No changes, a bounded result, or one controlled draft pull request |

How a coding run names its pull request and commits is in
[Pull request titles and commit messages](help://pull-request-titles).

## Start with a native agent

Native agents are the default when a task does not need a full repository
workspace. Give the agent a narrow purpose, model, per-run budget, and only the
tools or data it needs. Attach schedules or webhooks when the work should run
without a person starting it manually.

Examples include an architecture reviewer that writes findings to a datastore,
a release monitor that investigates an alert, or a triage agent that turns
incoming information into a report for a person to act on.

From 0.11.3 a native agent also has a run time limit, `timeoutSec` (default
1800 seconds, 60 to 3600): a run still going after that long, counted from when
it was created, fails with
[`native_run_timeout`](errors/native-run-timeout.md) (in a sandbox,
[`native_sandbox_deadline_exceeded`](errors/native-sandbox-deadline-exceeded.md)).
Set it with `create_agent` or `update_agent`. A coding agent's limit is
`codingProfile.timeoutSec` instead. People with execute access can join a
running native agent run and talk to it; see
[Join a running run](join-runs.md).

## Use a coding agent for repository work

Coding agents use a `codingProfile` that selects Codex or Claude Code and names
the authorized repository. They run in isolated workers; Wardby keeps provider
credentials and the GitHub App private key in trusted components. A coding run
can change a checkout and run approved checks, but trusted finalization is what
validates the result, pushes a controlled branch, and opens a draft pull
request. It never auto-merges.

Before creating one, configure immutable worker images, the selected launcher,
the trusted coding proxy, and a narrowly installed GitHub App. The agent owner
must have the required repository access, or an administrator must explicitly
approve the repository.

A Claude Code agent can also keep a redacted transcript of each run with
`codingProfile.sessionResume`, and continue a run on your machine with
`get_run_transcript` and `npx @wardby/cli@latest resume`; see
[Resume a run locally](../docs/coding-agent-setup.md#resume-a-run-locally)
(from 0.7.0, the `resume-runs-locally` help article).

## Choosing a model

Both agent types take a `model` field naming an entry in wardby's model
catalog. Run `list_models` to see which ids this deployment knows about and
what each costs; `get_model` shows one entry in full. `create_agent` and
`update_agent` always refuse a `model` that isn't in the catalog or that an
admin has disabled. For a native agent, they also refuse a model whose
provider has no credentials configured for native runs here (such a model
shows `routable: false` in `list_models`). A coding agent's model isn't checked against
`routable` at all — a coding run uses the coding proxy's own credentials
instead, so confirm those are configured for Codex or Claude Code
separately; a missing one fails the run itself at dispatch, not
`create_agent`/`update_agent`. See [Models and pricing](models.md) and
[Model not available](errors/model-unavailable.md).

A prompt change you regret can be rolled back: see
[Agent prompt history and rollback](agent-prompt-history.md).

## Run it on a schedule

Give an agent a cron schedule with `set_schedule` (`agentId`, `schedule` such
as `0 6 * * 1`, and `timezone`), and turn it off with `disable_schedule`. A
coding agent needs a `codingProfile.defaultTask` first, since a scheduled run
has no one to pass a task. A native agent's system prompt is its task. Trigger
the agent once with `trigger_agent` and check the result before scheduling it.

A new schedule first fires at its next window after you set it, never for a
window that already passed. A schedule of `0 6 * * 1` set on a Wednesday
first runs the following Monday, so a manual run just before scheduling isn't
followed by a duplicate. Changing the expression or timezone, or turning a
disabled schedule back on, starts it again from that moment. If the scheduler
was down and missed windows, it runs only the latest one, once.

Schedules fire only while a Wardby scheduler runs: `wardby serve`, or
`wardby scheduler` next to `wardby mcp`. On a quickstart install, start
`npx @wardby/cli@latest scheduler` from the project directory and keep it
running; the MCP server your assistant starts never fires schedules. See
[Operate managed agents](operating-agents.md).

## Decision checklist

Choose a native agent when all of these are true:

- The task can be completed with a narrow set of attached tools or data.
- A repository checkout, shell-based project setup, and code changes are not
  required.
- The intended output is an analysis, report, decision, or controlled API
  action.

Choose a coding agent when any of these are true:

- The agent must edit a repository or execute the project's test suite.
- The reviewable outcome should be a branch or draft pull request.
- The task needs a coding-agent builder such as Codex or Claude Code inside an
  isolated workspace.

Do not use a coding agent merely because a task is complex. Start with the
least powerful execution model that can safely produce the required outcome.
A coding agent can also keep a repository's architecture knowledge current; see
[Set up an architecture agent](help://architecture-agent) and
[Architecture knowledge bundles](help://knowledge).

For an `@mention` builder with a router, see [Agent recipes](help://agent-recipes) and
[Builder and router prompts](help://builder-agent).

A coding or review agent can also use a git folder on the wardby host instead of a
GitHub repository; see [Use local git repositories](local-repositories.md).

Read [Connect GitHub repositories](github.md) and
[Troubleshoot coding workers](troubleshooting/coding-workers.md) before
enabling repository-changing work.
