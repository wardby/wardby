---
id: errors/worker-agent-cli-incompatible
title: The coding agent CLI in the worker image is not the expected one (worker_agent_cli_incompatible)
summary: A Gemini CLI run stopped before starting because its worker image changed the baked Gemini CLI configuration or version.
audience: operator
tags: [error, worker_agent_cli_incompatible, job_worker_agent_cli_incompatible, gemini-cli, workerImageRef, preflight]
appliesTo: ">=0.11.0"
---

# The coding agent CLI in the worker image is not the expected one

`worker_agent_cli_incompatible` (failure category `preflight`, error
`coding_failure_preflight`) means a Gemini CLI run's worker refused to start the
CLI. Before every run the worker checks what it was built and tested with:

- `/etc/gemini-cli/settings.json` and `/etc/gemini-cli/policies/wardby.toml`
  exist, are owned by root, are not writable by group or others, and have
  exactly the contents of this release; `/etc/gemini-cli` holds no other files;
- `gemini --version` prints the Gemini CLI version this release pins;
- the CLI did not stop with a fatal configuration error (exit 41, 42, 52 or 55)
  or reject its command line ("Unknown arguments").

The standard `wardby-gemini-coding-worker` images always pass. A custom image
(`codingProfile.workerImageRef`) fails when it changed or removed those files,
installed another Gemini CLI version, or runs as a different setup.

## What to do

1. Rebuild the custom image `FROM` this release's `wardby-gemini-coding-worker`
   image (or its `-node-python` variant), adding only your languages and tools.
   Do not touch `/etc/gemini-cli` or reinstall `@google/gemini-cli`.
2. After upgrading Wardby, rebuild custom images from the new release's image:
   each release pins its own CLI version and settings hash.
3. Check that the control plane, coding proxy and worker images are the same
   Wardby release.

See [Gemini CLI coding agents](../gemini-cli-agents.md),
[Build a custom worker image](../build-worker-image.md) and
[Google Gemini models](../gemini-models.md).
