---
id: errors/coding-stream-quota-exceeded
title: Coding provider out of credit or over its spend limit
summary: A coding run's model provider refused it because the account is out of credit or over its spend limit; retrying does not help until the limit is raised.
audience: operator
tags:
  [
    error,
    coding-agents,
    billing,
    quota,
    spend-limit,
    coding_stream_quota_exceeded,
    gemini_quota_exhausted,
    gemini_rate_limited,
  ]
appliesTo: ">=0.7.0"
---

# Coding provider out of credit or over its spend limit

`job_coding_stream_quota_exceeded` in a coding run's diagnostic (the
control-plane log line under the run's `coding_diag_…` id) means the model
provider refused the run's requests because the provider account behind the
coding proxy has run out of credit or reached a spend limit. OpenAI reports
this as `insufficient_quota` or a project spend limit (with HTTP 429, like a
rate limit); Anthropic as a credit balance that is too low; Google (Gemini
CLI runs) as a daily quota, or a quota of zero, on the Google Cloud project or
AI Studio key. It is not wardby's
own run budget: that ends the run as `budget_exhausted` (see
[errors/budget-exhausted](budget-exhausted.md)).

Retrying does not help: every coding run on that provider account fails the
same way until the limit changes.

1. Check the provider account the coding proxy uses: the OpenAI project's
   billing and limits, the Anthropic organization's credit balance and spend
   limits, or the Google Cloud project's (or AI Studio key's) Gemini API
   quotas and billing.
2. Add credit or raise the limit there.
3. Trigger the run again.

The coding proxy's log for the same request (`audit.*` events) shows the
provider's status.

On a Gemini CLI run the coding proxy files Google's refusal under one of two
fixed codes: `gemini_quota_exhausted` (a daily quota, or a quota of zero:
retrying does not help) or `gemini_rate_limited` (a per-minute limit or
overload, which the CLI retries). For `gemini_quota_exhausted` the CLI receives
`upstream_quota_exceeded: gemini_quota_exhausted (limit: 0)`, so it stops at
once instead of retrying, and the run ends as a provider quota failure. The
control plane's `coding.provider_failure` line for the run carries the code as
`upstreamCode`. See
[Coding worker isolation](../../docs/coding-worker-isolation.md) for where the
diagnostic and proxy logs live.
