# Bring-Your-Own Coding-Worker Images

wardby ships worker images for `node` and `node-python` toolchains
(`src/coding-worker/Dockerfile`, `Dockerfile.node-python`). For any other
language toolchain (Ruby, PHP, .NET, ...), build your own image on top of
wardby's published **driver base image** and point your agent's
`workerImageRef` at it, instead of waiting for wardby to hand-author a new
`Dockerfile.<toolchain>`.

The driver image is for Codex agents. Gemini CLI and Claude Code agents' images
start from other bases; see
[Codex, Gemini CLI and Claude Code](#codex-gemini-cli-and-claude-code).

## The driver image

`ghcr.io/wardby/wardby/wardby-coding-worker-driver` contains wardby's
compiled Node.js coding-worker driver, `git`, `ca-certificates`, and the
`wardby` user (uid/gid 10001) — nothing language-specific. It's built from
`src/coding-worker/Dockerfile.driver` and published on `driver-vN` git tags;
each release's GitHub Release notes carry the resolved
`@sha256:...` digest to pin. `wardby doctor` prints the digest your installed
version's own workers are built on ("Base image for your own worker images:
…"); build on that one so your image matches the run input your Wardby sends.
From Wardby 0.9.3 a coding task can be up to 64 KiB; an image built on a driver
older than `driver-v28` still refuses a task over 16 KiB, so a long task fails
on it. Rebuild custom images on the current driver when you upgrade.

An MCP assistant connected to Wardby can do the whole procedure for you: the
`build-worker-image` help article walks it through finding the toolchain,
writing and checking the Dockerfile, and setting `workerImageRef`.

The image deliberately stops before setting `USER`, `WORKDIR`, or
`ENTRYPOINT`, and before any of the hardened binary-absence checks wardby's
own images run. Those depend on what you install on top — some toolchains
(Ruby native gems, .NET native interop) legitimately need a compiler, so
there's no one-size-fits-all hardening rule. Your derived Dockerfile owns
that decision and must finish the job itself.

## Writing your Dockerfile

`src/coding-worker/Dockerfile.node-python` in this repo is the reference
example — it's a real, CI-built image built this same way. The shape is:

```dockerfile
FROM ghcr.io/wardby/wardby/wardby-coding-worker-driver@sha256:<pin the real digest from a driver-vN release>
RUN apt-get update \
    && apt-get install -y --no-install-recommends <your toolchain packages> \
    && rm -rf /var/lib/apt/lists/*
# Assert the binaries your sandbox must not contain are absent. Adjust the
# list to what your toolchain actually needs — e.g. a native-extension
# ecosystem may need to keep a compiler and drop this line for it.
RUN test ! -e /usr/bin/docker \
    && test ! -e /usr/bin/ssh \
    && test ! -e /usr/bin/curl \
    && test ! -e /usr/bin/wget \
    && test ! -e /usr/bin/sudo
USER 10001:10001
ENV NODE_ENV=production HOME=/home/wardby
WORKDIR /workspace
ENTRYPOINT ["node", "/opt/wardby/coding-worker/main.js"]
```

Provide the command names your ecosystem's tooling and docs actually use.
A worker only has what you install: Debian's `python3` package ships no
`python`, so a task that runs `python -m pytest` — as most Python projects'
own READMEs tell it to — reports a failed command even when the suite is
green. `Dockerfile.node-python` symlinks `python` to `python3` for exactly
that reason, and asserts both work.

### Design for the run's filesystem

A run's root filesystem is read-only; `/tmp` and `/home/wardby` are empty
`noexec` tmpfs mounts of 16 to 64 MB (anything the image put there is hidden);
`/workspace` (the checkout, `CODING_DISK_MB` large, or the agent's
`codingProfile.workspaceDiskMb`) is the only place a run can write and execute;
and a run reaches no package registry except Wardby's npm and PyPI proxy. So:

- point every cache, build output and temp directory under `/workspace/.cache/`
  (a `.cache` folder is never collected into the result, at any depth), and
  create those directories from a small wrapper around the toolchain command,
  keeping the `ENTRYPOINT` unchanged. For Go: `GOCACHE`, `GOTMPDIR` (`go test`
  runs its test binary from there) and `GOMODCACHE`;
- bake dependencies into a read-only location the toolchain only reads from
  (Go: a file-based module proxy filled by `go mod download`, used through
  `GOPROXY=file://...`); a baked cache cannot be written to during a run;
- add build folders that stay in the checkout (Maven `target`, Gradle `build`)
  to `codingProfile.collectExclude`.

Before using the image, run the project's tests against a throwaway clone with
a run's restrictions: `--read-only`, `--tmpfs /tmp:rw,noexec,nosuid,size=64m`,
`--tmpfs /home/wardby:rw,noexec,nosuid,size=64m,uid=10001,gid=10001`,
`--network none`, `--user 10001:10001`, `--cap-drop ALL` and
`--security-opt no-new-privileges`. The `build-worker-image` help article has a
complete Go Dockerfile that passes this check, recipes for Rust and Java, and
the exact command.

### Build and pin it

On a local quickstart install with the Docker launcher, `workerImageRef` can be
the local image ID (`docker image inspect --format '{{.Id}}' <your-tag>`).
Otherwise, build it, push it to your own registry, and note the resulting digest —
`docker inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' <your-tag>`
after a push lists one digest per registry the image is in: take the one in
the registry your cluster pulls from, not simply the first. Or read it straight
from `docker buildx build --push`'s output.

On Kubernetes and Substrate, `workerImageRef` must be a registry digest; Wardby
never uses a local image ID there.

### Substrate launcher

On the Substrate launcher (`JOB_LAUNCHER=substrate`), also add the Substrate
bridge layer from your release's `wardby-substrate-codex` image: see
[`Dockerfile.custom-codex-example`](../src/substrate-bridge/Dockerfile.custom-codex-example)
and [Custom images](substrate-backend.md#custom-images). The layer does nothing
on Docker and Kubernetes, so one image serves every launcher. Rebuild it on
each release's bridge.

## Pointing an agent at it

Set `CodingAgentProfile.workerImageRef` to your image's digest (a mutable
tag is rejected — see `isImmutableDockerImage` in
`src/providers/jobs/docker-isolation.ts`). Through the MCP API, that means
passing `workerImageRef` inside `codingProfile` on `create_agent` or
`update_agent`.

**This requires the `agents:admin` scope**, not just `agents:write` —
`workerImageRef` bypasses wardby's own curated toolchain matrix entirely, so
setting or changing it is gated the same way `make_owner` is: a caller with
only `agents:write` can still manage coding agents normally (including
picking `toolchain`/`toolchainVersion` from wardby's own images), but cannot
point one at an arbitrary image without the step-up scope. The scope alone
isn't enough: the caller must also hold the admin role (see
[roles and privileged operations](security-deployment.md#roles-and-privileged-operations)).

## Codex, Gemini CLI and Claude Code

A Codex or Gemini CLI agent runs in one container, and its commands run there
too. A Claude Code agent uses two containers: one runs Claude Code and holds its
API key; the other runs the agent's commands and has your repository.
`workerImageRef` always replaces the container that runs commands.

|                                     | Codex agent                                                       | Gemini CLI agent                                                                                                    | Claude Code agent                                                                                               |
| ----------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| What `workerImageRef` replaces      | the agent's only container                                        | the agent's only container                                                                                          | the container that runs commands                                                                                |
| Build your image `FROM`             | [the coding-worker driver image](#the-driver-image) (`driver-vN`) | the `wardby-gemini-coding-worker` image from the same wardby release (or `wardby-gemini-coding-worker-node-python`) | the `wardby-claude-tool-runner` image from the same wardby release (or `wardby-claude-tool-runner-node-python`) |
| Rebuild when                        | the driver image changes                                          | you upgrade wardby                                                                                                  | you upgrade wardby                                                                                              |
| Claude Code itself runs on          | —                                                                 | —                                                                                                                   | wardby's standard image, never yours                                                                            |
| On the Substrate launcher, also add | the bridge layer from `wardby-substrate-codex`                    | the bridge, built with `src/substrate-bridge/Dockerfile.gemini`                                                     | the bridge layer from `wardby-substrate-tool`, or build `FROM` `wardby-substrate-tool`                          |

The driver image sections above are for Codex. The next subsection is for
Gemini CLI, and the ones after it are for Claude Code. In those, "tool runner"
means the container that runs a Claude Code agent's commands.

### Build a custom image for a Gemini CLI agent

Build `FROM` this release's `wardby-gemini-coding-worker` image (or
`wardby-gemini-coding-worker-node-python`), add your languages and tools as
root, and end with `USER 10001:10001`. Keep `/etc/gemini-cli` (its files, owner
and modes) and the installed Gemini CLI unchanged: the worker checks both at
every start and refuses the run with `worker_agent_cli_incompatible` otherwise.
Rebuild the image from each new release's image. On the Substrate launcher,
build `src/substrate-bridge/Dockerfile.gemini` with `--build-arg BASE=` your
image (build context the repository root, after `npm run build`; see
[Custom images](substrate-backend.md#custom-images)).

### Build a custom image for a Claude Code agent

1. **Find your release's tool runner image.** It is the value of
   `CODING_CLAUDE_TOOL_RUNNER_IMAGE` on your server. To start from Node and
   Python, use `CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON_3_12` (or `_3_13`, `_3_14`) instead. A
   release value looks like
   `ghcr.io/wardby/wardby/wardby-claude-tool-runner@sha256:<digest>`. If the
   value is a local image ID (`sha256:...` only), give it a name first, because
   Docker cannot build `FROM` a bare ID:
   `docker tag sha256:<id> wardby-tool-runner-base:local`.
2. **Make a build folder.** Use a small folder of your own, outside your
   repository. Put in it the Dockerfile and only the files the Dockerfile
   copies.
3. **Write the Dockerfile.** Start from the image in step 1, install your tools
   as `root`, then switch back to the tool runner's user:

   ```dockerfile
   FROM <image from step 1>
   USER root
   RUN apt-get update \
       && apt-get install -y --no-install-recommends <your packages> \
       && rm -rf /var/lib/apt/lists/*
   USER 10001:10001
   ```

   Keep these rules:
   - The last `USER` line is `USER 10001:10001`.
   - Do not set `ENTRYPOINT` or `CMD`. The tool runner starts with the base
     image's own entrypoint.
   - Install everything at build time. A run cannot install system packages.
   - Put tools in `/usr/local/bin` or `/usr/bin`. Do not put anything under
     `/tmp` or `/home/wardby`: a run hides both.
   - Put environment settings your commands need in a file under
     `/etc/profile.d/` (see "How the tool runner runs commands" below). `ENV`
     lines in the Dockerfile do not reach the agent's commands.

4. **Build it:** `docker build --tag <name> <build folder>`. Release images are
   `linux/amd64`. On an ARM machine, add `--platform linux/amd64` here and to
   `docker run` in step 5.
5. **Run the tests the way a run would.** Clone the repository to a throwaway
   folder (on Linux, make it writable: `chmod -R a+rwX <clone>`). Then run the
   project's test command with a run's restrictions and its fixed environment,
   so `ENV` lines in the image do not apply:

   ```sh
   docker run --rm --read-only --tmpfs /tmp:rw,noexec,nosuid,size=64m --tmpfs /home/wardby:rw,noexec,nosuid,size=64m,uid=10001,gid=10001,mode=0700 --network none --user 10001:10001 --cap-drop ALL --security-opt no-new-privileges -v <clone>:/workspace -w /workspace --entrypoint env <name> -i HOME=/home/wardby LANG=C.UTF-8 PATH=/opt/wardby/bin:/usr/local/bin:/usr/bin:/bin sh -lc '<test command>'
   ```

   On an ARM machine, add `--platform linux/amd64` after `docker run`. Fix the
   Dockerfile until the tests pass, then delete the clone.

6. **Get an immutable reference.** A tag is refused.
   - **Docker launcher** (wardby runs coding jobs with Docker on a single
     machine): use the local image ID,
     `docker image inspect --format '{{.Id}}' <name>`. Build on that machine.
     Wardby never pulls these images.
   - **Kubernetes:** push the image to a registry your cluster can pull from,
     and use `<registry>/<name>@sha256:<digest>`.
7. **Point the agent at it.** Call `update_agent` with the agent's id. This
   needs the `agents:admin` scope and the admin role:

   ```json
   {
     "id": "<agent id>",
     "codingProfile": { "workerImageRef": "<reference from step 6>" }
   }
   ```

8. **Try it.** Trigger a small task that uses your tools, such as "Run the
   project's tests and report the results. Change nothing."

To undo it, set `codingProfile.workerImageRef` to `null`. The agent then uses
the standard tool runner for its `toolchain`.

#### Substrate launcher

On the Substrate launcher (`JOB_LAUNCHER=substrate`), also add the Substrate
bridge layer from your release's `wardby-substrate-tool` image, or build `FROM`
`wardby-substrate-tool` (or `wardby-substrate-tool-node-python`) instead of the
tool runner: see
[`Dockerfile.custom-tool-example`](../src/substrate-bridge/Dockerfile.custom-tool-example)
and [Custom images](substrate-backend.md#custom-images). The layer does nothing
on Docker and Kubernetes, so one image serves every launcher. Rebuild it on
each release's bridge.

### Languages other than Node and Python

A run can download packages only from wardby's package registry, which serves
npm and PyPI. Packages for any other language must be in the image. If a
package compiles native code, compile it in an earlier build stage and copy
only the results into the final image. The final image then needs no compiler.

The tool runner is based on Debian 12 (bookworm). Build stages that compile
code must use a bookworm-based image too, so the results work with the tool
runner's system libraries.

This example adds Ruby and a project's gems. It is a starting point to adapt,
not a tested recipe. Copy the project's `Gemfile` and `Gemfile.lock` into the
build folder first.

```dockerfile
# Stage 1: install Ruby and the project's gems, compiling any native code.
FROM ruby:3.3-slim-bookworm AS builder
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential \
    && rm -rf /var/lib/apt/lists/*
ENV BUNDLE_PATH=/usr/local/bundle \
    BUNDLE_DEPLOYMENT=true
WORKDIR /build
COPY Gemfile Gemfile.lock ./
RUN bundle install

# Stage 2: the tool runner from your wardby release, plus Ruby and the gems.
FROM <tool runner image from step 1>
USER root
# Shared libraries Ruby needs at run time, plus any library your native gems
# link to (for example libpq5 for pg).
RUN apt-get update \
    && apt-get install -y --no-install-recommends libffi8 libgmp10 libssl3 libyaml-0-2 zlib1g \
    && rm -rf /var/lib/apt/lists/*
# Ruby lives in /usr/local, and the gems in /usr/local/bundle.
COPY --from=builder /usr/local /usr/local
# Settings for the agent's commands (Dockerfile ENV lines do not reach them).
RUN ldconfig \
    && printf '%s\n' \
      'export GEM_HOME=/usr/local/bundle' \
      'export BUNDLE_PATH=/usr/local/bundle' \
      'export BUNDLE_APP_CONFIG=/usr/local/bundle' \
      'export BUNDLE_DEPLOYMENT=true' \
      > /etc/profile.d/ruby.sh \
    && sh -lc 'ruby --version && bundle --version'
USER 10001:10001
```

Pin the `ruby` image by digest for repeatable builds. Rebuild the image when
the project's `Gemfile.lock` changes.

### If a run fails

| What you see                            | What it usually means                                                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `worker_tool_runner_unreachable`        | The image was not built `FROM` the tool runner of the same wardby release, or the Dockerfile changed its `USER` or `ENTRYPOINT`.                       |
| A command is "not found"                | The tool is not in the image, or a setting it needs is in an `ENV` line instead of `/etc/profile.d/`.                                                  |
| "Permission denied" when running a file | On Docker, something writes a program to `/tmp` or `/home/wardby` and runs it. Point that tool's temporary or cache folder under `/workspace/.cache/`. |

### How the tool runner runs commands

These details explain the rules above.

- **User and privileges.** Commands always run as user `10001`, with no Linux
  capabilities and `no-new-privileges`. `root` and setuid programs do not work
  at run time.
- **Filesystem.** The root filesystem is read-only. `/tmp` and `/home/wardby`
  are small, empty scratch space; anything the image put there is hidden. On
  Docker, files there cannot be run. `/workspace` holds the repository; put
  caches, build output and temporary files under `/workspace/.cache/`.
- **Shell and environment.** Each command runs as `sh -lc "<command>"` with a
  fixed environment: `HOME=/home/wardby`, `LANG=C.UTF-8`, `TMPDIR` under
  `/workspace/.cache/`, wardby's package registry settings, and
  `PATH=/opt/wardby/bin:/usr/local/bin:/usr/bin:/bin`. The login shell reads
  `/etc/profile` and the files in `/etc/profile.d/`, so that is where your own
  settings go. `/etc/profile` resets `PATH` to Debian's default, so add any
  other folder to `PATH` in your `/etc/profile.d/` file.
  `/opt/wardby/bin` holds wardby's package-manager shim, linked as `npm`,
  `pnpm` and `yarn`: it verifies the project's lockfile with the registry
  before an install, then runs the image's own tool (or the release the
  project pins, through corepack). Keep it first on `PATH`; see
  [pnpm and yarn](coding-packages.md#pnpm-and-yarn).
- **Network.** The tool runner reaches only wardby's package registry (npm and
  PyPI).
- **Images on the Docker launcher are never pulled.** When wardby runs coding
  jobs with Docker on a single machine, the image must already be on that
  machine. Kubernetes needs a registry digest
  (`repo@sha256:<64 hex>`).
- **Server settings.** Claude Code itself always runs on
  `CODING_CLAUDE_WORKER_IMAGE`. The server still needs both
  `CODING_CLAUDE_WORKER_IMAGE` and `CODING_CLAUDE_TOOL_RUNNER_IMAGE` set, even
  for agents with their own `workerImageRef`.
- **Toolchain.** While `workerImageRef` is set, `toolchain` and
  `toolchainVersion` do not choose the image, for either builder.

## Running services with a BYO image

An agent whose `codingProfile.services` allows a service ([coding
services](coding-services.md)) needs a worker image built on **driver v11 or
later**. The driver validates the run input it receives with a strict schema:
a worker built on an older driver base doesn't recognize the input's
`services` field and rejects the run outright, rather than silently starting
without them. Rebuild your image on a current `driver-vN` digest (see "The
driver image" above) before allowing any service on an agent that uses it.

## Repository skills need a current driver

On a Codex agent, a `workerImageRef` image never receives Claude Code's
repository context (`claudeContext`) or `claudeBareMode`. The one new input key
it can see is `repoSkills`, which wardby writes only when an agent sets
`repoSkills: false`. A worker built on
an older driver base validates its input with a strict schema, so it rejects
runs of agents with `repoSkills: false` (the run fails with
`worker_input_failed`), and it keeps offering Codex's built-in skills
(`imagegen`, `openai-docs`, `skill-creator`, `skill-installer`), which a
current driver always disables. Rebuild any `workerImageRef` image on a
current `driver-vN` digest (see "The driver image" above) before relying on
either behavior.

## The dependency cache needs a current driver

The [dependency cache](coding-packages.md#dependency-cache) adds keys to the run
input (`dependencyCache` and the workspace size). A worker built on an older
driver base validates its input with a strict schema, so with the cache on
for its agent every run fails at input (`worker_input_failed`) before the
agent starts. For a Claude Code agent, a tool runner built on an older tool
runner image doesn't fail the run, but it has no cache: its projects report
`tool_unavailable`. Rebuild a `workerImageRef` image `FROM` the driver image
(Codex) or tool runner image (Claude Code) of the release that includes the
cache before you set `dependencyCache: true` on an agent that uses it.
`create_agent` and `update_agent` return a warning when an agent has both.
Images built `FROM` that release carry the cache module at
`/opt/wardby/coding-worker/dependency-cache.mjs`; keep that path.

## Several repositories in one run need a current driver

A run with extra repositories ([several repositories in one
run](coding-agent-setup.md#several-repositories-in-one-run)) adds a
`repositories` key to the run input. Wardby writes it only when the run has
extras, so runs with only the default repository work as before. A Codex worker
built on a driver older than `driver-v30` validates its input with a strict
schema, so it rejects every run that has extras (`worker_input_failed`). The
same holds if you pin `CODING_CLAUDE_WORKER_IMAGE` to a Claude Code worker
image from an older release. A Claude Code `workerImageRef` tool runner needs no
rebuild: the extra folders are mounted into it and it needs no new code.
Rebuild a Codex `workerImageRef` image on a current `driver-vN` digest before
its agent gets extras, from links in its default set or a `repositories` list.

## Git history needs a current driver and git

A run with [git history](coding-agent-setup.md#git-history-in-a-run)
(`codingProfile.gitHistory`) adds a `gitHistory` key to the run input. Wardby
writes it only when history is on. A Codex worker built on a driver older than
`driver-v31` rejects that input (`worker_input_failed`), so rebuild a Codex
`workerImageRef` image on a current `driver-vN` digest before turning history
on. The image must also keep `git` (the driver image has it): at the start of a
history run the driver checks it, and a missing git fails the run with
`worker_git_unavailable`.

A Claude Code `workerImageRef` tool runner needs `git` as well, because the
agent's commits and the result bundle are made there. The release's
`wardby-claude-tool-runner` image has git on every run, history or not, so an
image built `FROM` it keeps it; do not remove it. The Claude agent container
itself stays git-free. See
[`worker_git_unavailable`](../help/errors/worker-git-unavailable.md).

## Plan documents need a current driver and tool runner

Plan documents ([plan documents](coding-agent-setup.md#plan-documents)) need a
`driver-v37`-or-later image for every run that writes or reads plan files:

- a planner run, which returns its plan folder (`plan-files.json` in the run's
  output);
- a revision run (comment threads sent to a plan's planner), which starts from
  the plan's current files;
- a builder run with `buildFromPlan`, which gets the approved plan as files.

Wardby adds a `planFiles` key to the run input of any run that starts from plan
files, and writes it only on such runs, so every other run works as before. A
Codex worker built on a driver older than `driver-v37` rejects that input
(`worker_input_failed`) and never returns the plan folder. A Claude Code
`workerImageRef` tool runner built from an older release has no plan tools: a
planner run's plan is not stored (`plan_tool_unavailable`), and a run that starts
from plan files (a revision or a builder run) fails with
`worker_plan_files_failed`. Rebuild a Codex `workerImageRef` image on a current
`driver-vN` digest, and a Claude Code tool runner on the current release's
`wardby-claude-tool-runner` image, before you give a planner a plan document
setting or a builder `buildFromPlan`. The plan folder is `/tmp/wardby-plan`:
keep `/tmp` writable in a custom image, as the reference images do.

## What this doesn't cover

wardby does not re-validate the contents of your built image beyond the
digest-pinning check above. The mitigant is architectural, not a scan: the
guardrails that actually matter for a sandboxed run — protected paths, the
single-commit-per-run invariant, branch/PR scoping, hardened git config —
live in wardby's own orchestration code (`src/providers/vcs/git.ts`,
`src/providers/executor/container.ts`), not inside the worker image. A
compromised or careless BYO image changes the blast radius of the one job
running inside it; it can't reach past those checks, since the image only
ever talks git through that code path.
