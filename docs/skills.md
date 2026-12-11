# Registered agent skills for Claude Code agents

A Claude Code coding agent normally loads the agent skills its repository commits under
`.claude/skills/<name>/SKILL.md` (see [Repository instructions and skills](coding-agent-setup.md#repository-skills)).
You can also **register skills once** from a public GitHub repository and **attach** chosen ones to
agents, so every run of that agent has them without each repository committing a copy.

Only a skill's `SKILL.md` is delivered. A skill's scripts, references and other files are not
copied into runs, so a skill that depends on them can be registered and listed, but its helper
files will not be there. Skills are guidance for the model, not code Wardby runs.

## Tools

The tools below need the `tools:write` scope to change skills and attachments and `agents:read` to
read them. A skill belongs to its owner, the person or team that registered it (`register_skill` takes an optional
`ownerId` for a team you belong to). It is private until the owner shares it with `grant_access` (`resourceType:
"skill"`; `read` < `use` < `write`, `everyone` at most `use`): `use` lets another owner attach it to their own agents.

| Tool             | Who               | What it does                                                                                                            |
| ---------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `register_skill` | anyone            | Reads the `SKILL.md` files of a public GitHub repository at one pinned commit and saves them under a `name` you choose. |
| `list_skills`    | the skill's owner | Your skills: id, name, source, pinned commit and the skill names each holds. No content.                                |
| `get_skill`      | the skill's owner | One skill with the saved `SKILL.md` content of each skill it holds.                                                     |
| `delete_skill`   | the skill's owner | Deletes the skill and detaches it from every agent.                                                                     |
| `attach_skill`   | the agent's owner | Loads the skill into every run of a Claude Code agent. `skillNames` picks directories; omitted means all of them.       |
| `detach_skill`   | the agent's owner | Stops loading the skill into the agent's runs.                                                                          |

`get_agent` shows each attachment under `skills`: the skill's id and name and the skill names it
loads. It never includes content.

## Register a skill

`register_skill` takes:

- `name`: 1-32 characters, lower-case letters, digits, `_` or `-`. It is unique among your skills and
  prefixes the directory names agents see.
- `url`: `https://github.com/<owner>/<repo>`.
- `commitSha`: the full 40-character commit. Branches and tags are refused so a registered skill
  never changes underneath a run.

Wardby reads every `skills/<dir>/SKILL.md` and `.claude/skills/<dir>/SKILL.md` at that commit once,
when you register, and saves them. They are not fetched again, so a run never depends on GitHub
being reachable. To pick up a newer commit, delete the skill and register it again with the new
`commitSha`.

Registering is the only time the control plane contacts GitHub for skills: it calls
`api.github.com` and `raw.githubusercontent.com` over HTTPS. If your deployment restricts the
control plane's outbound traffic, allow those two hosts, or `register_skill` fails as unreachable.

Registration is refused, and nothing is saved, when:

- the repository or commit cannot be reached or is private (only public repositories work; no
  credentials are sent),
- no `SKILL.md` exists, or a `SKILL.md` is a symlink, not valid UTF-8, or its directory is not a
  valid skill name,
- two `SKILL.md` files have the same directory name,
- a file is over 64 KiB, the skills total over 256 KiB, or there are more than 50 skills.

## Attach a skill

`attach_skill` takes the `agentId`, the `skillId` and optionally `skillNames` (directory names the
skill holds). Re-attaching replaces the set. Only the agent's owner can attach, and only to a
**Claude Code** coding agent in native mode (see below): native agents, Codex agents and bare-mode
agents are refused.

In a run, each chosen skill appears as `.claude/skills/<skill name>-<directory>/SKILL.md`. For a skill
registered as `okf` that holds `validate`, the run sees `okf-validate`.

## How runs use them

- **They need native mode.** Set `codingProfile.claudeBareMode` to `false` on the agent first.
  In bare mode (the default) Claude Code is told where a skill's file is in the checkout, and a
  registered skill has no file there, so its text would never reach the model. `attach_skill`
  refuses a bare-mode agent, and a run of an agent switched back to bare mode loads no registered
  skills. A workflow agent (`codingProfile.workflow`) already runs in native mode.
- The set is fixed when the run is dispatched, like the other coding settings: attaching or
  detaching affects runs dispatched afterwards.
- Registered skills load after the repository's own files. If the repository has a file at the same
  path, the repository's is used.
- They count toward the same limits as repository context (200 files, 64 KiB a file, 256 KiB in
  total). A skill that does not fit is left out of the run, never fails it.
- `codingProfile.repoSkills: false` turns off the repository's skills only; attached registered
  skills still load.
- Changing an agent's owner (`make_owner`) detaches every attached skill the new owner does not own; move the skill first with
  `transfer_resource` ([Teams](teams.md#moving-resources-to-a-team)) to keep it.
- Like repository skills they are untrusted guidance: they shape a run's work but never relax the
  worker's sandbox rules. See [Repository instructions and skills](../help/repo-instructions-and-skills.md)
  for how bare and native mode load them.

## See also

- [Coding agent setup](coding-agent-setup.md) for `codingProfile`, `repoSkills` and `claudeBareMode`.
- [Remote MCP servers](mcp-servers.md), which uses the same register-then-attach pattern.
