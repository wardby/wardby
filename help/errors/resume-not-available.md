---
id: errors/resume-not-available
title: Resume stage is not available on this server (resume_not_available)
summary: The work index's Resume stage button reached a server that was started without a way to start runs.
audience: operator
tags: [error, resume stage, work index, resume_not_available]
appliesTo: ">=0.12.0"
---

# Resume stage is not available

`resume_not_available` (HTTP 501). The web page asked to start a failed stage again, but this server has no run starter wired to its web routes. Use the `resume_stage` MCP tool instead, or start the agent again from its own page. See [The work index](../work-index.md).
