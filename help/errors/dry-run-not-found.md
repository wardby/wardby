---
id: errors/dry-run-not-found
title: Dry run not found (dry_run_not_found)
summary: A publish_version or doc_publish_version call with dryRunId named a dry run that cannot be published here. Nothing was stored.
audience: operator
tags: [error, documents, designs, publish_version, doc_publish_version, dryRun, dryRunId, dry run, dry_run_not_found]
appliesTo: ">=0.12.0"
---

# Dry run not found

`dry_run_not_found` (HTTP 404 over MCP). A dry run (`dryRun: true`) returns a `dryRunId` that publishes exactly
the content it checked. The `dryRunId` you sent cannot be used for this call, because it is one of these:

- unknown, or already used: each `dryRunId` publishes once;
- expired: it lasts 30 minutes (`dryRunExpiresAt` in the dry run's result);
- for another document, or another `baseNumber` than the dry run's;
- someone else's: only the MCP caller that ran the dry run, or for a native agent's `doc_publish_version` the same
  agent, can use it.

The refusal does not say which, so a `dryRunId` cannot be probed. No version was stored.

To fix it, run the dry run again on the version you want to publish on (`baseNumber`), then publish with the new
`dryRunId`. A publish that was refused for another reason, for example
[`document_version_conflict`](document-version-conflict.md), leaves the `dryRunId` usable until it expires.

See [Design boards](../design-boards-format.md#dry-run-check-a-publish-before-storing-it).
