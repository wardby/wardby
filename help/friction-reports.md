---
id: friction-reports
title: Report where an agent got stuck
summary: Agents call report_friction to record what they struggled with, the workarounds they tried and how it ended; admins list and triage the reports.
audience: developer
tags: [friction, report_friction, list_friction_reports, update_friction_report, feedback, workaround, triage]
appliesTo: ">=0.12.0"
---

# Report where an agent got stuck

An agent working for you through Wardby's MCP server can record friction:
where an agent, a tool, an MCP tool, the docs, access, the sandbox or a budget
got in its way, what it tried, and how it ended. The people who run Wardby
read these reports to fix the cause.

## Report friction

Call `report_friction` (scope `agents:read`) after you needed a workaround or
gave up. It takes:

- `summary` (required): one line on what got in the way.
- `struggle` (required): what you were trying to do and what went wrong.
- `outcome` (required): `worked_around`, `blocked` or `gave_up`.
- `impact` (required): `minor`, `slowed` or `blocked`.
- `attempts`: each workaround, as `{ "what": "...", "result": "worked" | "partly" | "failed" }`, at most 20.
- `labels`: up to 8 short lowercase labels, such as `agent`, `tool`,
  `mcp-tool`, `docs`, `auth`, `sandbox` or `budget`. Any label made of
  letters, digits, `-`, `_` or `:` is accepted.
- `suggestion`: what would have helped.
- Links, all optional: `toolName`, `errorCode`, `runId`, `agentId`,
  `documentId`, `helpArticleIds` (articles you read while stuck) and `model`.

Wardby records who reported it, the connection's OAuth client and the time
itself; a report cannot set them. It returns the report's `id`. A person can
send at most 30 reports an hour (`friction_rate_limited`).

## Secret values

Never put secret values in a report. Before a report is saved, token-shaped
text is replaced with `[REDACTED]` in every text field. When the report names
a `runId` or `agentId`, you must be able to read that agent (or that run), and
its secret values are also replaced wherever they appear. A label that held a
secret, in any letter case, is dropped. If the agent's secrets can't be read,
the call fails with `secret_check_unavailable` and nothing is saved; try again.

The text of a report linked to an agent (summary, labels, struggle, attempts,
suggestion, tool name, error code, document id, help article ids, model) is shown only to
that agent's owner and to `admin:view` callers. Anyone else, the reporter
included, sees the report's status and triage with `textWithheld: true`, and a
`label` filter skips those reports. This keeps redaction from confirming a
guessed secret.

## See and triage reports

`list_friction_reports` (scope `agents:read`) lists your own reports, newest
first. With `all: true` it lists every reporter's reports; that needs
`admin:view` (the `admin` or `viewer` role). Filter by `status`, `label`,
`outcome`, `source` or `since`, give `id` for one report, and page with `limit`
and `cursor` (`nextCursor` from the previous page).

`update_friction_report` (scope `agents:admin`, the `admin` role) triages a
report: set `status` (`new`, `triaged`, `fixed`, `wont_fix` or `duplicate`),
`addLabels` and `removeLabels`, a `triageNote`, and `issueUrl`, the http(s)
link to the issue that tracks it. `null` clears the note or the link. Wardby
records who triaged it last and when.

See also [Connect a client to Wardby](mcp.md).
