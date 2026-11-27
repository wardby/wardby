---
id: errors/coding-proxy-refused
title: A coding run failed because the coding proxy refused its request
summary: The run failed with coding_failure_proxy_refused because the coding proxy refused one of its model requests, for example a tool it does not allow.
audience: operator
tags:
  [
    error,
    coding-agents,
    coding proxy,
    coding_failure_proxy_refused,
    tools_not_allowed,
    claude-code,
    gemini-cli,
    web_tools_not_allowed,
    gemini_method_not_supported,
    gemini_query_not_allowed,
    gemini_route_required,
    gemini_session_invalid,
    vertex_project_unset,
    vertex_auth_unavailable,
  ]
appliesTo: ">=0.10.2"
---

# A coding run failed because the coding proxy refused its request

## What happened

The run's error starts with `coding_failure_proxy_refused`, followed by a
diagnostic id. Every model request of a coding run goes through the coding
proxy, which allows only the request shapes Wardby expects: its own tools, the
agent's attached MCP tools, and the features the run's model supports. The proxy
refused one of this run's requests, and the coding agent stopped.

The control plane's log has one `coding.proxy_refused` line for the run with the
proxy's code, for example `tools_not_allowed` (the request offered a tool the
proxy does not accept for this run) or `model_not_allowed` (a model other than
the run's). The code never includes the request itself.

## What to do

- Read the `coding.proxy_refused` line for the code.
- `tools_not_allowed` usually means the coding agent offered a tool that this
  version of Wardby's proxy does not accept for the run. Check that the control
  plane, coding proxy and worker images are the same Wardby version.
- If the versions match, report the code and the agent's settings (provider,
  `claudeBareMode`, `repoSkills`, `workflow`, `subAgents`, `webTools`) as a
  bug.

## Gemini CLI runs

A Gemini CLI run's refusals use the same line; the codes you may see are:

| Code                                                                                                          | Meaning                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web_tools_not_allowed`                                                                                       | The CLI asked for Google Search or URL fetch beyond the agent's `codingProfile.webTools` (`search` allows search; `search-and-fetch` also fetch). |
| `gemini_part_not_allowed`                                                                                     | A request carrying file references (`fileData`) or other content the proxy does not forward.                                                      |
| `gemini_backend_mismatch`                                                                                     | A Vertex model on the AI Studio route, or the other way round.                                                                                    |
| `gemini_route_required`                                                                                       | A Gemini CLI session's request sent to a path other than the Gemini routes.                                                                       |
| `invalid_gemini_request`, `invalid_gemini_content`, `invalid_gemini_generation_config`, `invalid_gemini_tool` | A request shape the proxy does not accept.                                                                                                        |
| `model_not_allowed`                                                                                           | A model other than the run's (every helper call and sub-agent uses the run's model).                                                              |

`model_not_allowed` and the `invalid_gemini_*` codes after an upgrade usually
mean the worker image and the coding proxy are from different releases.

Two codes are refused from the request's path alone, before the proxy reads the
request or knows its run: the CLI gets the code in a 404 reply, and the run is
not failed for it.

| Code                          | Meaning                                                                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gemini_method_not_supported` | A request other than `generateContent` / `streamGenerateContent` (for example `countTokens`, which the CLI only uses for images and PDFs and does without). |
| `gemini_query_not_allowed`    | A request URL with a query other than `alt=sse` (for example an API key in the URL).                                                                        |

Three more codes are not refusals of the request: the proxy could not send it,
so the run fails as an unavailable upstream. The coding proxy's
`request.released` audit event carries the code:

| Code                      | Meaning                                                                                                                                                    |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vertex_project_unset`    | A Vertex model while the coding proxy has no Google Cloud project (`CODING_VERTEX_PROJECT`).                                                               |
| `vertex_auth_unavailable` | The coding proxy could not get Google Cloud credentials for Vertex AI (Workload Identity, or application default credentials locally).                     |
| `gemini_session_invalid`  | The run's session does not carry Gemini terms or the credential its backend needs; the control plane and coding proxy are usually from different releases. |

## See also

- The `gemini-cli-agents` help article (Gemini CLI coding agents)
- [Run a Claude Code workflow script](../coding-workflows.md)
- [Repository instructions and skills](../repo-instructions-and-skills.md)
