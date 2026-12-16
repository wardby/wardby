---
id: errors/friction-rate-limited
title: Friction report limit reached (friction_rate_limited)
summary: One person can send at most 30 friction reports an hour.
audience: developer
tags: [error, friction, report_friction, friction_rate_limited]
appliesTo: ">=0.12.0"
---

# Friction report limit reached

`friction_rate_limited` (HTTP 429). `report_friction` accepts at most 30 reports an hour from one person. Put related problems in one report, with each workaround in `attempts`, and send the rest after the hour has passed.

See [Report where an agent got stuck](../friction-reports.md).
