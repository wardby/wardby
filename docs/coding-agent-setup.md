# Local coding-agent setup

This setup starts a dedicated, trusted coding proxy while keeping the coding
worker untrusted and network-isolated. The proxy has the selected provider
credential and database access. A worker receives only a one-run capability
and can reach only the proxy on its internal Docker network. Claude Code uses
a second, credential-free tool-runner container for repository access; it
shares the run's network (so its package installs reach the proxy's
registry) but never holds the run capability.

## Prerequisites

- Docker Desktop is running.
- `.env.local` contains `DATABASE_URL`, `SECRET_APP_KEY`, and the credential
  for each enabled coding provider: `OPENAI_API_KEY` and/or
  `ANTHROPIC_API_KEY`.
- The local database has the current Prisma migrations applied.
- git 2.38 or newer on any machine that runs the wardby server outside the
  shipped image (follow-up runs merge the pull request's target branch with it).
- A GitHub App is installed on only the repository to be exercised. (Not needed
  for a repository on this machine; see
  [Local repositories](#local-repositories).) Grant it
  `Contents: Read and write` and `Pull requests: Read and write`; set
  `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` in `.env.local`.

GitHub documents the available App permissions in its [permissions guide](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app).
The same App can also run native agents as automated PR reviewers; see
[code-review-agents.md](code-review-agents.md) for the extra webhook
permissions and setup.

The GitHub App installation is the only step that cannot be created from this
repository. It is intentionally scoped to the test repository because a coding
run can push a branch and create a draft pull request.

Coding runs can also have services such as a PostgreSQL database next to them,
for Codex, Gemini CLI and Claude Code runs on the Kubernetes and Docker
launchers; see
[coding-services.md](coding-services.md).

## Repository authorization

A coding agent's `codingProfile.repository` must be authorized for the agent's
owner: `create_agent` and `update_agent` (when the repository changes) check
that the owner's linked GitHub account has **write** access to it, or record
an explicit admin approval (`repositoryAdminOverride: true`, `admin` role
only). Link your GitHub account once with `link_host_account` first; see
[code-review-agents.md](code-review-agents.md#who-may-give-an-agent-a-repository),
which also covers the App's callback URL and client credentials
(`GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`).

Every run checks again, before its workspace is prepared, against the agent's
current owner. A run whose owner has lost write access, unlinked their GitHub
account, or whose repository was never authorized ends `refused` with failure
category `repo_access` and nothing cloned. The check is repeated (usually from
the 5-minute cache) right before the run pushes: access lost while it worked
fails the run (`repo_access`) with nothing pushed. For a run already under way,
a transient GitHub error during either check is retried once; if it persists
the run fails with category `repo_access_unavailable` (GitHub could not be
asked — not a lost permission; re-run it later). `make_owner` to a different
owner turns an admin or grandfathered approval into a check of the new owner's
access. Coding agents must have an owner.

A continuation (`continuePriorRun`) checks separately that the pull request
it is asked to continue is still open on GitHub; one already merged or closed
fails with category `continuation_closed` and nothing pushed — see
[Continuation's pull request is no longer open](../help/errors/continuation-closed.md).
Before its agent starts, a continuation also merges the branch the pull
request currently targets, and the agent resolves any conflicts — see
[Follow-ups bring the pull request up to date](code-review-agents.md#follow-ups-bring-the-pull-request-up-to-date).
Over stdio, the local operator holds every role, so `repositoryAdminOverride`
is the way to approve a repository there.

## A coding agent's repositories

A coding agent works in a **default repository** (mounted at `/workspace`) and,
since 0.9.13, can also have more repositories in the same run, writable or
read-only, each in its own folder under `/repos/<name>`. Its list comes from
its links:

- `codingProfile.repository` is the **default** repository.
- `link_repository` adds more. A link on a coding agent takes no triggers and
  no `checkName`, and either `access: "write"` with an optional `baseRef` (the
  base branch for runs in that repository; default: the profile's `baseRef`),
  or `access: "read"` with a required `ref` (or `ref: { fromFile }`) and no
  `baseRef`. Either can also take `name` and `inDefaultSet`; see
  [Several repositories in one run](#several-repositories-in-one-run). The
  repository must be on GitHub or a `local:` path. Linking the default
  repository again as a write link is refused.
- `unlink_repository` removes one.

```json
{ "agentId": "<agent id>", "repository": "your-org/other-repo", "access": "write", "baseRef": "main" }
```

Only the agent's owner (or an admin approving explicitly with `adminOverride`)
can add a repository, and the same authorization applies as for the default;
see [Repository authorization](#repository-authorization).

The default repository of a run is chosen when the run starts and never
changes during it:

- `trigger_agent` takes an optional `repository`. Leave it out and the run uses
  the default repository. Name one that is not on the list and the call is
  refused with `repository_not_listed`. Only the agent's owner can pass
  `repository`, unless `codingProfile.allowWebhookTaskOverride` is on; anyone
  else is refused with a 403.
- A webhook body can carry `wardbyRepository` the same way (not `repository`,
  which forwarded payloads already use). A refused value is a 400
  `{ "error": "invalid_repository" }`. A webhook can carry `wardbyRepository`
  only when `codingProfile.allowWebhookTaskOverride` is on, whoever created
  the webhook. With the flag off a well-formed value is refused with 403
  `{ "error": "disabled" }`, before it is compared with the list; a malformed
  one (not a string, empty, or over 300 characters) is a 400 either way.
- A lead's `delegate_to_<name>` call takes `repository`. When the sub-agent has
  more than its default repository the call must name one, unless
  `continuePriorRun` is given: a follow-up works in the repository of the run
  it continues. Without a choice the call is refused with
  `repository_required`.

- `trigger_agent` takes `continuePriorRun` (owner only): the id of a finished
  earlier run of the same coding agent. The new run continues that run's
  branch (its pull request, or for a local repository its pushed
  `wardby/run-<id>` branch) in its repositories, so leave `baseRef` and
  `repositories` out. A refusal starts with a fixed code (`unknown_run`,
  `other_agent_run`, `not_a_coding_run`, `run_not_finished`,
  `other_repository`, `no_pull_request`, `no_pushed_branch`, `other_owner`);
  see the help article `errors/continuation-refused`. On the Substrate
  launcher with warm rounds on, the round can resume the previous round's
  workspace and session; see `substrate-warm-rounds`.
- `trigger_agent` also takes `repositories`, and a webhook body
  `wardbyRepositories`, to choose the extra repositories of one run; see
  [Several repositories in one run](#several-repositories-in-one-run).

Everything else about the agent is shared across its repositories: toolchain,
worker image, services, system prompt, budget, protected paths and the package
allowlist. If two repositories need different ones, use two agents.

Being on the list lets a run work in a repository; it starts nothing there.
Reviews, mention follow-ups, fix rounds and mark-ready route by repository and
trigger, so a pull request opened in a linked repository gets none of them by
itself. For follow-ups, link the lead and the reviewer on each listed GitHub
repository with the triggers they need.

An agent with no repository links works only in its default repository.
Changing an agent's `kind` is refused while it has write links without
triggers; unlink them first.

Every write link without triggers on a coding agent is on its list, whenever it
was made. An agent converted from native to coding can hold such links from its
native configuration: run `list_repositories` on converted agents and unlink any
repository their runs should not work in.

For the refusals, see [Repository required](../help/errors/repository-required.md)
and [Repository not on the agent's list](../help/errors/repository-not-listed.md).

### Several repositories in one run

A run always has its default repository at `/workspace`. Each extra repository
is a link on the agent and appears in the run at `/repos/<name>`. Extras are
**writable** (a write link) or **read-only** (a read link). Unless
[git history](#git-history-in-a-run) is on, no folder has git metadata, so the
run's task text carries one line per extra with its folder,
repository, full commit and access, for example
`Extra repository /repos/upstream: upstream-org/upstream at <commit>, read-only.`
A run with only its default repository gets no such lines.

**Read links.** `link_repository` with `access: "read"` adds a repository the
run can look at but never change:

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

- A read link needs a `ref`: a branch, a tag or a full 40-hex commit SHA. It
  takes no triggers, `checkName` or `baseRef`. The repository can be on GitHub
  or a `local:` path.
- The run gets one commit's files and no git history (a link with
  `as: "remote"` is the exception; see [Git history in a
  run](#git-history-in-a-run)). The commit is resolved
  when the run is dispatched and recorded on the run, so a branch that moves
  later does not change a run already started. Nothing in a read-only folder is
  collected, committed or pushed.
- The agent's owner needs read access to the repository on the host (or an
  admin approves the link with `adminOverride`), as for any link. A public
  repository is cloned anonymously when the GitHub App is not installed on it.
- Read links follow the GitHub allowlist like every link. To read another
  account's repository, add that account to `WARDBY_GITHUB_ALLOWED_ACCOUNTS`;
  an administrator's approval does not reach past it.

**`name`.** The folder name under `/repos/` and the way the run, `trigger_agent`
and delegation refer to the link. It matches `[a-z0-9][a-z0-9._-]{0,62}` and is
not `workspace`. The default is the repository's short name in lower case
(`your-org/api` is `api`). Names are unique per agent. The same repository
can be linked more than once under different names only as read links: an
agent has at most one write link per repository, and a second is refused. A
name already used by another link is
refused with `repository_name_taken`, and a name (or default name) that does
not fit the format with `repository_name_invalid`; pass an explicit `name` in
either case. See [Repository name taken](../help/errors/repository-name-taken.md)
and [Repository name invalid](../help/errors/repository-name-invalid.md).

**`ref` and `fromFile`.** Instead of a fixed ref, a read link can take
`ref: { "fromFile": "<path>" }`. The file is read from the **default
repository's** base branch when the run is dispatched and holds one trimmed
line of at most 255 bytes: a branch, a tag or a 40-hex commit SHA. A missing,
empty, too long or invalid file, or a ref that does not exist, refuses the run
before anything is created with `repository_ref_unreadable`. The message names
the link and the file's path and never the file's content. A scheduled run has
no caller to answer, so this refusal, like `repository_set_too_large` and
`coding_repositories_unsupported`, is recorded as a `refused` run with the same
message in `list_runs`, and the schedule moves on to its next time instead of
retrying. See
[Repository ref could not be read](../help/errors/repository-ref-unreadable.md).

**The default set.** A link with `inDefaultSet: true` is in every run of the
agent. A run's repositories are the default repository plus the links in the
default set. There is no "all repositories" switch, so linking a repository
never widens an existing agent's runs by itself.

**Per-run lists.** One run can name its own list of link names, which replaces
the default set for that run (`[]` means the default repository only):

- `trigger_agent` takes `repositories`. As with `repository`, only the agent's
  owner can pass it, unless `codingProfile.allowWebhookTaskOverride` is on.
- A webhook body can carry `wardbyRepositories` (up to 32 names) under the same
  `allowWebhookTaskOverride` rule as `wardbyRepository`. A refusal is a 400
  with `{ "error": "invalid_repositories" }`, and for a name or size refusal
  also `"error_description"` (`repository_not_listed`,
  `repository_set_too_large`, or `coding_repositories_unsupported` when this
  deployment's executor cannot resolve extra repositories); an unreadable ref
  is a 400
  `{ "error": "repository_ref_unreadable" }`.
- A lead's `delegate_to_<name>` call takes `repositories` when the sub-agent
  has any set-eligible link. A set or ref refusal comes back to the lead as
  `{ "error": "<code>", "message": "…" }`.
- A name that is not a set-eligible link of the agent is refused with
  `repository_not_listed`; a repeated name, or `repositories` sent with a
  continuation (a follow-up works in its run's own set), with
  `invalid_repositories`. `repositories` on a native agent is refused too.
  See [Invalid repositories](../help/errors/invalid-repositories.md).
- `repository` still chooses which writable link is the run's default
  repository at `/workspace`.

**Limits.**

- `CODING_MAX_RUN_REPOSITORIES` (default `5`) caps the repositories of one run:
  the default repository plus its extras. It must be between 1 and 17 (the
  default repository plus 16 extras); a larger value fails config load and
  stops start-up. `link_repository` refuses a default set over it, and a
  per-run list over it is refused at dispatch, both with
  `repository_set_too_large`. See
  [Repository set too large](../help/errors/repository-set-too-large.md).
- Shared across the run: the workspace disk budget (`workspaceDiskMb`) and the
  100,000-entry cap on files and folders cover all repositories together.
- Per writable repository: `VCS_MAX_CHANGED_FILES`, `VCS_MAX_DIFF_BYTES` and
  the protected paths apply to each repository's own changes.
- Only the default repository supplies `CLAUDE.md`, skills, the dependency
  cache, `services.yaml` and the knowledge index. On a Gemini CLI agent the
  extras are the CLI's included folders, so the CLI also reads any `GEMINI.md`,
  `AGENTS.md` or `CLAUDE.md` it finds in them, and a link with one of those
  names in any repository fails the run with `coding_context_file_refused`.
- `CODING_MAX_RESULT_BUNDLE_MB` (default `256`, a positive whole number, capped
  at the run's disk) caps the result bundle a git-history run returns for each
  repository; see [Git history in a run](#git-history-in-a-run). A bad value
  stops start-up.

**Publishing.** Each writable repository with changes gets its own branch
(`wardby/run-<id of the root run>`) and pull request, the default repository first and
then the extras in the order of the run's set. The pull requests list each
other in their "Related pull requests" section, and each carries its own merge
order. A run whose repositories all published (or had nothing to publish)
succeeds. If some published and others failed, the run ends **failed** with
`partially_published`: what published stays published, and the error lists
each repository as `published`, `no_changes` or the category it failed with. A
follow-up retries the failed ones. See
[Partially published](../help/errors/partially-published.md).

**Authorization.** Before the clone, and again before each push, every
repository of the run is checked against the agent owner's current access and
the link must still exist with the same access. A denial refuses the run (or
the push) with the matching `repo_access_*` code; see
[Repository access refused](../help/errors/repo-access.md).

**Follow-ups.** A follow-up, a review fix round or mark-ready always works in
the set of the run it continues, with the same names and resolved commits; it
never re-resolves refs. A follow-up can start from the pull request of any
writable repository of the set, and each repository's pull request is updated
in place (a repository that only now has changes gets a new one). Only one
follow-up runs at a time for each run, single-repository runs included: a
mention that arrives meanwhile gets a comment saying a follow-up is already
running, and the person mentions again after it finishes. This is a change for
single-repository runs, which could previously overlap. A repository other than
the default one still needs its own review link with the triggers you want
before it gets reviews or fix rounds.

**Where it shows.** `get_run` lists a run's `repositories`; `list_runs`
repository search matches any of them; the viewer and the Claude Code pane
show one pull request line for each repository changed. A top-level coding
run's own pull requests appear in `run_completed.pullRequests` and in the
finished comment, as a delegated sub-run's always did.

**Resume locally.** Local session resume maps only `/workspace`: a resumed
session sees the default repository, and `/repos/<name>` folders are not
recreated on the developer's machine. The pane lists each extra repository
with its branch or commit and a clone command instead.

For a worked example, see the fork-sync recipe in
[Agent recipes](agent-recipes.md#fork-sync-one-coding-agent-git-history-and-a-remote).

### Git history in a run

By default a run's folders hold files only and Wardby commits the agent's
changes as one commit. With `codingProfile.gitHistory` the default repository
and every writable extra get a real `.git`, so the agent can use `log`,
`blame`, `bisect`, `merge` and `commit`, and the pull request carries its real
commits, merge commits included. The motivating case is a fork sync: merge
`upstream/main`, fix the conflicts, commit; the merge commit moves the merge
base forward so the next sync only merges what is new. It needs Wardby 0.9.13
or later.

**Setting.** `codingProfile.gitHistory` is `{ "depth": <1..100000> }` or
`{ "depth": "full" }`, and `null` (the default) is off. `create_agent` and
`update_agent` take it, and `update_agent` clears it with `null`. It is stored as
`gitHistoryDepth` and `gitHistoryFull`, and `get_agent` shows those two fields
rather than `gitHistory` (full overrides depth). It is fixed at dispatch and
copied to the run, so a change applies to later runs. A numeric depth can give
somewhat more history than asked; it normally gives at least the depth, but
that is not guaranteed, so use `"full"` for fork sync.

**Remote links.** A read link with `as: "remote"` is fetched into the default
repository's `.git` instead of mounted at `/repos/<name>`. Its `name` is the git
remote name (`origin` is reserved), and its resolved commit is stored as
`refs/remotes/<name>/<label>`, where the label is the branch or tag you gave as
`ref`, or `pinned` for a 40-hex SHA or a `fromFile` ref.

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

- `as` is `"folder"` (default) or `"remote"`. A remote must be a read link on a
  coding agent, on the same host as the default repository (GitHub with GitHub,
  `local:` with `local:`); otherwise it is refused with
  `repository_remote_invalid`, at link time or at dispatch.
- A run whose set includes a remote link while `gitHistory` is off is refused
  with `repository_remote_needs_history`; a scheduled run records it as
  `refused`.
- Remote links count toward `CODING_MAX_RUN_REPOSITORIES`; allowlist, access
  checks and the other read-link rules are unchanged.
- The commit is fetched by Wardby before the run, with the same access as a
  read-only folder. A failure is `vcs_remote_fetch_failed`.

**Operator notes on remotes.**

- Merging a remote pushes that remote's history into the default repository's
  branch. If the upstream is private, its history becomes part of the fork,
  which may be public.
- Prefer a branch or tag `ref` for remote links. A remote fetched by a raw SHA
  or a `fromFile` SHA is trusted as upstream content, and its changes are not
  checked against `protectedPaths`. Only use SHAs you trust.

**What the agent gets.** The task text says the workspace has history to the
configured depth (or full), lists each remote as `<name>/<label> at <commit>`,
and says fetching and pushing are not possible, so the agent commits its work;
uncommitted changes are collected as well. Wardby builds the worker's `.git`
itself: its own config, no hooks, no remotes, no URLs and no credentials. A
worker that replaces or corrupts `.git` cannot affect Wardby's repository,
because only a validated bundle is imported.

**What is pushed.** When the run ends (also when it stops with
`budget_exhausted`), the worker returns its new commits as a bundle. Wardby
fetches it with object checks, then:

- requires at most 500 new commits per repository (`vcs_result_commit_limit`);
- requires each commit message to be at most 64 KiB and free of token-shaped
  text, as are the author and committer names and emails
  (`vcs_result_commit_unsafe`);
- requires the base to be an ancestor of the result, and every new commit's
  parents to be other new commits, the base, or a remote's fetched tip
  (`vcs_result_history_invalid`);
- refuses a bundle that is not a valid single-head bundle
  (`vcs_result_bundle_invalid`) or is larger than `CODING_MAX_RESULT_BUNDLE_MB`
  (`vcs_result_bundle_too_large`);
- refuses any commit touching a path no run collects (`node_modules`, `.venv`,
  `venv`, `__pycache__`, `.pytest_cache`, `.ruff_cache`, `.mypy_cache`, `.tox`,
  `.vite`, `.cache`, and the agent's `collectExclude`)
  (`vcs_result_path_excluded`);
- rewrites each commit with the author and committer
  `Wardby <wardby@users.noreply.github.com>`, keeping the tree, the parents, the
  message and the original author and committer dates. Signatures are dropped
  and non-UTF-8 messages are re-encoded;
- runs the usual checks on the agent's own changes: the changed-file and
  diff-byte limits, `protectedPaths` for every path the agent's commits and
  merge resolutions touch, and conflict markers in the final tree of every
  merge. Upstream's own commits, reaching the pull request as parents of a
  merge or by a fast-forward to a remote's tip, are upstream's: they are not
  checked against `protectedPaths`, and a fast-forward pushes upstream's tip
  unchanged;
- commits any uncommitted files on top as `Wardby run <id>`.

If there is no new commit, the result is the usual files-only result.

**Continuations.** A follow-up, fix round or mark-ready clones the pull request
branch with the same depth. When it merges the target branch first, Wardby
commits that merge before the run starts. If it conflicts, the merge is
committed with the conflict markers in place and the agent must resolve them;
the final tree is checked for markers.

**Images.** The standard images include git. A Codex `workerImageRef` image
needs `driver-v31` or later and `git`; a Claude Code `workerImageRef` tool runner
needs `git`. Otherwise the run fails with `worker_git_unavailable`. See
[Build your own worker image](coding-worker-byo-images.md#git-history-needs-a-current-driver-and-git).

**Same everywhere.** Codex and Claude Code, Docker and Kubernetes, GitHub and
`local:` behave the same.

**Rare failures.** `vcs_history_shortened` is reported as
`vcs_remote_fetch_failed:origin` (a continuation's deepening made a shallow,
merge-heavy history shorter; use `"full"`). `vcs_git_history_invalid` and
`vcs_worker_git_invalid` are internal consistency checks.
`kubernetes_result_bundle_read_failed` is a failure to read the bundle on
Kubernetes. `job_result_bundle_limit_invalid` is a bad
`CODING_MAX_RESULT_BUNDLE_MB`. The first four fail the run in the `workspace`
category; the last in `preflight`.

Help articles: [Git history in coding runs](../help/git-history.md),
[`repository_remote_invalid`](../help/errors/repository-remote-invalid.md),
[`repository_remote_needs_history`](../help/errors/repository-remote-needs-history.md),
[`vcs_remote_fetch_failed`](../help/errors/vcs-remote-fetch-failed.md),
[`vcs_result_bundle_invalid`](../help/errors/vcs-result-bundle-invalid.md),
[`vcs_result_bundle_too_large`](../help/errors/vcs-result-bundle-too-large.md),
[`vcs_result_history_invalid`](../help/errors/vcs-result-history-invalid.md),
[`vcs_result_commit_limit`](../help/errors/vcs-result-commit-limit.md),
[`vcs_result_commit_unsafe`](../help/errors/vcs-result-commit-unsafe.md),
[`vcs_result_path_excluded`](../help/errors/vcs-result-path-excluded.md) and
[`worker_git_unavailable`](../help/errors/worker-git-unavailable.md). For a
worked example, see the fork-sync recipe in
[Agent recipes](agent-recipes.md#fork-sync-one-coding-agent-git-history-and-a-remote).

## See what a run was asked to do

`get_run` returns a coding run's `request`: the task it received from
`trigger_agent`, a webhook or a lead, or the agent's default task. It leaves out
the agent's standing instructions. On a delegated run, this shows what the lead
told the coding agent, so you can tell a vague task from a run that missed a
clear one.

The value is masked when it's read: the values of the agent's attached secrets
and token-shaped values are replaced. If the agent's secrets can't be read,
`get_run` returns `requestUnavailable: true` instead of the text. Runs from
before this field have no `request`.

## Plan documents

A coding agent can publish its plan as [Wardby documents](documents.md) for
people to review, and a second coding agent can build only from the approved
plan. The short version is the help article `plan-documents`.

| Setting                        | Meaning                                                                                                                                                                                              |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `planDocument.store`           | `wardby` (default): the plan stays in Wardby. `repository`: it is also written to `path`, with a branch and PR.                                                                                      |
| `planDocument.path`            | Required for `repository`: a repository folder holding `{n}` once, such as `docs/plans/issue-{n}/`.                                                                                                  |
| `planDocument.reviewers`       | 1 to 50 people who can read the agent; default the agent's owner.                                                                                                                                    |
| `planDocument.finalApproverId` | Optional person who may force an approval.                                                                                                                                                           |
| `planDocument.onApproved`      | On approval: `notify` (default) posts a notice on the issue; `build` starts the builder on ticket 1, then the chain.                                                                                 |
| `planDocument.builderAgentId`  | The coding agent started by `build` or `build ticket <t>`; it needs `buildFromPlan`.                                                                                                                 |
| `buildFromPlan`                | Build only from an approved plan: a run with an issue or `planNumber` is refused while that plan has unapproved documents (`plan_not_approved`). A run with neither is not checked against any plan. |

Set `planDocument` and `buildFromPlan` with `update_agent` on a coding agent you
own. `planDocument: null` turns planning off.

`create_agent` and `update_agent` check `planDocument` when it is saved and
refuse it with `plan_reviewer_invalid` (a reviewer or the final approver does
not exist or can't read the agent), `plan_builder_invalid` (the builder is not a
coding agent with `buildFromPlan`, the planner's owner can't execute it or give
it a task, or the builder's owner can't execute the planner) or
`plan_settings_invalid` (the setting could not be checked). A new agent has no
grants yet, so with `create_agent` only its owner can be a reviewer or the final
approver, and the builder must be one the owner owns; add others with
`update_agent` after sharing the planner.

**The plan number** is the issue number, or `planNumber` on a lead's delegate
call. With neither, the run is refused (`plan_number_missing`). Plans are unique
per planner agent, repository and number.

**Where the plan is written.** With store `wardby` the planner writes to
`/tmp/wardby-plan`, outside the repository: no file, branch or pull request.
With store `repository` it writes to `path` and the run finishes as usual.
One document is made per top-level `*.md` file (`plan.md` first), and one design
per board subfolder; other files are ignored and listed. A plan holds up to 20
documents; the plan folder is limited to 200 files, 1 MiB per file and 8 MiB in
all, a Markdown document to 60,000 characters and one design's files to 1 MiB
(`plan_too_large`). A later run versions changed files, adds new ones and marks a
removed file `removedFromPlan`; approved documents are never changed by a run.

A document's title is its first heading, or its file name without one; a
design's title is its folder name.

**Review.** Documents are submitted to the reviewers and approved one by one.
Comments sent to the agent are revised by the plan's own planner, which gets the
current version of every document still in the plan (removed ones are left out).
Anyone with a grant on the triggered agent, and its owner, can comment on the
plan's documents (see [Documents](documents.md#plan-sets)).

**Building.** A run of a `buildFromPlan` builder that has an issue or a
`planNumber` looks up the plan for its repository (matched exactly, ignoring
case) and plan number; a run with neither is not checked against any plan, so a
lead that delegates a build with no issue must pass `planNumber`. Only a plan
whose planner the builder's owner can execute counts, and the newest one wins.
With no such plan, the run goes ahead as usual. With one, every document still
in it must be approved, or the run is refused with `plan_not_approved` and
nothing starts; when it was asked for on an issue (a GitHub mention or a Jira
trigger), Wardby replies there with the waiting documents by path, even when
mention explanations are off. An ownerless builder, or one whose secret values
cannot be read, is refused the same way. Otherwise the builder gets every
approved document as files in `/tmp/wardby-plan` and the approved Markdown in its
request, redacted against its secret values, and its pull request body gets a
line such as `Plan 12: plan.md v3, screens v2`. When the Markdown is over 32 KiB
in all, the request holds only the approved versions, a pointer to
`/tmp/wardby-plan/plan.md` and the ticket being built (its `### Ticket <t>:`
section); a ticket section over 32 KiB is refused with `plan_too_large`. A fix round or
follow-up of a build uses exactly the versions that build was given.

**When the plan is approved** (the review event that leaves every document
approved), `notify` posts "Plan N approved" with the versions on the issue; on
GitHub it ends with a `build ticket <t>` hint. On the plan's first approval,
`build` checks the builder again and starts ticket 1 with trigger
`plan_approved`, recorded as started by the approver; a builder that can no
longer build (not a coding agent with `buildFromPlan`, one the planner's owner
can no longer execute or give a task, or one whose owner can no longer execute
the planner) starts nothing, and the notice says `plan_builder_invalid`.

**The chain.** `plan.md` numbers its tickets in a `## Tickets` section
(`### Ticket <t>: <title>`). With `build`, the next ticket starts when the pull
request of the chain's own ticket run merges (or, while a fix round of that
ticket is still running, when it ends), with the builder checked again each
time. The chain stops with a notice naming the ticket and a code when that run
ends `failed` (a queue timeout included), `cancelled`, `refused`, `lost` or
`budget_exhausted`, succeeds with no pull request (`no_pull_request`), or its
pull request closes unmerged (`pr_closed`), and when the next ticket cannot
start (`start_failed`, `plan_builder_invalid`, or the start's refusal code).
Reopening a document stops it before its next ticket (`reopened`), with a notice
on the issue that the build stops after the current ticket. Only a plan's first
approval starts the chain: a plan whose chain ran before (stopped, reopened or
finished) that is approved again starts nothing, and its notice names the ticket
to build next (any ticket, after a finished chain); start it with
`build ticket <t>`.

**`build ticket <t>`.** On the plan's GitHub issue, `@<app> build ticket <t>`
from someone with the access any mention needs starts ticket `<t>` of the newest
approved plan whose planner names a builder (the plan the builder's own lookup
picks). For a `notify` planner it builds that ticket only; for a `build`
planner it restarts the chain from `<t>`. A ticket `plan.md` does not list is
refused when it lists any, and while any ticket run of the plan (a fix round
included) is pending or running nothing starts. Jira has no `build ticket`
command, and Jira notices carry no hint. A run started this way has the trigger
`comment`.

**Upgrade.** Plan documents need a current driver image (`driver-v37` or later
for Codex), tool runner and, on Substrate, bridge images: see
[Plan documents need a current driver and tool runner](coding-worker-byo-images.md#plan-documents-need-a-current-driver-and-tool-runner).

## Local repositories

A coding agent (or a review agent) can work on a git repository on the same
machine as the wardby server instead of a GitHub repository. Write the
repository as `local:/absolute/path`. No GitHub App, GitHub account link or
webhook is involved, and no extra role is required: the trusted folders below
are the only boundary.

Set `LOCAL_REPO_ROOTS` only on a single-user or personal server. Every
principal who can create or update agents or link repositories can use every
repository under the trusted folders: its committed code is sent to the model,
and runs push `wardby/*` branches into it. Anyone with execute access to a
local coding agent can trigger such pushes.

Set these on the control plane:

```dotenv
# Folders wardby may use, separated by the platform path delimiter (":" on macOS
# and Linux, ";" on Windows). Unset = every local: repository is refused.
LOCAL_REPO_ROOTS=/home/you/projects:/srv/repos
# Coding runs need a container executor.
JOB_LAUNCHER=docker
```

- **Trusted folders.** A repository must be the top level of a git work tree
  whose real path (symlinks resolved) is at or below one of the folders.
  Wardby stores the repository by that real path and checks the folders again
  when an agent is created or updated, a repository is linked, a run is
  triggered, and while a run uses the repository. A change to the variable takes
  effect after a restart. An outside path fails with `local_repo_not_allowed`.
- **Launcher.** With `JOB_LAUNCHER=local` a coding run ends with "Coding agents
  need a container executor"; use `docker` or `kubernetes`. Review agents are
  native agents and do not need a worker.
- **The server runs on the host.** Wardby reads and writes the repository
  directly, so the control plane must not run in a container, a pod or on
  another machine. A trusted folder the server cannot see is ignored, so its
  repositories fail with `local_repo_not_allowed`, and `doctor` reports the
  folder as missing. The machine needs git 2.38 or newer.
- **Worker images.** Use worker images from the same release as the control
  plane. An older worker image rejects `local:` repositories (the run fails with
  `worker_input_failed`), including a Codex agent's bring-your-own
  `workerImageRef` image, which must be rebuilt on a current driver image.

### What a coding run does

1. Wardby clones the repository's **committed** state at the base ref
   (`baseRef`, default the profile's), one commit deep unless
   [`gitHistory`](#git-history-in-a-run) is on. Untracked and uncommitted files, such as
   `.env.local`, never leave the host. `trigger_agent` returns `warnings` when
   the working tree is dirty or the repository uses submodules or Git LFS;
   uncommitted changes are not included, and submodules and LFS are not
   supported (submodules are not initialized, LFS files are not fetched).
2. The worker runs in the usual sandbox. `.wardby/services.yaml` works: it is
   read from the committed file at the base ref (never the working tree) and
   fails with the same errors as on GitHub (see [coding-services.md](coding-services.md)).
3. Wardby validates the result and pushes one commit to the run's branch
   (`wardby/<name>`, see [Branch names](#branch-names)) in the source repository. The commit message is a
   conventional-commit subject plus a `Wardby-Run` line (see
   [Pull request titles and commit messages](#pull-request-titles-and-commit-messages)). Your working tree, index
   and checked-out branch are never modified. `get_run` reports `resultBranch`
   and `baseSha`.
4. The repository's own receive-side hooks (`pre-receive`, `update`,
   `post-receive`) run on that push, as they would for any push.

To build on an earlier result, trigger with `baseRef` set to that run's branch (`get_run` shows it as `resultBranch`). A
continuation of a run (a lead agent revising its earlier work) fast-forwards the
same branch; if the branch has moved, or is checked out, the run fails with
`local_branch_conflict` and nothing is pushed. A local repository has no pull
requests, so a continuation there does not merge any other branch first.

Result branches accumulate, and wardby does not delete them. Clean up with
`git branch -D <branch>`.

### Toolchains for local repositories

The default workspace is Node. A coding agent whose `codingProfile` sets
`toolchain: "node-python"` and `toolchainVersion` set to `3.12`, `3.13` or
`3.14` runs in a Node + Python workspace with `pytest` and `ruff`, for Codex
and for Claude Code. The release publishes one `node-python` image per Python
version, and in each `python` is that version (the other two stay installed
for `uv`). The server selects the image from the variable for the version,
`CODING_WORKER_IMAGE_NODE_PYTHON_3_12`, `_3_13` or `_3_14` (Codex), or
`CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON_3_12`, `_3_13` or `_3_14` (Claude
Code). Set each variable you want to offer to the image built for that
version. When you build the images yourself, pass the version as a build
argument, for example `--build-arg PYTHON_DEFAULT_VERSION=3.13` (the default is
`3.12`). A `node-python` agent is refused when the variable for its provider
and version is unset.
`quickstart` sets this up for you when the repository has a Python marker file
(`pyproject.toml`, `setup.py`, `setup.cfg`, `Pipfile` or `requirements*.txt`)
at its committed root; see
[Python projects](getting-started.md#python-projects).

For any other language, use `codingProfile.workerImageRef` (admin only). It is
a custom image for the container that runs the agent's commands, for Codex and
for Claude Code; see [Bring-your-own worker images](coding-worker-byo-images.md).

### Review agents

Link a native review agent with `link_repository` (`provider: "local"`,
`repository: "local:/absolute/path"`, `access: "write"`). A local link is
manual only: it takes no `triggers` and no `checkName`, and event triggers
(`pull_request`, `push`, `mention`, `review_fix`) are rejected. The agent's
owner starts a review with:

```json
{ "agentId": "<review agent id>", "review": { "branch": "wardby/run-<run id>", "base": "main" } }
```

`repository` defaults to the agent's only local link, and `base` to the branch
checked out in the repository. The `repo_*` tools work unchanged and read
committed content at the branch, never the working tree. `get_run` returns the
result in `review` (`number`, `branch`, `base`, and `reviews` with `verdict`,
`summary`, `body` and `comments`). There are no check runs and no CI results.

### Quickstart

`quickstart` can set all of this up. See the coding step in
[Getting started](getting-started.md#coding-agents-on-a-local-repository).

## Start the trusted proxy

Run these commands from the repository root:

```sh
npm run coding:local:up
npm run worker:image:local
npm run claude:images:local
npm run gemini:images:local
```

The image commands create local tags. Resolve every enabled image with
`docker image inspect --format '{{.Id}}' <tag>` and put the resulting immutable
`sha256:...` ID in `.env.local`; do not use the mutable tag at runtime. Add the
following values, replacing image IDs and GitHub values:

Set the images for the providers you use: `CODING_WORKER_IMAGE` for Codex
agents, the `CODING_CLAUDE_*` pair for Claude Code agents, and
`CODING_GEMINI_WORKER_IMAGE` for Gemini CLI agents (`npm run gemini:images:local`
builds the Gemini CLI worker images, `wardby-gemini-coding-worker:local` and
`wardby-gemini-coding-worker-node-python:local`). Each provider's images are
optional, but at least one of Codex, Claude Code and Gemini CLI must be
configured. A deployment can leave out the providers it doesn't use, and skip
their image commands: a Claude-only deployment leaves `CODING_WORKER_IMAGE`
unset (and skips `npm run worker:image:local`). A Codex or Gemini CLI agent
whose provider's image is not set is refused with
`coding_provider_not_configured:codex` or
`coding_provider_not_configured:gemini-cli` unless it names its own worker
image; a Claude Code agent always needs the `CODING_CLAUDE_*` pair (see
[Coding provider not configured](../help/errors/coding-provider-not-configured.md)).

```dotenv
# Leave this as local until every value below is set and reviewed.
JOB_LAUNCHER=local
# Codex agents only:
CODING_WORKER_IMAGE=sha256:replace-with-worker-image-id
# Claude Code agents only (both or neither):
CODING_CLAUDE_WORKER_IMAGE=sha256:replace-with-claude-worker-image-id
CODING_CLAUDE_TOOL_RUNNER_IMAGE=sha256:replace-with-claude-tool-runner-image-id
# Only for Claude Code agents on the node-python toolchain. Set one variable per
# toolchainVersion you offer (3.12, 3.13, 3.14), each to the image built for that version:
CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON_3_12=sha256:replace-with-claude-tool-runner-node-python-image-id
CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON_3_13=sha256:replace-with-claude-tool-runner-node-python-3-13-image-id
CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON_3_14=sha256:replace-with-claude-tool-runner-node-python-3-14-image-id
# Gemini CLI agents only:
CODING_GEMINI_WORKER_IMAGE=sha256:replace-with-gemini-worker-image-id
# Only for Gemini CLI agents on the node-python toolchain, one per toolchainVersion you offer:
CODING_GEMINI_WORKER_IMAGE_NODE_PYTHON_3_12=sha256:replace-with-gemini-worker-node-python-image-id
CODING_GEMINI_WORKER_IMAGE_NODE_PYTHON_3_13=sha256:replace-with-gemini-worker-node-python-3-13-image-id
CODING_GEMINI_WORKER_IMAGE_NODE_PYTHON_3_14=sha256:replace-with-gemini-worker-node-python-3-14-image-id
CODING_PROXY_CONTAINER=wardby-coding-proxy
VCS_WORK_ROOT=/tmp/wardby-vcs
CODING_JOB_STATE_ROOT=/tmp/wardby-docker-jobs
CODING_ARTIFACT_ROOT=/tmp/wardby-coding-artifacts
CODING_OPENAI_CREDENTIAL_REF=env:OPENAI_API_KEY
CODING_ANTHROPIC_CREDENTIAL_REF=env:ANTHROPIC_API_KEY
# Google AI Studio models of Gemini CLI agents (the default reads GEMINI_API_KEY):
CODING_GEMINI_CREDENTIAL_REF=env:GEMINI_API_KEY
# Vertex AI models of Gemini CLI agents only (a coding proxy setting; see below):
# CODING_VERTEX_PROJECT=your-project-id
GITHUB_APP_ID=replace-with-app-id
GITHUB_APP_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----"
```

Gemini CLI agents call their model through the coding proxy too. For a Google
AI Studio model the proxy reads the key that `CODING_GEMINI_CREDENTIAL_REF`
names (`GEMINI_API_KEY` by default). For a Vertex AI model it uses Google Cloud
application default credentials and bills the project in
`CODING_VERTEX_PROJECT`, a coding proxy setting (unset, it falls back to
`VERTEX_PROJECT`, then `GOOGLE_CLOUD_PROJECT`); without a project, Vertex
requests are refused with `vertex_project_unset`. A `CODING_VERTEX_PROJECT`
that is not a Google Cloud project id stops the proxy at start; an invalid
`VERTEX_PROJECT` or `GOOGLE_CLOUD_PROJECT` is skipped with a warning, and Vertex
stays unset. See [Gemini CLI agents](#gemini-cli-agents).

On the local Docker deployment the proxy gets those credentials from the
`deploy/local/docker-compose.vertex-adc.yml` overlay: set `CODING_VERTEX_PROJECT`
and `WARDBY_VERTEX_ADC_FILE` (the absolute path of a Google credentials file,
for example the one `gcloud auth application-default login` writes) in
`.env.local`, then
start the proxy with `npm run coding:local:up:vertex` instead of
`npm run coding:local:up`. The file is mounted read-only into the proxy
container only; workers never receive it. The proxy runs as the image's `node`
user, so the file must be readable by it. On Linux a credentials file with mode
`600` owned by another user can't be read: leave the original as it is, copy it
into a folder only you can open (mode `700`), give the copy mode `644`, and point
`WARDBY_VERTEX_ADC_FILE` at the copy. Give the path in full: Docker Compose
resolves a relative path against `deploy/local`, not the repository root, and
does not expand `~`.

`npm run claude:images:local` builds the Claude agent image and both tool-runner
images (`wardby-claude-tool-runner:phase5`, and
`wardby-claude-tool-runner:phase5-node-python` for the `node-python` toolchain).
It also builds `wardby-claude-tool-runner-custom:phase5`, a test-only custom
tool runner that `npm run test:claude-docker` needs.
This local, immutable-`sha256:` ID form of the `CODING_CLAUDE_*` images is only
accepted by the Docker launcher.
`JOB_LAUNCHER=kubernetes` needs both images pushed to a registry and set as
`repo@sha256:<64 hex>` registry digests instead — the control plane refuses
to start otherwise — which `deploy/gke/up.sh` and `deploy/kind-coding/up.sh`
build, push, and pin for you.

Once the GitHub App values are set and the target repository has been reviewed,
change `JOB_LAUNCHER=docker` and run:

```sh
npm run cli -- coding preflight
```

The preflight checks that every configured worker image (the Codex worker, the
Gemini CLI worker, and the Claude Code worker and tool runner) is immutable and
that Docker can inspect it. A real
run additionally verifies the proxy's isolated-network attachment immediately
before launching the worker.

Run the no-paid-service verification gates before an opt-in live smoke:

```sh
npm run verify:phase5
npm run test:phase5:database
npm run test:docker-isolation
npm run test:docker-job
npm run verify:claude-code
```

The live smoke remains manual because it spends provider credit and can create
a GitHub branch and draft pull request. Keep its budget deliberately small.

After the smoke completes, verify the run ID, terminal result, pull-request
URL, and final cost. Close the fixture PR and delete its `wardby/run-*` branch.
The worker's volume, artifact, and trusted checkout should be removed by
terminal cleanup; investigate any retained resource as a cleanup failure.

See [release verification](release-verification.md) for the complete gate.

If the repository has `docs/knowledge/index.md`, every coding run's prompt
includes it. See [Architecture knowledge bundles](knowledge.md).

## Choosing a job launcher

`JOB_LAUNCHER` selects where coding runs execute:

- `docker`: a container per run on the control-plane host; the simplest setup
  and the one this guide walks through.
- `kubernetes`: a pod per run; see
  [Coding-worker isolation](coding-worker-isolation.md#kubernetes-launcher-job_launcherkubernetes).
- `substrate` (**experimental**): two gVisor-sandboxed Agent Substrate actors
  per run for Claude Code, or one actor for Codex or Gemini CLI, with no Wardby
  secret in any of them. All three providers support coding services (each
  catalog entry needs a `startCommand`; see
  [On the Substrate job launcher](coding-services.md#on-the-substrate-job-launcher))
  and custom worker images (`workerImageRef`). See
  [Substrate job launcher](substrate-backend.md).

`local` (the default) runs no coding agents.

## Repository instructions

Every coding run loads the repository's own instructions; there is no
`codingProfile` setting to turn this off. Codex reads the repository's
`AGENTS.md` itself, directly from the checkout. Claude Code is handed
`CLAUDE.md`, `.claude/CLAUDE.md`, and whatever either file pulls in with
`@path` imports, up to 5 import levels deep; a repository that only has
`AGENTS.md` gets a one-line `CLAUDE.md` that imports it, so a repository
written for another coding agent still has its instructions in Claude Code.
Subdirectory `CLAUDE.md` files (anything other than the repository root and
`.claude/CLAUDE.md`) are not loaded unless an imported file pulls them in.
The Gemini CLI reads `GEMINI.md`, `AGENTS.md` and `CLAUDE.md` itself, every one
it finds; see [What the agent sees](#what-the-agent-sees).

Claude Code's instructions and skills are read from the checkout and bounded:
at most 64 KiB per file, 200 files, and 256 KiB combined; symlinks and
non-UTF-8 files are refused. A file that doesn't pass, or that would push
the run's input past its 512 KiB size limit once encoded (skills and the
deepest imports are dropped first), is left out and logged as
`coding.claude_context_skipped` (the first 50 individually, then one
aggregate line with an overflow count); when the repository's context can't
be read at all, the run continues without it and logs
`coding.claude_context_unavailable`. A run never fails because its
repository context couldn't be loaded.

Claude Code never receives the repository's `.claude/settings.json`, hooks,
`.mcp.json`, agents, or commands — only Markdown instruction files and
`.claude/skills/<name>/SKILL.md` files pass the allowlist, whatever an
instruction file imports. Repository instructions and skills are untrusted
guidance: they can shape a run's work but never relax the worker's sandbox
rules.

## Claude Code loading mode

`codingProfile.claudeBareMode` controls how Claude Code uses the repository
instructions above. It defaults to `true` and only affects Claude Code
agents.

- **`true` (default, bare mode).** Claude Code keeps its hardened bare mode.
  Wardby adds the repository's instruction files to the system prompt in
  full, and lists each skill by name, description, and path; the model reads
  a skill's full `SKILL.md` itself with `run_command`.
- **`false`.** Bare mode is off. Claude Code loads `CLAUDE.md` and skills
  itself, through its native Skill tool, instead of reading them from the
  system prompt. Repository settings, hooks, MCP configuration, agents, and
  commands are still never loaded in either mode (the only MCP tools a coding
  run has are those of [attached MCP servers](mcp-servers.md#coding-agents)); native loading also locks
  Claude Code's own hooks to wardby's managed set.

If the worker can't write the native-mode context to disk for a run, that
run falls back to bare mode instead of failing, and the worker logs a
`claude_context_unavailable` warning.

The agent owner or an admin can change it:

```json
{ "id": "<agent-id>", "codingProfile": { "claudeBareMode": false } }
```

## Repository skills

`codingProfile.repoSkills` loads the repository's own agent skills into a
run. It defaults to `true`.

| Builder     | Reads skills from                    | `repoSkills: true` (default)                                                                | `repoSkills: false`                |
| ----------- | ------------------------------------ | ------------------------------------------------------------------------------------------- | ---------------------------------- |
| Codex       | `.agents/skills/`, `.codex/skills/`  | Repository skills load                                                                      | Every repository skill is disabled |
| Claude Code | `.claude/skills/<name>/SKILL.md`     | Repository skills load (bare or native mode, above)                                         | No skill context is collected      |
| Gemini CLI  | `.gemini/skills/`, `.agents/skills/` | Repository skills load, when the repository has either folder; with neither, skills are off | Skills are turned off              |

Codex's own four built-in skills (`imagegen`, `openai-docs`, `skill-creator`,
`skill-installer`) are always disabled, whatever `repoSkills` is set to —
wardby's coding runs never offer them. With `repoSkills: false`, the Codex
worker scans both roots for the skill names to disable; that scan stops after
2000 directory entries, to bound the work an adversarial skills tree could
cause, logs `codex_skill_scan_truncated`, and disables whatever names it found
so far rather than failing the run. The Gemini CLI's own built-in skills are
always turned off too.

Claude Code skills ship to the worker as their `SKILL.md` only. A skill's
other files (scripts, references, data) stay in the repository checkout and
are read or run through the command runner at
`/workspace/.claude/skills/<name>/`.

Turn repository skills off for an agent:

```json
{ "id": "<agent-id>", "codingProfile": { "repoSkills": false } }
```

**Upgrading.** `repoSkills` and `claudeBareMode` both default to `true`, so
upgrading changes behavior for existing agents: Claude Code agents start
loading `CLAUDE.md` and `.claude/skills/` (previously neither was loaded),
and Codex agents stop getting Codex's own built-in skills (previously always
offered). Set `repoSkills: false` on an agent to keep its repository's
skills out of its runs; there is no setting that keeps repository
instructions themselves out, for either builder.

Use the worker images (`CODING_WORKER_IMAGE` and `CODING_CLAUDE_WORKER_IMAGE`)
from the same release as the control plane. On an older Claude Code worker
image, runs fail with `worker_input_failed` once the repository has a
`CLAUDE.md`, `AGENTS.md`, or skill to load, or the agent sets `repoSkills` or
`claudeBareMode` to `false`; on an older Codex worker image, runs of agents with
`repoSkills: false` fail the same way. A `workerImageRef` image must also be
rebuilt for this release: on this release's driver image for a Codex agent, or
on this release's tool runner image for a Claude Code agent. On a Claude Code
agent, `workerImageRef` replaces only the tool runner (the container that runs
the agent's commands); Claude Code itself always runs on
`CODING_CLAUDE_WORKER_IMAGE`. See
[Bring-Your-Own Coding-Worker Images](coding-worker-byo-images.md).

## Workflow scripts (Claude Code)

A Claude Code agent can run a repository workflow script instead of a
free-form task: a `.claude/workflows/<name>.js` file that runs a fixed process
in phases, with a sub-agent per step, using Claude Code's own `Workflow` tool
inside the worker.

```json
{
  "codingProfile": {
    "provider": "claude-code",
    "workflow": { "name": "fix-bug", "repository": "processes" },
    "gitHistory": { "depth": 1 }
  }
}
```

- `workflow.name` is the file name without `.js` (letters, digits, `_`, `-`,
  at most 64 characters). `workflow.repository` is a link name. When it's
  omitted, the script comes from the default repository. A linked repository
  is read at the commit resolved for the run, with that link's read grant.
- A workflow needs `gitHistory`, because scripts use git. With it, the
  script's own local commits are collected onto Wardby's branch.
- `trigger_agent` takes `workflowArgs`, a JSON object of at most 16 KiB that
  becomes the script's `args`, and so does `delegate_to_<name>` when the
  sub-agent has a workflow. Without it, `args` is the run's request text as a
  string (the task, without the agent's standing instructions).
  Like `task`, a non-owner may pass `workflowArgs` only when the owner set
  `allowWebhookTaskOverride`. `workflowArgs` for an agent without a workflow is refused with
  `workflow_args_without_workflow`.
- In sub-agent prompts, name files by their `/workspace` path: sub-agents start
  in a folder of instruction files and otherwise look there first.
- When `args` is an object, Wardby adds a reserved `wardby` field
  (`{ runId, baseSha }`), so a script can tell a Wardby run from a laptop run.
- `workflow.replyField` names a string field of the script's result to use,
  word for word, as a no-change run's reply; an issue the delegating lead
  posts to gets that text in place of the lead's reply. On a run with a pull
  request, the result's `prTitle` and `prBody` are the commit title and
  description.
- The run is always in native mode (whatever `claudeBareMode` says), the only
  workflow loaded is the named one, and `.claude/**` is added to the run's
  protected paths.
- Inside the worker, a guard allows one `Workflow` call, for that name, and
  fills in the args. An inline script, a script path, a remote run or a
  second call is refused.
- Once the workflow has completed, the run keeps its result even when the
  session can't give a valid final answer: Wardby builds it from the
  script's returned value (`replyField`, `prTitle` and `prBody`), and
  collection decides from the workspace whether anything changed.
- The run's result is the session's answer after the workflow completes. A
  workflow that fails, is stopped or never starts fails the run with
  `coding_failure_workflow_failed`. A missing or unreadable script fails the
  run before launch with `coding_failure_workflow_unavailable`.
- Sub-agents have the same tools and sandbox as any Claude Code run:
  `run_command` and the agent's attached MCP tools, no Claude Code built-ins,
  no Docker, and no network beyond the run's allowance. Their model calls go
  through the coding proxy and count toward the run's budget, and parallel
  sub-agents each reserve their own hold (see [Budgets](#budgets)).
- A script should leave branches, pushes and pull requests to Wardby. When
  its result has string `prTitle` and `prBody`, the pull request uses them.

Codex agents can't run workflow scripts.

## Branch names

A coding run pushes to a branch under `wardby/`. Wardby picks the name when it
creates the run, in this order:

1. **A name you pass.** `trigger_agent` takes an optional `branch`. It is
   cleaned to lowercase letters, digits and hyphens, at most 40 characters,
   and `wardby/` is added: `branch: "readme-update"` gives
   `wardby/readme-update`. Typing the `wardby/` prefix yourself is fine. Only
   the agent's owner may pass it, unless the owner allows non-owner overrides
   (`codingProfile.allowWebhookTaskOverride`).
2. **The linked issue's key.** A run started for a Jira issue, or by
   `trigger_agent` with `issue`, uses the key: `wardby/PROJ-123`. A key that is
   not a plain word is cleaned the same way (a GitHub issue
   `your-org/your-repo#12` gives `wardby/your-org-your-repo-12`). Jira's
   GitHub integration links a branch to an issue when its name contains the
   key.
3. **The run id**, when neither is available: `wardby/run-<run id>`.

Names are per repository. A name that another run in the same repository holds
(one still going, or one that pushed a branch) gets `-2`, `-3`, and so on. A
run that failed or changed nothing never pushed, so its name is free again.

### Adding to an existing pull request

Triggering with a name, or an issue, that an earlier run already used does not
open a second pull request. Wardby adds a commit to the newest earlier run's
branch and pull request when that run opened a pull request, was started by the
same owner, and is in the same repository. Passing `baseRef` starts a new branch
instead. To get a separate pull request for the same issue, pass a different
`branch`.

Wardby tracks whether a pull request is still open only for issue-linked pull
requests; it skips one it knows is merged or closed. For any other pull
request it assumes the pull request is open, so after closing or merging one on
the host, use a new `branch` name for the next run.

## Branch only: no pull request

A coding run can push its branch and open no pull request. Its final answer sets
`"pullRequest": "none"`, which Codex, Claude Code and Gemini CLI agents do when the task
says not to open a pull request, and a workflow script can return the same field.
In a multi-repository run, each entry of `pullRequests` carries its own choice,
and the top-level field is the default repository's.

- The result is `branch_pushed`, like a local repository's. On GitHub it adds
  `branchUrl` and `compareUrl`, a link that opens a pull request from the branch
  with the run's title and, when it fits, its description filled in.
- The status comment on the issue or ticket carries the reply and names the
  branch with those links. Jira's pull-request status moves, reviewer triggers,
  review fix rounds and mark-ready don't run without a pull request, and a
  branch-only repository is left out of the run's merge order.
- A continuation (`continuePriorRun`) works on the same branch; if it doesn't ask
  for branch only, it opens the pull request.
- Any value other than `"none"` is ignored, so a run can only ever do less than
  the normal path.

## Pull request titles and commit messages

Every coding run's commit, and the draft pull request it opens, use a
[Conventional Commits](https://www.conventionalcommits.org/) subject:

```text
feat(webhooks): add retry to Jira webhook delivery (PROJ-123)
```

The commit message adds a blank line and a trailer naming the run:

```text
feat(webhooks): add retry to Jira webhook delivery (PROJ-123)

Wardby-Run: <run id>
```

How the subject is built:

- **Type, scope and title come from the agent.** With its result the agent
  returns `commitType`, `commitScope` (optional) and `commitTitle`, describing
  that run's own change. The type is one of `feat`, `fix`, `docs`, `style`,
  `refactor`, `perf`, `test`, `build`, `ci` or `chore`. The agent picks it from
  the task and what it changed, so saying what kind of change you want in the
  task ("fix a bug", "only change documentation") steers it.
- **The model's output is normalized, never rejected.** A missing or unlisted
  type becomes `chore`. A scope becomes a lowercase slug or is dropped. A title
  becomes one plain line: a repeated `type:` prefix and a trailing period are
  removed. With no usable title the subject is `chore: Wardby run <run id>`.
  The whole subject is cut to 72 characters by shortening the title; the key
  is never cut.
- **The issue key goes at the end, in parentheses.** It is the key of the
  issue that started the run (see [Jira agents](jira-agents.md)), or else the
  agent's `tag` when that is itself an issue key such as `GH-42`. A key the
  agent also wrote into its title is not repeated. A run with no key has no
  suffix.
- **The pull request title is set once**, from the run that opens the pull
  request, and is not rewritten by later runs. Each follow-up run on the same
  pull request adds a commit with its own subject describing that run's
  change.
- **The branch name is fixed when the run is created** (see
  [Branch names](#branch-names)). The `Wardby-Run` line repeats the run id in
  the commit itself. It shows when you open the
  commit, or expand it in the pull request's Commits tab, and
  `git log --grep=<run id>` finds the commit.

Wardby does not add a `Signed-off-by` line to its commits. The format and its
limits are not configurable.

## Budgets

A coding run's budget is reserved when it is dispatched: the agent's own
`budgetUsd`, tightened to whatever its budget group has left for each
configured period and, for a sub-agent, whatever its run tree has left. Each
model request holds part of the reservation before it is sent, and a request
that would not fit is refused. A reply can still cost more than its hold, up to
that request's worst case, so a run can end a little over its reservation;
finished work is still delivered. When a group or run tree
has nothing left, the run is recorded as `refused` with the error
`budget_group_exhausted:<day|week|month>` or `run_tree_exhausted`, and no
container starts (`trigger_agent` returns that status and error directly).

### Allowing a small overrun

A coding agent's `allowedOverrunPercent` (an integer from 0 to 100, default 0,
set with `create_agent` or `update_agent`, and shown by `get_agent`) lets a run
spend a little beyond `budgetUsd` instead of stopping at it. It takes the same
permission as changing `budgetUsd`. On a coding agent it raises the limit of
each of its runs; on a lead agent that delegates, it raises its run tree's
ceiling for coding sub-agents. Native runs' own model calls are not affected.

The overrun is permission to spend more, not a reservation. At dispatch a
coding run reserves only its base budget: the smallest of the agent's
`budgetUsd`, what its budget group has left and what its run tree has left.
Its limit is `budgetUsd` raised by the percent, and nothing is held for it up
front. While the run works, wardby tops up what it may spend, in steps of 10%
of its base (or the largest model request it has made, if that is more), each
time it gets within its headroom of what it has been granted: two of its
largest requests, or 20% of its base if that is more. A run whose base is
smaller than its first request cannot use its overrun, since that request is
refused before any top-up. A step is granted
only out of room its budget group and run tree have left at that moment, and
never past the limit. The coding proxy enforces what has been granted so far,
and the Claude Code worker's own budget stop is set to the limit. `get_run`
shows `budgetBaseUsd`, `budgetLimitUsd` (the limit) and `budgetReservedUsd`
(what has been granted so far, which the group and run tree hold).

Budget group caps and run-tree ceilings stay hard. A top-up takes whatever room
is left, so if the group or run tree fills up while a run needs more, the run
stops at what it has been granted, with its work kept as below, and its budget
sentence says why, for example "Only $0.40 of its 10% allowed overrun was
available because the "team" group had no more left of its daily cap." (or
"Its 10% allowed overrun wasn't available because the "team" group had nothing
left of its daily cap." when it got none). `get_run` then lists an `overrun_unavailable` event. A run that
was refused a top-up does not ask again, even if the group frees up later. The
overrun a run actually got can therefore be lower than the agent's setting, or
none. For a delegated run tree, the raised ceiling uses the lead (root) agent's
percent, so set it on the lead agent to let its coding sub-agents go beyond
the lead's `budgetUsd`. Runs dispatched before this behaviour have no
`budgetLimitUsd`: their reservation already includes the overrun, and they
finish as before.

Every live run still pending or running holds its unspent reservation
(reservation minus cost so far) against its group; a native run holds its
agent's per-run `budgetUsd`. So overlapping scheduled, webhook and manual runs
share one cap rather than each seeing the full remainder, and
`get_budget_group` reports those holds as `reservedUsd` next to `spentUsd`, and
each `spend[]` entry's `heldRuns` counts the runs holding budget in that period.
Native runs are served first come, first served: a native run only counts the
holds of runs that started before it, so members dispatched on the same tick
don't starve each other.

Sub-agents dispatched together by a lead with `parallelDelegations` share the
run tree the same way: each in-flight sibling's unspent reservation counts
against the tree, so they can never jointly reserve more than the lead's
budget. A sibling admitted after the tree is spent waits for another
still-running sibling to finish and free its reservation, then retries, up to
roughly its own normal wait bound — so the total wait can reach about twice
that bound before it gives up. With no sibling still running, it is refused
immediately with `run_tree_exhausted`. The check that triggers the wait is an
estimate, so a retry can still end in the same refusal.

A hold lapses by itself when the run stops showing signs of life, so a crashed
process or an interrupted `wardby run` cannot pin a group for the rest of the
period. A run holds while its last heartbeat (or its start, before the first
beat) is under 60 seconds old (the reconciler's heartbeat timeout plus one
reconcile interval). Managed runs, `wardby run` and native sub-agent children
all beat every 10 seconds. A coding run also holds until its
`CODING_QUEUE_TIMEOUT_SEC` + its `timeoutSec` + 60 seconds have passed since
dispatch, because it does not beat while it waits in the coding queue. Its
recorded cost always counts. `wardby run` records the run as `cancelled` on
Ctrl-C or SIGTERM, and the MCP tool `stop_run` records any pending, queued,
or running run as `cancelled` (see [Stop or cancel a run](../help/stop-run.md)),
which ends its hold at once. If a row is still stuck in `running` for another
reason, only its real cost counts once its hold lapses.

### How a request's hold is estimated

Before each model request the proxy holds an amount against the run's budget.
A request whose hold does not fit in what is left is refused. The hold is not
a charge: the run pays the reply's real cost.

The first request of a conversation, and every fallback below, holds the worst
case: the whole request body as new input written to the cache (one token per
byte) plus `maxOutputTokens` at the output rate.

After a reply in the same conversation that read from or wrote to the prompt
cache at least half of its prompt (on OpenAI and Gemini models only cache reads count),
the next request holds that cached part at the cache-read rate,
and the rest (including whatever the body has grown by) at the input and
cache-write rates, plus the output allowance. It never holds more than the
worst case. A conversation is the main agent or one of its sub-agents.

So the budget needs room for at least one worst-case hold: the prompt priced at
the model's input plus cache-write rates, and up to `maxOutputTokens` at the
output rate. On OpenAI and Gemini models the second request of each
conversation (and of each sub-agent) also holds the worst case, because only
cache reads count there. Set `budgetUsd` well above one such hold, or lower
`maxOutputTokens`. A budget smaller than one hold ends the run before the first
model call with "budget exhausted". For example, with 32,000 output tokens on a
model whose output rate is $15 per million tokens, the output part of one hold
alone is $0.48, before the prompt.

The hold falls back to the worst case when:

- there is no previous reply in the conversation;
- the model changed;
- the previous reply was interrupted (settled at an estimate) or did not
  complete;
- less than half of the previous reply's prompt was read from or written to
  the cache;
- the request body got smaller; or
- the previous request in the conversation was sent more than 5 minutes
  earlier, the lifetime of the prompt cache.

If the cache misses, a reply can cost more than its hold. It is still settled
when it costs no more than the worst case, so a run can exceed its budget by at
most the difference between a request's worst case and its hold, for each
request in flight. A reply that
costs more than the worst case cancels the run's model access
(`reservation_invariant_violated`).

When a request is refused, `budgetEvents` in `get_run` shows the basis of the
refused hold (`refusedHoldBasis`: `cached` or `full`) and the worst case for
that request (`refusedHoldCeilingUsd`); see
[Why a run stopped](#why-a-run-stopped).

### Interrupted replies

When a model reply breaks off before its final usage arrives (a dropped
connection, a worker that is stopped mid-reply), the proxy settles the request
at an estimate instead of leaving its whole hold in place. The estimate is the
input usage the proxy already read; failing that, the input of the previous
completed reply in the same conversation (the main conversation and each
sub-agent are tracked apart) on the same model, plus the request body's growth
since then. That reply is used only if it started within the 5-minute prompt
cache window before the request and the body has not shrunk since (as after a
compaction). Failing that, the whole request body counts as new input. New input
is counted at one token per 3 bytes, a deliberately high count, and priced at
the higher of the model's input and cache-write rates. It adds the output
relayed so far (text, tool-call input, and thinking or reasoning text), counted
high. With nothing relayed, the run's median completed reply on that model is
used, or no output if there is none yet. A streaming request that failed before
the provider's response started adds no output, because nothing was generated.
A provider's placeholder output count at the start of a reply is used only as a
minimum. The estimate is never more than the request's worst
case. An estimated request is flagged `costEstimated`, counts in the
run's cost at the estimate, and is recorded as `uncertain` in the proxy's
request ledger. If the estimate cannot be computed or recorded, the request
keeps its full hold. A run can therefore exceed
its budget by at most the difference between an estimate and the real cost of
the interrupted request.

### Delegated runs in a budget group

A lead and the sub-agents it starts in the same budget group hold the lead's
budget once, at the lead: the lead's reservation minus what the whole run tree
has spent. Each sub-agent reserves its own base out of what the lead's budget
has left. When the lead has an `allowedOverrunPercent`, its coding sub-agents
can be topped up past the lead's budget, up to its raised ceiling; the lead
then holds at least the unspent holds of every live sub-agent run in its tree
(top-ups included), so the overrun still fits inside the group's cap. This is decided per period: a sub-agent run holds nothing in a
period only when its lead started in that same period. So a delegating lead
does not count against its group several times over.

### Why a run stopped

`get_run` returns `budgetEvents` for a run that was refused for budget,
including a run whose model request was refused but that still finished,
failed for another reason, or was stopped. The event is recorded when the run
ends. Each event has `kind` (`refused`, or `overrun_unavailable` for a top-up
the group or run tree had no room for), `limit`, `at` and `details`. `limit` says which
cap bound the run: `run` (the agent's own `budgetUsd`), `run-tree` (what the
lead had left), or `day`, `week` or `month` (the budget group's cap for that
period). For a refused model request, `details` holds the budget, the amount
spent, the holds of requests in flight, the refused hold, the model and the
turn, plus the basis of the refused hold (`refusedHoldBasis`) and its worst case
(`refusedHoldCeilingUsd`). For a refusal at dispatch it holds the cap, the amount spent, the amount
held and the number of holding runs (`heldRuns`). Both also name the agent's
budget group (`groupName`) when it has one, and the lead agent
(`leadAgentName`) for a `run-tree` limit; a refused model request also gives
the agent's own `budgetUsd` (`agentBudgetUsd`). An `overrun_unavailable` event
holds the full cap or tree's numbers (`capUsd`, `spentUsd`, `heldUsd`,
`leftUsd`), the run's `baseBudgetUsd`, `grantedUsd` and `limitUsd`, and the
name of the group whose cap was full (`groupName`), which can be the lead's.

The run's error carries the same facts in one sentence after the code, for
example `coding_budget_exhausted: <sentence>`. A lead's sub-agent result
carries the sentence in a `budget` field. Pull request and issue comments and
check summaries show the amounts and the budget group's name only. See
[Run stopped out of budget](../help/errors/budget-exhausted.md).

Budget sentences name both parts when the run had an overrun, for example
"this run's $1.00 budget and its 10% allowed overrun ($1.10 in all)", or
"$1.00 budget and $0.05 of its 10% allowed overrun ($1.05 in all)" when only
part of it was available.

#### Finished work is delivered

A worker that finishes is pushed, and its pull request opened, even if its
cost ended over the limit (one reply can cost more than the hold placed for
it). The run's status is `succeeded`, and its status comment states the
overrun, for example "Spent $1.04, $0.04 (4%) over its $1.00 budget, within
its allowed overrun." (without the "within" part when it went past the limit).

#### Stopped for budget: the work so far is kept

When a run is stopped for budget and its worker ended cleanly, its changes so
far are pushed as the usual draft pull request, or added to the pull request it
was continuing. A new pull request's description starts "Stopped at its budget
before finishing; the changes so far are in this draft." A continuation leaves
the existing description as it is; its status comment says the run stopped.
The run's status stays
`budget_exhausted` and its `budgetEvents` are kept. The status comment points
at the pull request and says that mentioning the agent on it, or on the issue
the run came from, continues the work with a fresh budget: a comment
mentioning the App on GitHub, or the service account on a Jira issue.

- A new pull request's description and the run's summary then carry a
  `### Task` section: the request that started the run, quoted, with mentions
  defused and wrapper tags neutralised, and cut at 4 KiB with a
  `[task truncated]` marker. The agent's standing instructions are never
  included. The worker's own summary follows it, unless it is only the fixed
  budget sentence. A continuation reads the task from there, so it knows what
  the draft was for. The request text is shown in the draft, so anyone who can
  read the pull request can read it.
- While the draft's latest commit is the one the stopped run pushed, the
  automatic review is skipped: its check completes as neutral, titled
  "Skipped: stopped at its budget", and no [fix round](code-review-agents.md#automatic-review-fix-rounds)
  follows. A review that would start while that run is still finishing waits
  for its result. Marking the pull request ready for review, or pushing a new
  commit, gets a normal review; so does an explicit request (re-running the
  check, or a comment mentioning the App asking for a review). The skip
  applies to drafts only, because a neutral check counts as passing for branch
  protection.
- The status comment says the draft can be continued from the pull request, or
  from the issue it came from. See
  [Follow-ups on an issue](code-review-agents.md#follow-ups-on-an-issue).
- Such a pull request is not marked ready automatically. Marking ready looks at
  the last run that pushed to the pull request, so a later continuation that
  finishes makes it eligible again; a continuation that ends with no changes
  does not.
- The usual push checks still apply (protected paths, diff limits, access). If
  one refuses, or there are no changes, the run ends as `budget_exhausted`
  with nothing pushed.
- Unfinished work is never pushed onto a pull request that is no longer a
  draft (marked ready for review by wardby or a person). A continuation of
  such a pull request that stops for budget ends as `budget_exhausted` with
  nothing pushed. The draft state is read from the host; when the host cannot
  be asked, a pull request wardby marked ready counts as not a draft.
- Nothing is kept from a worker that crashed, timed out or was stopped.

## Turn limit (Claude Code and Gemini CLI)

A Claude Code or Gemini CLI run stops after a fixed number of agent turns
(model calls), 200 by default. On Gemini CLI it is the CLI's session turn
limit. Every file it reads, command it runs and edit it makes is a
turn, so raise the limit for agents that make large changes, or lower it to
stop runaway loops sooner:

```json
{ "id": "<coding agent id>", "codingProfile": { "maxTurns": 400 } }
```

`maxTurns` is 1 to 1000; `null` restores the default. It is fixed on each run
when the run is dispatched. A run that reaches it fails with failure category
`turn_limit` (worker error `coding_turn_limit`) rather than a generic stream
failure. The run's `budgetUsd` and `timeoutSec` still apply and are usually the
better limits. Codex runs have no turn limit, so `maxTurns` does not affect
them.

## Output tokens per reply (Claude Code and Gemini CLI)

A Claude Code or Gemini CLI run caps each model reply at 32000 output tokens by
default. Thinking counts toward that cap, so a model with adaptive or extended
thinking can reach it on a long reply; Claude Code then ends with an error that
the response exceeded the output token maximum, and the run fails as a stream
failure. Raise the cap per agent:

```json
{ "id": "<coding agent id>", "codingProfile": { "maxOutputTokens": 64000 } }
```

`maxOutputTokens` is 1024 to 128000 on Claude Code and 1024 to 65536 on Gemini
CLI (Gemini 4's output limit); `null` restores the default. Pick a value the
agent's model supports. It is fixed on each run when the run is
dispatched. The coding proxy reserves `maxOutputTokens` × the model's output
price (plus the request's input, see
[How a request's hold is estimated](#how-a-requests-hold-is-estimated)) against the run's budget for every
model request, so a higher cap needs a larger `budgetUsd`: at a $25/MTok output
price, 32000 tokens reserve $0.80 per request and 128000 reserve $3.20. A
request whose reservation does not fit in what is left of the budget is
refused and the run ends as `budget_exhausted` (see
[Why a run stopped](#why-a-run-stopped)), so a higher value makes a run
with a small budget end sooner. Only Claude Code and Gemini CLI agents take
`maxOutputTokens`; `create_agent` and `update_agent` refuse it on a Codex
agent, and changing an agent's provider to `codex` needs it set to `null` in
the same `update_agent` call (or before). Changing a provider to `gemini-cli`
needs a value of at most 65536 (or `null`).

On Claude Code, the 32000 default and `maxOutputTokens` need a Claude Code worker image from a
release that supports them (Wardby 0.7.0 or later). An older pinned image still
caps each reply at 4096 tokens, and rejects the input of a run whose agent sets
`maxOutputTokens` as invalid.

## Command time limit (Claude Code and Gemini CLI)

A Claude Code run gives each shell command it runs 10 minutes by default, and a
command may ask for at most 10 minutes. Both limits are capped at the run's
`timeoutSec`, so a run with `timeoutSec: 300` stops every command after 5
minutes. A command that runs out of time is stopped and returns exit code 124.

The operator sets the deployment's limits on the control plane (or coding
executor) with `CODING_BASH_DEFAULT_TIMEOUT_MS` and `CODING_BASH_MAX_TIMEOUT_MS`;
see [Control plane configuration](coding-worker-isolation.md#control-plane-configuration). They are not
per-agent settings. Codex runs don't use them.

A Gemini CLI run works differently: `CODING_BASH_DEFAULT_TIMEOUT_MS`, capped at
the run's `timeoutSec`, becomes the CLI's shell **inactivity** timeout, rounded
up to whole seconds. A command is stopped once it has printed nothing for that
long, however long it has run in all. The CLI has no per-command maximum, so
`CODING_BASH_MAX_TIMEOUT_MS` has no effect on Gemini CLI runs.

Claude Code runs get the limits only with a Claude Code tool runner image from Wardby 0.9.5
or later. An older tool runner image, including a custom `workerImageRef` built
from one, still stops each command after 2 minutes.

## Gemini CLI agents

A coding agent with `codingProfile.provider: "gemini-cli"` runs Google's Gemini
CLI on a Gemini 4 model, with the same sandbox, budget guard, run steps, MCP
tools, packages, services, branch-only and plan-document behaviour as Codex and
Claude Code. Like Codex, the CLI and the commands it runs share one container
(there is no separate tool runner).

### Models and credentials

| Backend          | Model ids                                                                                                  | Credential (held by the coding proxy only)                                                                                                                                       |
| ---------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google AI Studio | `google-ai-studio.gemini-4-neon`, `google-ai-studio.gemini-4-hydrogen`, `google-ai-studio.gemini-4-carbon` | `GEMINI_API_KEY` on the coding proxy; the control plane's `CODING_GEMINI_CREDENTIAL_REF` names it (default `env:GEMINI_API_KEY`)                                                 |
| Vertex AI        | `gemini-4-neon`, `gemini-4-hydrogen`, `gemini-4-carbon`, and the same ids prefixed `us.` or `eu.`          | The coding proxy's own Google identity (Application Default Credentials; Workload Identity on GKE) with `roles/aiplatform.user`, and `CODING_VERTEX_PROJECT` on the coding proxy |

The worker never holds a Google credential: it sends the run's capability, and
the proxy adds the real key or token. `CODING_VERTEX_PROJECT` falls back to
`VERTEX_PROJECT`, then `GOOGLE_CLOUD_PROJECT`; an invalid
`CODING_VERTEX_PROJECT` stops the proxy at start, and with no project a Vertex
run's model requests are refused with `vertex_project_unset`. Enable the Vertex
AI API (`aiplatform.googleapis.com`) on that project.

On a local Docker deployment, give the proxy credentials with the
`deploy/local/docker-compose.vertex-adc.yml` overlay (`WARDBY_VERTEX_ADC_FILE`,
an absolute path, and `CODING_VERTEX_PROJECT`; start the proxy with
`npm run coding:local:up:vertex`), as described in
[Start the trusted proxy](#start-the-trusted-proxy). The kind setup wires AI
Studio only.

### Images

`CODING_GEMINI_WORKER_IMAGE` is the image for the `node` toolchain, and
`CODING_GEMINI_WORKER_IMAGE_NODE_PYTHON_3_12`, `_3_13` and `_3_14` are the
images for the `node-python` toolchain, one per `toolchainVersion`. Build them
locally with `npm run gemini:images:local` (the `node` image and the
`node-python` image for Python 3.12). The release publishes
`wardby-gemini-coding-worker`, `wardby-gemini-coding-worker-node-python`
(Python 3.12), and `wardby-gemini-coding-worker-node-python-3-13` and `-3-14`. `deploy/gke` builds and pins all four, `deploy/kind-coding`
builds and pins the `node` and Python 3.12 images, and the Helm chart takes
them as `image.geminiCodingWorker*` values. A Gemini CLI agent without its
image is refused with `coding_provider_not_configured:gemini-cli`, or, on the
`node-python` toolchain, with `coding_toolchain_unsupported:gemini-cli`. On
Kubernetes and Substrate each image must be a registry digest
(`repo@sha256:...`); the control plane refuses to start otherwise.

### Settings

- `webTools`: `off` (default), `search` (Google Search grounding, the CLI's
  `google_web_search`), or `search-and-fetch` (also URL fetch, `web_fetch`).
  It takes effect on Gemini CLI agents only; Codex and Claude Code agents
  accept it with no effect. Google runs the search, and normally the fetch,
  itself, outside the run's tunnel hosts, and bills grounded queries separately
  from tokens: the run's budget does not see that charge.

  **URL fetch does not work yet on the Kubernetes or Docker launcher.** Before
  it asks Google to fetch a page, the Gemini CLI looks up the URL's address
  itself to check that it is not a private address, and it blocks the URL when
  that lookup fails. Runs on those launchers have no outside name lookup, so
  every URL is blocked: the fetch tool returns an error, the run goes on, and
  `search-and-fetch` behaves like `search`. On the Substrate launcher it
  depends on whether the sandbox resolves public names. A fix is planned.

  When Google's fetch fails or returns nothing, the CLI fetches the URL itself.
  That fallback needs outbound access from the run, which goes through the
  [CONNECT tunnel](coding-proxy-tunnel.md) and its allowlist like any other
  command's traffic.

- `subAgents` (default `true`, shared with Claude Code): the CLI's
  `invoke_agent` sub-agents, its built-in ones and any the repository defines
  in `.gemini/agents`. Every sub-agent and helper call uses the run's model and
  counts against the run's budget. When a repository agent file cannot be read
  safely enough to pin it to the run's model, sub-agents are turned off for
  that run (the worker logs a `gemini_sub_agents_disabled` warning). `false` turns them
  off.
- `maxTurns`: the CLI's session turn limit (default 200); a run that reaches it
  fails with `coding_turn_limit`. See [Turn limit](#turn-limit-claude-code-and-gemini-cli).
- `maxOutputTokens`: the cap on each reply, thinking included (default 32000; at
  most 65536). The proxy holds that many output tokens per request against the
  budget. See
  [Output tokens per reply](#output-tokens-per-reply-claude-code-and-gemini-cli).
- `claudeBareMode` is accepted and ignored; `workflow` is Claude Code only.
  `sessionResume` works as on Claude Code (see
  [Resume a run locally](#resume-a-run-locally)).
- Per-command time limit: `CODING_BASH_DEFAULT_TIMEOUT_MS` becomes the CLI's
  shell **inactivity** timeout, capped by the run's `timeoutSec`;
  `CODING_BASH_MAX_TIMEOUT_MS` has no effect. See
  [Command time limit](#command-time-limit-claude-code-and-gemini-cli).

### What the agent sees

- **Repository instructions:** `GEMINI.md`, `AGENTS.md` and `CLAUDE.md`, every
  one the CLI finds. A link or other non-regular file with one of those names
  anywhere in the checkout fails the run with `coding_context_file_refused`.
- **Repository skills** (`repoSkills`): `.gemini/skills` and `.agents/skills`.
  Skills are on only when `repoSkills` is true and the repository has one of
  those folders; a repository with neither runs with skills off, so the model
  is not offered the skill tool. The CLI's built-in skills are always turned off.
- **MCP tools:** an attached server's tools appear as
  `mcp_wardby_mcp_<server name>__<tool name>`. The CLI cuts a name longer than
  63 characters to its first and last 30 characters; run steps still show the
  full tool name. Two tools that come out the same refuse the run before it
  launches with `coding_failure_mcp_tool_names_collide` (see
  [the help article](../help/errors/coding-mcp-tool-names-collide.md)); rename
  a server or narrow the allowlist. As on Codex, the agent's shells
  share its container, so a Gemini CLI agent gets only the MCP tools the server
  marks read-only, and no native tools (`attach_tool` refuses it). On the Docker
  and Kubernetes launchers its shells can read the run's capability, as on
  Codex; see [MCP servers](mcp-servers.md#coding-agents).
- **The task text:** every `@` reaches the model as `\@` (the CLI would
  otherwise read the text after an `@` as a file to inline), and the model is
  told so.
- **Never applied from the repository:** `.gemini/settings.json`, `.env` files,
  extensions, hooks and a system prompt override. Custom commands
  (`.gemini/commands`) are never run: the task prompt never starts with `/`. A
  repository's `.gemini/policies` cannot undo the worker's own rules. The
  worker's settings are baked into the image, root-owned, under
  `/etc/gemini-cli`, and checked at every start together with the CLI version;
  a changed file or version fails the run with `worker_agent_cli_incompatible`.
- **Services:** sidecars, `docker` services and setup jobs work as on Codex;
  toolchain services need Claude Code. A service whose `testEnv` sets a
  variable the Gemini CLI run reserves (for example `GEMINI_MODEL`,
  `OTEL_EXPORTER_OTLP_ENDPOINT`, any name starting `GEMINI_CLI_` or
  `GEMINI_TELEMETRY_`, or `GOOGLE_CLOUD_LOCATION` on a Vertex model) refuses
  the run with `service_declaration_invalid`; see
  [Services for coding runs](coding-services.md#errors).
- **Resume:** `wardby resume` continues a Gemini CLI run in your own
  `gemini`; see [Gemini CLI runs](#gemini-cli-runs).
- **Substrate:** as for every provider, Substrate runs have no CONNECT tunnel
  yet; warm rounds are Claude Code only, so every Gemini CLI round starts
  fresh.

### Cost

The proxy prices each request from the catalog entry's rates (`get_model`
shows them). Gemini caches repeated input implicitly: after the first calls of
a conversation, most of each request's input is usually billed at the cached
input rate, while the first call of each conversation (the main session, and
each sub-agent) pays the full input rate. Set `budgetUsd` with the output hold
in mind: each request holds `maxOutputTokens` × the output price, plus its
input, until it settles (see
[How a request's hold is estimated](#how-a-requests-hold-is-estimated)).

### Sub-agents on Claude Code agents

`subAgents` is shared with Claude Code. A Claude Code agent created after the
upgrade defaults to `true`; Claude Code agents that existed before it are set
to `false` when the database is migrated, so they keep their behaviour. On
Claude Code, sub-agents (Claude Code's `Agent` tool) need
`claudeBareMode: false`: in bare mode, the default, `subAgents: true` is
accepted and has no effect. Sub-agents use the run's model and budget, and a
sub-agent may start its own. To turn them on for an existing agent:

```json
{ "id": "<coding agent id>", "codingProfile": { "subAgents": true, "claudeBareMode": false } }
```

## Resume a run locally

A Claude Code or Gemini CLI agent can keep a copy of each run's conversation so
a developer can later continue that session in their own Claude Code or Gemini
CLI. Keeping it is off by default. Turn it on per agent:

```json
{ "id": "<coding agent id>", "codingProfile": { "sessionResume": true } }
```

`sessionResume` applies to Claude Code and Gemini CLI agents (not Codex yet);
`create_agent` and `update_agent` refuse it on a Codex agent. Wardby keeps each
run's session, and `get_run_transcript` plus `npx @wardby/cli@latest resume`
continue it on a developer's machine (see
[Continue a run on your machine](#continue-a-run-on-your-machine)). This
section covers what is stored, how to set it up, and how to resume.

Session resume needs Claude Code worker images from a release that supports it
(Wardby 0.7.0 or later), and Gemini CLI worker images from the release that
added Gemini session resume. An older pinned image rejects the input of a run
whose agent sets `sessionResume` as invalid (`worker_input_failed`). To resume
locally the developer also needs their own `claude` or `gemini` install, signed
in; the resume command warns when their `gemini` is a different version from
the one that recorded the session.

**What is kept.** For a Claude Code run, the conversation as Claude Code recorded it: the user and
assistant messages, tool calls and their results, compaction summaries (so a
long run resumes from its last summary, as it would have in the worker), the
files and skills the agent loaded, and a session title. When Claude Code made
no title, the title is `wardby run <id>: ` and the first line of the task.
Records are kept whole. Removed: thinking blocks (they are tied to the account
and conversation that produced them and would not replay), the system prompt,
the worker's environment, date and budget reminders, account and
organisation details, billing records, and any record kind the pinned Claude
Code version is not known to write. The content is then redacted against the
values of the secrets attached to the agent, and the run's capability, registry
token and tunnel token are redacted by their token shape, for every coding
provider. If the agent's secrets cannot be loaded, nothing is stored.

**Gemini CLI.** For a Gemini CLI run the kept conversation is the session file
the CLI wrote for the run (under `~/.gemini/tmp/<project>/chats/`), as the CLI
wrote it, together with the CLI version that wrote it. The CLI's environment
context (the date, the operating system and the workspace file tree) is not
kept, as with Claude Code's worker environment, and records in a form the
pinned CLI version is not known to write are dropped. Redaction is the same as
above.

**Which runs.** Claude Code and Gemini CLI runs that finish, stop at their budget, or fail.
A run stopped with `stop_run` or ended by its timeout is not captured, because
its worker is removed before the transcript can be collected.

**When it is captured.** After the run's final status is written and before its
job is removed, so a control-plane copy that dies in between does not lose it:
another copy captures it, and the job stays until it has. A pod that cannot be
read is retried up to five times, then recorded as `not_captured`; a job that is
already gone is recorded as `not_captured` without retries (see
[Availability](availability.md#failures-and-recovery)).

**Who can read it.** Transcripts are stored from the first run
with `sessionResume` on. Anyone who can read a run (its triggerer and the
agent's owner, as for `get_run`) can download its transcript, and so everything the agent saw and wrote, including file
contents and command output from the repository. Redaction covers secret
values, not other sensitive text. Enable `sessionResume` only for agents whose
runs you are comfortable sharing with everyone who can read them.

**Where it is stored.** In the server's blob store, as a gzip-compressed
object under the `run-transcripts/` prefix. When a run's context was
compacted, only what a resume loads is kept: the last compaction's summary,
the messages that compaction kept, and everything after it. Earlier history
is never loaded on resume, so it is not stored.

**Size limits.** `RUN_TRANSCRIPT_MAX_BYTES` caps the stored transcript,
measured before compression (default 10 MiB, at most 64 MiB). A larger
transcript is not stored. While the run works, its worker keeps the raw
session in its own in-memory scratch of up to 80 MiB, which counts toward the
run's memory, and reads at most 64 MiB of it when the run ends. Each run
records a status of `stored`, `too_large`, `not_captured` or `failed`, with a
short reason code and no content.

**Secrets that change mid-run.** When the run launches, the server records
which secrets the agent is given and when each last changed (identity and
change time only, never a value). When the run ends it compares them with the
current ones. If any secret changed in between (a new value, an OAuth sign-in
or token refresh, a broker change, or a secret attached or detached, directly
or through an MCP server), the session may hold an old value that redaction
no longer knows, so nothing is stored: the status is `not_captured` with
reason `secrets_changed`. Avoid rotating an agent's secrets while a run you
want to resume is in progress.

The blob store settings must be present on the **server process** (the
control plane that launches coding runs), not only on the coding proxy. The
server also needs its secret cipher, which it has in a normal setup.

| Variable                                       | Default | Purpose                                                                           |
| ---------------------------------------------- | ------- | --------------------------------------------------------------------------------- |
| `BLOB_STORE`                                   |         | `local`, `gcs` or `s3`. Without it no transcript is stored.                       |
| `BLOB_STORE_LOCAL_DIR`                         |         | Directory for `BLOB_STORE=local`.                                                 |
| `BLOB_STORE_GCS_BUCKET`                        |         | Bucket for `BLOB_STORE=gcs`.                                                      |
| `BLOB_STORE_S3_BUCKET`, `BLOB_STORE_S3_REGION` |         | Bucket and region for `BLOB_STORE=s3`.                                            |
| `BLOB_STORE_S3_ENDPOINT`                       |         | Optional: an S3-compatible endpoint for `BLOB_STORE=s3`.                          |
| `RUN_TRANSCRIPT_RETENTION_DAYS`                | `30`    | Days to keep a transcript, a whole number from 1 to 3650.                         |
| `RUN_TRANSCRIPT_MAX_BYTES`                     | 10 MiB  | Largest transcript stored, in bytes before compression, from 1048576 to 67108864. |

**Retention.** Expired transcripts are pruned whenever a new one is stored.
For GCS and S3, also add a bucket lifecycle rule that deletes objects under
the `run-transcripts/` prefix after the same number of days, so objects are
removed even when no new run is stored. The reference GKE and AWS modules
create that rule for you (below).

**Set it up per deployment.** Use a bucket of its own for transcripts, not the
dependency cache bucket, and give access to the control plane only: a
transcript holds everything the run saw, and the coding proxy and workers have
no need for it.

- **GKE**: set `session_transcripts_enabled = true` and a unique
  `session_transcripts_bucket_name` (optionally
  `session_transcripts_retention_days`, default 30) in `terraform.tfvars`, and
  deploy with `WARDBY_SESSION_TRANSCRIPTS=true deploy/gke/up.sh`. Terraform
  creates the bucket and its lifecycle rule and grants the control plane's
  service account alone; `up.sh` gives the control plane `BLOB_STORE=gcs`, the
  bucket and the matching `RUN_TRANSCRIPT_RETENTION_DAYS`. See
  [`deploy/gke/README.md`](../deploy/gke/README.md#session-transcripts).
- **AWS (EKS)**: set the Terraform variables of the same names, then give the
  control plane container `BLOB_STORE=s3`, `BLOB_STORE_S3_BUCKET` (the
  `session_transcripts_bucket` output), `BLOB_STORE_S3_REGION` and
  `RUN_TRANSCRIPT_RETENTION_DAYS` (the `session_transcripts_retention_days`
  output). See
  [`deploy/aws/README.md`](../deploy/aws/README.md#session-transcripts).
- **kind harness**: the control plane runs on your host, so set
  `BLOB_STORE=local` and `BLOB_STORE_LOCAL_DIR` (a directory on your host) in
  the environment you start it with. Nothing changes in the cluster.
- **Docker quickstart**: the server runs on your host. Add `BLOB_STORE=local`
  and `BLOB_STORE_LOCAL_DIR` (an absolute directory on your host) to
  `.wardby/.env` and restart. The coding proxy container keeps its own
  dependency cache store and is not affected. A local directory has no
  lifecycle rule, so expired transcripts are removed only when new ones are
  stored.

**Startup checks.** With `JOB_LAUNCHER` set to `docker` or `kubernetes`, a
half-set `BLOB_STORE` (the kind set but its bucket or directory missing), or an
invalid `RUN_TRANSCRIPT_RETENTION_DAYS` or `RUN_TRANSCRIPT_MAX_BYTES`, stops the server at startup with a
message naming the variable.

**Custom worker images.** An agent that sets `workerImageRef` must rebuild its
image from a release that includes session resume. Until then a Claude Code
agent's runs fail at input (`worker_input_failed`). A Gemini CLI agent's image
must be built FROM a release that includes Gemini session resume; an older one
keeps no transcript, and `get_run_transcript` reports `not_captured` with
reason `missing`. `update_agent` warns about this when you turn
`sessionResume` on, and also warns when the server has no blob store.

### Continue a run on your machine

Ask your MCP client to call `get_run_transcript` with the run's id. It takes
the same access as `get_run` (the run's triggerer or the agent's owner) and
returns:

- `status`: `stored` when the transcript can be resumed. Otherwise the status
  (`none`, `too_large`, `not_captured`, `failed`, `expired`, `unavailable` or
  `unsupported`), its `reason`, and what it means; no link.
- `sessionId`, `repository`, `branch` (the branch the run pushed, or its head
  branch), `baseSha`, `sizeBytes` and `expiresAt` (when the transcript is
  deleted).
- `download.url` and `download.expiresAt`: a signed download link that works
  for 10 minutes.
- `command`: `npx @wardby/cli@latest resume -`. It asks for the link; paste
  `download.url`.

The transcript itself never enters your MCP client's conversation, only the
link. Run the command in a terminal. You can also pass the link as an
argument (`npx @wardby/cli@latest resume '<link>'`) or pipe it in, but an argument stays
in your shell history and in the process list while the CLI runs, so
pasting it at the prompt is the safer default.

- For a GitHub repository, run it inside a clone of that repository. It
  fetches the run's branch from the remote that points at the repository and
  adds a detached git worktree next to the clone, named
  `<clone>-run-<last 8 characters of the run id>`.
- For a `local:` repository, run it anywhere on the server's machine. The
  worktree is added from that repository, next to it. A `local:` path names
  a folder on the server's machine, so it is used only when the link comes
  from this machine (`127.0.0.1`, `localhost` or `[::1]`, as with a stdio MCP
  server). For a link from any other server the command stops with
  `local_repository_refused` unless you pass `--here`, or `--dir <path>` to
  check the run out from that folder anyway.
- A detached worktree works even while the branch is checked out somewhere
  else. When the branch no longer exists (for example a failed run that
  pushed nothing), the run's base commit is checked out instead, with a
  warning that the run's changes are not in it.

```text
npx @wardby/cli@latest resume - [--dir <path> | --here] [--force] [--print]
```

| Option         | Effect                                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------------------- |
| `--dir <path>` | Put the worktree at `<path>` instead of the default.                                                      |
| `--here`       | Skip the checkout and continue in the current directory as it is.                                         |
| `--force`      | Replace a different session file already imported for this run.                                           |
| `--print`      | Print the `claude` or `gemini` command instead of starting it (also when that CLI is not on your `PATH`). |

The command downloads the transcript and checks its SHA-256 against the
server's before writing anything. It writes two files, both readable only by
you, under `~/.wardby/sessions/<run id>/`: the session as
`<session id>.jsonl`, and `mcp-config.json`. It never writes to Claude Code's
own configuration directory. It then starts Claude Code in the worktree:

```text
claude --resume ~/.wardby/sessions/<run id>/<session id>.jsonl \
  --mcp-config ~/.wardby/sessions/<run id>/mcp-config.json \
  --system-prompt-snapshot off --append-system-prompt '<move note>'
```

- **The move note** tells the model the session moved from the worker:
  `/workspace` (where the run's commands ran) is now the worktree, and the
  worker's tool is gone. `--system-prompt-snapshot off` makes Claude Code
  apply the note to a resumed conversation. It needs Claude Code 2.1.257 or
  later; for an older version that `claude --version` reports, it is left
  out. When the version cannot be read (for example `claude` is not on
  `PATH`), the printed command includes it and says so: remove it if your
  Claude Code is older than 2.1.257.
- **The stand-in tool server.** Every command in a run went through the
  worker's `run_command` tool (`wardby_tools`). The MCP config starts a
  stand-in with the same name and input schema from the same wardby install,
  so the resumed session shows the run's calls and their output. Under `npx`,
  `mcp-config.json` points into the npx cache; if that cache has been
  cleaned, run `wardby resume` again to rewrite it. The stand-in
  runs nothing: any call answers that the session moved and to use the local
  Bash, Read and Edit tools in the worktree.
- **Importing again.** An identical session file is reused. A file that has
  grown because you continued the session locally is kept, so running the
  command again picks up where you left off. Any other different file is
  refused unless you pass `--force`. An existing worktree of the same
  repository at the target path is reused as it is, with a warning when it
  is at a different commit from the run's.
- **Removing an import.** Delete `~/.wardby/sessions/<run id>/` and remove
  the worktree with `git worktree remove <path>`. The command prints both.
- Claude Code and Gemini CLI runs can be resumed; for Codex runs the tool
  returns `unsupported`.

#### Gemini CLI runs

For a Gemini CLI run the command checks the run out the same way, then
restores the session into your own Gemini CLI store, `~/.gemini`, where
`gemini` looks for the sessions of the folder it starts in. Nothing is written
under `~/.wardby/sessions/`.

- `~/.gemini/projects.json` gains an entry for the worktree's path (with
  symbolic links resolved), named `wardby-run-<run id>`. When the path already
  has an entry, its name is reused. Other entries are kept as they are, and
  the file is replaced atomically.
- `~/.gemini/tmp/<name>/.project_root` holds the worktree's path, and
  `~/.gemini/tmp/<name>/chats/session-wardby-<run id>.jsonl` the session. Both
  are readable only by you; no other project's files are touched.

It then prints the move note and starts Gemini CLI in the worktree:

```text
gemini --resume <session id>
```

- **Paste the move note as your first message.** Gemini CLI has no flag for
  adding it, so it is printed instead: the same note Claude Code gets, with a
  last sentence saying the run's wardby MCP tools (`mcp_wardby_mcp_...`) are
  gone and to use your local tools in the worktree.
- **Your own sign-in.** `gemini` runs with your own Gemini CLI settings and
  authentication; nothing from the worker is restored.
- **CLI version.** The session was recorded with the worker image's Gemini
  CLI. When `gemini --version` reports another version, the command warns
  that it may not load the session.
- **Refusals.** It stops with nothing changed when `~/.gemini/projects.json`
  is not in the shape Gemini CLI writes, when the project's `.project_root`
  names another folder, when another folder already uses the name
  `wardby-run-<run id>`, or when any of the files or folders it writes under
  `~/.gemini` is a symbolic link.
- **Importing again** follows the same rules as for Claude Code: an
  identical session file is reused, a longer one that starts with it is kept,
  and any other is replaced only with `--force`.
- **Removing an import.** Delete the session file and remove the worktree;
  the command prints both. The `projects.json` entry stays, and is reused if
  you import the run again.

**The link is a credential.** Anyone who has it can download the transcript
until it expires, without signing in. Do not paste it into chats, issues or
logs. It works only for the run and person it was made for, and only while
that person can still read the run. Over the HTTP transport it points at the
server's own address (`MCP_CANONICAL_URI`'s origin). Over stdio it points at a
local port the MCP server opens on `127.0.0.1` while links are in use, so
your MCP client must stay connected until the download finishes. On a
multi-instance HTTP deployment a link made on one instance works on every
other: each instance derives the key that signs links from `SECRET_APP_KEY`,
which they already share (set `REQUEST_STATE_KEY`, 32 bytes of hex, the same
on every instance, to use a key of your own instead). A link made by a stdio
server is never accepted by the HTTP route. `wardby resume` sends the link only over HTTPS, or over plain
HTTP to this machine.

The token is in the link's query string (as with the secret-entry form's
links). Exclude `/run-transcripts/download` (and `/elicit/secret`) from
load-balancer, ingress and proxy access logs, or log those paths without
their query string.

The download responds with the gzip-compressed transcript and the headers
`x-wardby-sha256`, `x-wardby-session-id` and `x-wardby-transcript-meta` (the
run's repository and refs, as base64url JSON). A refused download returns
JSON `{ "error": "<code>" }`; `wardby resume` explains each code (see the
`errors/run-transcript-download` help article).

## Run steps

Claude Code, Codex and Gemini CLI runs record their steps (each command with its status, and
what the model said, one short line each) when the server's run-steps listener is
set up: `WARDBY_RUN_STEPS_LISTEN` on `wardby serve` and `WARDBY_RUN_STEPS_URL` on
the coding proxy. Without them, coding runs record no steps. Read the steps with
`get_run_steps`. The Docker quickstart registers the stdio `wardby mcp` server,
which never runs the listener, so setting `WARDBY_RUN_STEPS_URL` on its proxy
alone does nothing: coding runs' steps need a `wardby serve` with
`WARDBY_RUN_STEPS_LISTEN`. The proxy takes `WARDBY_RUN_STEPS_URL` from the
environment (for example `http://host.docker.internal:8792`); see
[Run steps](debugging-agent-runs.md#run-steps) and, for binding the listener
safely, [Run steps in Security deployment](security-deployment.md#run-steps).
For a coding agent whose owner sets `runSteps` to `detail`, also set
`WARDBY_RUN_STEPS=detail` on the proxy, or no tool output is sent; see
[Run steps](debugging-agent-runs.md#run-steps).

## Stop the setup

```sh
npm run coding:local:down
```

This stops the local database and proxy but leaves the named Postgres volume in
place. It does not alter agent records, GitHub branches, or pull requests.
