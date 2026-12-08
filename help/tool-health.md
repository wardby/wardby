---
id: tool-health
title: Custom tool health
summary: Wardby checks every custom tool's parameter schema and code compile, and calls a tool that declares a probe once with its declared requirements, and shows Healthy, Failing or Not checked in list_tools and get_agent.
audience: operator
tags:
  [
    tool health,
    custom tool health,
    health check,
    list_tools,
    create_tool,
    update_tool,
    tool_code_invalid,
    tool_params_invalid,
    tool_params_zod3,
    tool_check_failed,
    probe,
    tool_probe_failed,
    tool_probe_timeout,
    tool_requirement_secret_missing,
    tool_requirement_host_invalid,
    tool_probe_args_invalid,
  ]
appliesTo: ">=0.11.4"
group: Tools and integrations
---

# Custom tool health

Every 5 minutes the scheduler leader checks custom tools that are new, changed
since their last check, or not checked since the server started (up to 20 per
pass). The check is static: the tool's body is never run, and it has no network,
secrets or datastores. It checks, in order, and reports the first failure:

| Code                  | Means                                                      | Fix                                                                     |
| --------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------- |
| `tool_params_invalid` | `paramsZod` does not compile or has no JSON Schema         | Correct the schema with `update_tool`                                   |
| `tool_code_invalid`   | `code` does not parse as an async function body (`params`) | Fix the syntax with `update_tool`; try it with `dry_run_tool`           |
| `tool_params_zod3`    | `paramsZod` uses Zod 3 API that the next release removes   | Rewrite it with Zod 4 (see the `warnings` on the tool for the methods)  |
| `tool_check_failed`   | The check hit a sandbox limit                              | Simplify the schema or code; it is checked again after the next restart |

`list_tools` and `get_agent` show `health`:
`status` (`unknown`, `healthy` or `failing`), `checkedAt` and `code`, never
error text. Changing a tool's `code` or `paramsZod` resets it to `unknown`
until the next pass.

## Tools with a probe

A tool without a `probe` is only checked statically, so it can still fail when it
runs: hosts, secrets and remote APIs are not checked. A tool that declares a
`probe` (`{ "args": { ... } }`, set with `create_tool` or `update_tool`) is also
called once on every pass with those arguments, the secrets, hosts and datastore
prefixes it declares in `requires`, and its own time limit. The arguments must
satisfy `paramsZod`, and the call should be read-only. It passes when the call
ends without an error, without an object result that has an `error` key and
without `ok: false`. A static failure is reported first; nothing the call returns
is stored.

| Code                              | Means                                                                   | Fix                                                                  |
| --------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `tool_probe_failed`               | The probe call errored or returned an error                             | Run the same arguments with `dry_run_tool`; check the remote service |
| `tool_probe_timeout`              | The probe call ran past the tool's time limit                           | Check the remote service or raise `timeoutMs`                        |
| `tool_requirement_secret_missing` | A declared secret does not resolve (for a shared tool: is not org-wide) | Create it, or ask a wardby owner to make it org-wide                 |
| `tool_requirement_host_invalid`   | `requires` holds an invalid host (a wildcard, a URL, a port)            | Declare bare hostnames with `update_tool`                            |
| `tool_probe_args_invalid`         | The probe's arguments no longer satisfy `paramsZod`                     | Update the probe with `update_tool`                                  |

See `tool-requirements` for declaring them.

Related: `tool-requirements`, `system-tools`, `mcp-servers` (the
same health for remote MCP servers).
