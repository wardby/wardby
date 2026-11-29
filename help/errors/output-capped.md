---
id: errors/output-capped
title: A native run's replies kept stopping at the output limit (output_capped)
summary: A native agent's model replies were cut off at the output limit three times in a row, so the run failed instead of taking a cut-off reply as finished. Raise the agent's maxOutputTokens or ask for less per reply.
audience: operator
tags: [error, agents, native, output_capped, maxOutputTokens, output limit, max_tokens]
appliesTo: ">=0.11.0"
---

# A native run's replies kept stopping at the output limit

`output_capped` ends a native run as **failed** when three model replies in a row stopped at the output limit. Each time, Wardby did not run the cut-off tool call (it answered the model with an `output_capped` error asking it to send less per call) or asked the model to continue its cut-off text; the model kept writing more than fits in one reply.

The same text also appears as a tool call's result in the run's steps when a single reply is cut off; the run then goes on.

To fix it:

- Raise the agent's `maxOutputTokens` with `update_agent` (or the model's, with `set_model`), within the model's own output limit. See [The output limit of a native agent's reply](../native-output-limit.md).
- Ask for less per reply in the agent's prompt: one document or one board per `doc_create`, then add the rest with `doc_publish_version`.
