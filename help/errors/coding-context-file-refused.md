---
id: errors/coding-context-file-refused
title: A repository context file is a link (coding_context_file_refused)
summary: A Gemini CLI run stopped because GEMINI.md, AGENTS.md or CLAUDE.md somewhere in the repository is a symbolic link or not a regular file.
audience: operator
tags: [error, coding_context_file_refused, context_file_refused, gemini-cli, GEMINI.md, AGENTS.md, CLAUDE.md, symlink]
appliesTo: ">=0.11.0"
---

# A repository context file is a link

`coding_context_file_refused` (failure category `context_file_refused`, error
`coding_failure_context_file_refused`) means a Gemini CLI run found a
`GEMINI.md`, `AGENTS.md` or `CLAUDE.md` in the repository (in any folder, in the
main repository or an extra one) that is a symbolic link or not a regular file.
The Gemini CLI loads every such file it finds and follows links, so a link could
make it read a file outside the repository and send it to the model. The worker
checks before every CLI start and refuses the run instead.

The check reads at most 1,000,000 directory entries; a larger tree fails the
same way (closed), rather than skip part of it.

## What to do

- Replace the link with a regular file holding the same text (commit it), or
  remove it.
- Codex and Claude Code agents handle the same files differently (Claude Code
  leaves a linked file out of its context); if the repository needs the links,
  use one of them for it.

See [Repository instructions and skills](../repo-instructions-and-skills.md).
