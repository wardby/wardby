/** The send-to-agent codes answer with the same HTTP status on the web routes and in MCP. */
import { describe, expect, it } from "vitest";
import { documentErrorStatus } from "../mcp/tools/documents.js";
import { BoardFormatError } from "../core/documents/boards/errors.js";
import { errorCode } from "./context.js";

const EXPECTED: Record<string, number> = {
  comment_thread_closed: 409,
  input_thread_target_unsupported: 400,
  comment_thread_already_sent: 409,
  document_too_large_for_agent: 413,
  document_agent_unavailable: 403,
  document_send_failed: 503,
  document_not_agent_linked: 400,
  comment_send_rate_limited: 429,
  document_version_conflict: 409,
  document_format_mismatch: 400,
  board_too_large: 413,
  document_too_large: 413,
  board_format_invalid: 400,
  export_format_unsupported: 400,
  export_sign_in_required: 403,
  export_not_found: 404,
  export_rate_limited: 429,
  export_too_large: 413,
  export_failed: 502,
  export_renderer_unavailable: 503,
  document_locked: 409,
  document_review_forbidden: 403,
  document_review_state_invalid: 409,
  issue_not_tracked: 400,
  work_not_found: 404,
  document_finish_refused: 409,
  document_replace_refused: 409,
  label_unknown: 409,
  label_mismatch: 409,
  work_parked: 409,
  work_reason_required: 400,
  work_reason_too_long: 400,
  resume_nothing_failed: 409,
  resume_in_progress: 409,
  resume_coding_unsupported: 409,
  resume_continuation_refused: 409,
  spot_check_not_found: 404,
  pin_limit: 409,
  pin_not_linked: 409,
};

describe("send-to-agent and design error statuses", () => {
  for (const [code, status] of Object.entries(EXPECTED)) {
    it(`${code} is ${status} on the web routes and in MCP`, () => {
      expect(errorCode(new Error(code))).toEqual({ code, status });
      expect(documentErrorStatus(code)).toBe(status);
    });
  }
});

describe("board_format_invalid", () => {
  it("is 400 on the web routes with the problems, and in MCP", () => {
    expect(errorCode(new BoardFormatError(["board home: a problem"]))).toEqual({
      code: "board_format_invalid",
      status: 400,
      problems: ["board home: a problem"],
    });
    expect(documentErrorStatus("board_format_invalid")).toBe(400);
  });
});

describe("codes only the web routes answer", () => {
  it("resume_not_available and run_refused have a status", () => {
    expect(errorCode(new Error("resume_not_available"))).toEqual({ code: "resume_not_available", status: 501 });
    expect(errorCode(new Error("run_refused"))).toEqual({ code: "run_refused", status: 409 });
    // Resume stage's refusals keep their own codes.
    for (const [code, status] of [
      ["review_route_limit", 409],
      ["run_failed", 502],
      ["review_router_invalid", 409],
    ] as const)
      expect(errorCode(new Error(code))).toEqual({ code, status });
  });
});
