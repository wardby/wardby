---
id: agent-skills
title: Register skills and attach them to Claude Code agents
summary: Register SKILL.md files from a public GitHub repository at a pinned commit with register_skill, then load them into every run of a Claude Code agent with attach_skill.
audience: operator
tags:
  [
    skills,
    register_skill,
    attach_skill,
    detach_skill,
    list_skills,
    get_skill,
    delete_skill,
    SKILL.md,
    claude-code,
    coding,
  ]
appliesTo: ">=0.10.2"
group: Coding runs
---

# Register skills and attach them to Claude Code agents

A Claude Code agent loads the skills its repository commits. To give it skills the repository does
not have, register them once and attach them to the agent.

1. `register_skill` with a `name` (lower-case letters, digits, `_`, `-`; up to 32), the `url`
   (`https://github.com/<owner>/<repo>`, public) and the full 40-character `commitSha`. Wardby saves
   every `skills/<dir>/SKILL.md` and `.claude/skills/<dir>/SKILL.md` at that commit, once.
2. Set `codingProfile.claudeBareMode` to `false` on the agent (`update_agent`). In bare mode, the
   default, Claude Code reads a skill from its path in the checkout and a registered skill has no
   file there, so `attach_skill` refuses it. A workflow agent already runs in native mode.
3. `attach_skill` with the `agentId`, the `skillId` and optionally `skillNames` to load only some
   directories. It needs the agent's owner and a **Claude Code** coding agent.
4. Dispatch a run. Each skill appears as `.claude/skills/<skill name>-<directory>/SKILL.md`.

Only `SKILL.md` is delivered: a skill's scripts and other files are not in the run. A repository
skill at the same path wins. `repoSkills: false` does not turn off attached skills. The set is fixed
at dispatch, so changes apply to the next run.

To move to a newer commit, `delete_skill` and register again. `detach_skill` stops loading a skill
into one agent; `list_skills` and `get_skill` read what you saved; `get_agent` shows attachments
under `skills`.

If `register_skill` is refused, the message names why: not a `github.com` URL, a `commitSha` that is
not 40 hex characters, an unreachable or private repository, no `SKILL.md`, or a size limit (64 KiB
a file, 256 KiB in all, 50 skills).

See also: [Repository instructions and skills in coding runs](repo-instructions-and-skills.md),
[Remote MCP server tools](mcp-servers.md) (the same register-then-attach pattern), and the
[full guide](../docs/skills.md).
