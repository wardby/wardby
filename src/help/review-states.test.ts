import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { buildHelpCatalog, type HelpCatalog } from "./catalog.js";
import { searchHelp } from "./search.js";

let catalog: HelpCatalog;
beforeAll(async () => {
  catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
});

const top3 = (query: string) =>
  searchHelp(catalog, query)
    .slice(0, 3)
    .map((r) => r.page.id);

describe("review states help", () => {
  const cases: [string, string][] = [
    ["doc_finish", "finish-and-replace-documents"],
    ["change my verdict", "document-review"],
    ["sort waiting for me", "work-index"],
    ["others waiting on you first", "work-index"],
    ["comment on replaced document", "finish-and-replace-documents"],
    ["change my verdict after approving", "document-review"],
    ["state diagram", "document-states"],
    ["reopen archived", "document-states"],
    ["document states", "document-states"],
    ["unarchive", "document-states"],
    ["finish_document", "finish-and-replace-documents"],
    ["replace_document", "finish-and-replace-documents"],
    ["document_finish_refused", "errors/document-finish-refused"],
    ["document_replace_refused", "errors/document-replace-refused"],
    ["close stage", "close-stage"],
    ["doc_close_stage", "close-stage"],
    ["close_stage", "close-stage"],
    ["moved on", "close-stage"],
    ["change verdict carried stage", "close-stage"],
    ["stage_close_refused", "errors/stage-close-refused"],
    ["park_work", "park-and-stop-work"],
    ["set_document_label", "loop-labels"],
    ["doc_set_label", "loop-labels"],
    ["loopLabels", "loop-labels"],
    ["set_gate_tier", "agent-levels-and-gate-tiers"],
    ["doc_accept_gate", "agent-levels-and-gate-tiers"],
    ["doc_recommend_gate", "agent-levels-and-gate-tiers"],
    ["gate tier", "agent-levels-and-gate-tiers"],
    ["spotCheckRates", "agent-levels-and-gate-tiers"],
    ["complete_spot_check", "agent-levels-and-gate-tiers"],
    ["set_status_page", "gates-and-status-pages"],
    ["set_gate", "gates-and-status-pages"],
    ["pin_document", "pinned-documents"],
    ["doc_pin", "pinned-documents"],
    ["resume_stage", "resume-stage"],
    ["clear_input_change", "resume-stage"],
    ["waitingThresholdDays", "waiting-age"],
    ["waiting age", "waiting-age"],
    ["superState outcome", "document-loop-states"],
    ["resume_nothing_failed", "errors/resume-nothing-failed"],
    ["resume_in_progress", "errors/resume-in-progress"],
    ["resume_coding_unsupported", "errors/resume-coding-unsupported"],
    ["resume_continuation_refused", "errors/resume-continuation-refused"],
    ["gate_level_insufficient", "errors/gate-level-insufficient"],
    ["gate_self_accept", "errors/gate-self-accept"],
    ["gate_self_call", "errors/gate-self-call"],
    ["gate_no_tier", "errors/gate-no-tier"],
    ["gate_people_only", "errors/gate-people-only"],
    ["gate_tier_below_floor", "errors/gate-tier-below-floor"],
    ["gate_stop_signal", "errors/gate-stop-signal"],
    ["level_rules_invalid", "errors/level-rules-invalid"],
    ["memory_key_reserved", "errors/memory-key-reserved"],
    ["spot_check_not_found", "errors/spot-check-not-found"],
    ["run_failed", "errors/run-failed"],
    ["work_reason_required", "errors/work-reason-required"],
    ["work_reason_too_long", "errors/work-reason-too-long"],
  ];
  it.each(cases)("finds %s", (query, id) => {
    expect(top3(query)).toContain(id);
  });
});

describe("adding to a finished brief help (#721 R6-8)", () => {
  it.each(["Add to the brief", "canAddToBrief", "edit brief after hand-off", "too late to take back"])(
    "finds the article for %s",
    (query) => {
      expect(top3(query)).toContain("finish-and-replace-documents");
    },
  );
});
