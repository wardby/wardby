---
id: resume-runs-locally
title: Resume coding runs locally (sessionResume, get_run_transcript, wardby resume)
summary: Keep each Claude Code or Gemini CLI run's redacted conversation with sessionResume, fetch it with get_run_transcript, and continue it on your machine in claude or gemini with npx @wardby/cli@latest resume.
audience: operator
tags: [sessionResume, wardby resume, get_run_transcript, transcript, blob-store, WARDBY_SESSION_TRANSCRIPTS, gemini-cli]
appliesTo: ">=0.7.0"
---

# Resume runs locally

`sessionResume` makes a Claude Code or Gemini CLI agent keep a redacted copy of each run's
conversation, available through `get_run_transcript`. `npx @wardby/cli@latest resume`
continues a stored session locally, in Claude Code or Gemini CLI as the run used.
`sessionResume` is off by default and is not available for Codex agents.
It needs Claude Code worker images from Wardby 0.7.0 or later, and Gemini CLI worker images from the
release that added Gemini session resume.

## Turn it on

```json
{ "id": "<coding agent id>", "codingProfile": { "sessionResume": true } }
```

Use `update_agent` or `create_agent`. The server needs a blob store
(`BLOB_STORE`, with `BLOB_STORE_LOCAL_DIR`, `BLOB_STORE_GCS_BUCKET`, or
`BLOB_STORE_S3_BUCKET` and `BLOB_STORE_S3_REGION`, plus the optional
`BLOB_STORE_S3_ENDPOINT` for an S3-compatible store) set on the **server
process** that launches coding runs, not only on the coding proxy. Without a
blob store nothing is stored, and `update_agent` warns you.

## What is stored

- The conversation as Claude Code recorded it (for Gemini CLI, the CLI's own session file; see
  [Gemini CLI transcripts](#gemini-cli-transcripts)): user and assistant messages,
  tool calls and their results, compaction summaries, files and skills the
  agent loaded, and a session title (`wardby run <id>: <task>` when Claude
  Code made none).
- Removed: thinking blocks, the system prompt, the worker's environment, date
  and budget reminders, account and organisation details, and billing
  records.
- Redacted: the values of the agent's attached secrets, plus the run's
  capability, registry token and tunnel token by their token shape. If the agent's secrets
  cannot be loaded, nothing is stored.
- Not stored when one of the agent's secrets changed while the run ran (a new
  value, an OAuth sign-in or token refresh, a broker change, or a secret
  attached or detached, directly or through an MCP server): the session may
  hold the old value, which redaction no longer knows. The status is
  `not_captured` with reason `secrets_changed`. Wardby compares the secrets by
  identity and last change time only, never by value.
- Stored for runs that finish, stop at their budget, or fail. Not stored for
  runs stopped with `stop_run` or ended by their timeout.
- Stored gzip-compressed under the `run-transcripts/` prefix. When the run's
  context was compacted, only what a resume loads is kept: the last
  compaction's summary, the messages it kept, and everything after it.
- Captured after the run ends and before its job is removed. A pod that cannot be
  read is retried up to five times before the run records `not_captured`; if the
  job is already gone the run records `not_captured` at once.
- At most `RUN_TRANSCRIPT_MAX_BYTES` per run, measured before compression
  (default 10 MiB, at most 64 MiB). Each run records a status (`stored`,
  `too_large`, `not_captured` or `failed`) with a reason code.

For a short line-per-step record of any run, without a blob store and without
continuing it, see `run-steps`; from 0.9.0 its `detail` level is a lighter way to
see tool output without a transcript.

## Who can read it

Transcripts are stored from the first run with `sessionResume` on. Anyone
who can read a run (its triggerer and the agent's owner, as for `get_run`)
can download its transcript, which includes
what the agent saw in the repository and in command output. Redaction removes secret
values, not other sensitive text. Turn this on only for agents whose runs you
are comfortable sharing with everyone who can read them.

## Gemini CLI transcripts

For a Gemini CLI run what is stored is the session file the CLI wrote
(`~/.gemini/tmp/<project>/chats/`), as the CLI wrote it, with the same
redaction, plus the CLI version that wrote it. The CLI's environment context
(date, operating system, file tree) is not kept. A Gemini CLI agent with
`workerImageRef` needs an image built FROM a release that includes Gemini
session resume; with an older one `get_run_transcript` reports `not_captured`
(reason `missing`).

## Continue a run on your machine

1. Ask your MCP client to call `get_run_transcript` with the run id (same
   access as `get_run`). For a stored transcript it returns a download link
   that works for 10 minutes and the command to run; otherwise the status
   (`none`, `too_large`, `not_captured`, `failed`, `expired`, `unavailable`,
   `unsupported`) and what it means.
2. Run the command in a terminal, `npx @wardby/cli@latest resume -`, and paste the link
   when it asks. (A link given as an argument stays in shell history and the
   process list.) For a GitHub repository, run it inside a clone of that
   repository. A `local:` repository is used only when the link comes from
   this machine (a stdio MCP server); otherwise pass `--here` or `--dir`.

It verifies the download's SHA-256, writes the session to
`~/.wardby/sessions/<run id>/<session id>.jsonl` (mode 0600, never into
Claude Code's own config directory), adds a detached git worktree of the
run's branch next to the repository (the base commit, with a warning, when
the branch is gone), and starts `claude --resume` there. A stand-in
`wardby_tools` server shows the run's `run_command` calls but runs nothing,
and a note tells the model `/workspace` is now the worktree.

Options: `--dir <path>` (worktree location), `--here` (no checkout),
`--force` (replace a different imported session file), `--print` (print the
`claude` or `gemini` command instead of starting it). The command passes
`--system-prompt-snapshot off` so the move note applies; remove it for a
Claude Code older than 2.1.257 when the version could not be read. Under
`npx`, the MCP config points into the npx cache: run `wardby resume` again if
the cache was cleaned.

### Gemini CLI runs

For a Gemini CLI run the session goes into your own `~/.gemini` instead: an
entry for the worktree's path in `projects.json` (named `wardby-run-<run id>`,
or the name the path already has), the path in
`tmp/<name>/.project_root`, and the session as
`tmp/<name>/chats/session-wardby-<run id>.jsonl` (mode 0600). Other projects'
entries and sessions are left as they are. It then prints the move note and
starts `gemini --resume <session id>` in the worktree, with your own Gemini CLI
sign-in. **Paste the note as your first message**: Gemini CLI has no flag for
adding it. There is no stand-in tool server; the note says the run's wardby
MCP tools are gone.

It warns when your `gemini --version` differs from the version that recorded
the session, and stops with nothing changed when `projects.json` is not in
Gemini CLI's shape, the project's `.project_root` names another folder,
another folder already uses the name, or a file or folder it writes is a
symbolic link. To remove the import, delete the session file and the worktree
(both printed). See
[Gemini CLI runs](../docs/coding-agent-setup.md#gemini-cli-runs) and
`gemini-cli-agents` (Wardby 0.11.0 and later).

The link is a credential until it expires: do not share it. Over stdio it
points at a local port the MCP server opens, so keep your MCP client
connected until the download finishes. The token is in the link's query
string: keep `/run-transcripts/download` out of load-balancer and ingress
access logs. Refusals:
[Run transcript download refused](errors/run-transcript-download.md).

## Retention

`RUN_TRANSCRIPT_RETENTION_DAYS` is a whole number from 1 to 3650 (default 30).
Expired transcripts are pruned when new ones are stored. On GCS or S3 also add
a bucket lifecycle rule on the `run-transcripts/` prefix.

## Set it up per deployment

Give transcripts a bucket of their own, not the dependency cache bucket, that
only the control plane can use.

- GKE: `session_transcripts_enabled` and `session_transcripts_bucket_name` in
  Terraform (optionally `session_transcripts_retention_days`), then
  `WARDBY_SESSION_TRANSCRIPTS=true deploy/gke/up.sh`. Terraform adds the
  lifecycle rule; `up.sh` passes the same retention to the control plane.
- AWS: the same Terraform variables, then give the control plane `BLOB_STORE=s3`,
  the `session_transcripts_bucket` output as `BLOB_STORE_S3_BUCKET`,
  `BLOB_STORE_S3_REGION`, and the `session_transcripts_retention_days` output as
  `RUN_TRANSCRIPT_RETENTION_DAYS`.
- kind harness and Docker quickstart: the server runs on your host. Set
  `BLOB_STORE=local` and `BLOB_STORE_LOCAL_DIR` in its environment (for the
  quickstart, in `.wardby/.env`).

## Startup and custom images

With `JOB_LAUNCHER` set to `docker` or `kubernetes`, a half-set `BLOB_STORE`
or an invalid `RUN_TRANSCRIPT_RETENTION_DAYS` or `RUN_TRANSCRIPT_MAX_BYTES` stops
the server at startup,
naming the variable. An agent with its own `workerImageRef` image must rebuild
it from a release that includes session resume (see
[Build a tool runner image for a Claude Code agent](help://build-claude-code-image)),
or its runs fail at input with `worker_input_failed`.

A run over several repositories resumes with only `/workspace` mapped; see
[Several repositories in one coding run](multi-repository-runs.md).

Full setup: [Resume a run locally](../docs/coding-agent-setup.md#resume-a-run-locally).
See also [Choose a native or coding agent](help://creating-agents).

The `wardby-runs` Claude Code plugin can start the import from a run's detail
(**Continue locally**); see `claude-code-run-pane` (Wardby 0.8.0 and later).
It runs the import in your clone of the run's repository, suggested as a folder
of that name beside the session's folder. When no folder is there, the pane
lists any folders nearby whose git remote is the repository (**Use**, which
continues there) and, when the run's pull request names its host, offers
**Clone** to clone it there with your own git login first. Or type the path of
your clone and press **Continue locally** again. After the import, the pane shows the
command to continue the session and, under it, the commands that remove the
import once you are done (`git -C <clone> worktree remove <worktree>` and
`rm -r ~/.wardby/sessions/<run id>`), with **Copy cleanup**. Your clone is
left as it is.
