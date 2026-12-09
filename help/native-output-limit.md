---
id: native-output-limit
title: The output limit of a native agent's reply (maxOutputTokens)
summary: Each native model reply has an output limit (16,000 tokens for Claude by default). Set maxOutputTokens on an agent or a model to raise it. A reply cut off at the limit is never taken as finished; a cut-off tool call fails with output_capped and the model is told to send less.
audience: operator
tags: [agents, native, maxOutputTokens, output limit, max_tokens, length, output_capped, designs, documents]
appliesTo: ">=0.11.0"
group: Agents
---

# The output limit of a native agent's reply

Every reply a native agent's model writes has an output limit. Unless you set one, it is the provider's default: 16,000 tokens for Claude models. A design with several boards, or a long document, sent in one `doc_create` call can be larger than that.

## Raising it

- **On an agent:** `maxOutputTokens` (1 to 1,000,000) with `create_agent` or `update_agent`, or `wardby agent create --max-output-tokens`. `null` clears it.
- **On a model:** `maxOutputTokens` in the model's catalog entry (`set_model`, `models:admin`), used by every native agent on that model that sets none of its own.

The agent's value wins over the model's, and the model's over the provider's default. Keep it within the model's own output limit: the provider refuses a larger value, and the run fails with the provider's error. A larger limit does not raise the run's budget; runs still stop at `budgetUsd`.

## When a reply is cut off

A reply that stops at the limit is never taken as the run's answer:

- A tool call it cut off does not run. The model gets an `output_capped` error for that call, saying to split the work into smaller calls (one document or board per call), and the run's steps show the call as failed.
- Cut-off text is continued: the model is asked to go on from where it stopped, and the answer is all of it.
- After three cut-off replies in a row, the run fails with [`output_capped`](errors/output-capped.md).

Coding agents (Claude Code, Codex) set their own limit and handle cut-off replies themselves; this setting is for native agents only.

## Related

- [Documents from native agents](native-agent-documents.md)
- [Models](models.md)
