---
id: errors/spot-check-not-found
title: Spot check not found (spot_check_not_found)
summary: complete_spot_check or the Agree action named a spot check that does not exist or is not assigned to you.
audience: operator
tags: [error, spot check, complete_spot_check, spot_check_not_found, agent levels]
appliesTo: ">=0.12.0"
---

# spot_check_not_found

`spot_check_not_found` (HTTP 404). Spot checks go to the router's owner (or the person they act for) and only they can complete one; a missing check and someone else's answer alike. A spot check that is already done is refused with `document_review_state_invalid`.

Related: [Agent levels and gate tiers](../agent-levels-and-gate-tiers.md)
