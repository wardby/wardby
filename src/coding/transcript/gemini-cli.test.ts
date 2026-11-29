import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sanitizeGeminiTranscript } from "./gemini-cli.js";

const FIXTURE = readFileSync(new URL("./fixtures/gemini-session-0.70.0.jsonl", import.meta.url), "utf8");
const STORE = JSON.parse(
  readFileSync(new URL("./fixtures/gemini-session-store-0.70.0.json", import.meta.url), "utf8"),
) as { sessionId: string };
const RECORDS = FIXTURE.split("\n").filter((line) => line.trim());
const CONTEXT_ID = "d04923d38bb0f6017037e74183378ef4";

type Rec = Record<string, unknown> & { id?: string; type?: string; $patch?: { updates: Array<{ id: string }> } };
const parsed = (lines: string[]): Rec[] => lines.map((line) => JSON.parse(line) as Rec);

describe("sanitizeGeminiTranscript (recorded from gemini-cli 0.70.0)", () => {
  it("drops the CLI's session_context record and its patch, and keeps the rest of the session whole", () => {
    const sanitized = sanitizeGeminiTranscript(FIXTURE, STORE.sessionId)!;
    expect(sanitized.sessionId).toBe(STORE.sessionId);
    const out = sanitized.lines.join("\n");
    expect(out).not.toContain("session_context");
    expect(out).not.toContain("/home/wardby/.gemini/tmp");
    expect(out).not.toContain("Directory Structure");
    const records = parsed(sanitized.lines);
    expect(records.some((r) => r.id === CONTEXT_ID)).toBe(false);
    // Wardby's task prompt (the second user record) and the conversation stay.
    expect(out).toContain("You are running inside an isolated Wardby coding worker.");
    expect(out).toContain("All done, I wrote the file.");
    expect(out).toContain("MARK_FIRST_TURN_7c1d");
    const expected = parsed(RECORDS)
      .filter((r) => r.id !== CONTEXT_ID)
      .map((r) => (r.$patch ? { $patch: { updates: r.$patch.updates.filter((u) => u.id !== CONTEXT_ID) } } : r));
    expect(records).toEqual(expected);
  });

  it("drops a patch that only touched the dropped record", () => {
    const only = JSON.stringify({
      $patch: { updates: [{ id: CONTEXT_ID, content: [{ text: "<session_context>x" }] }] },
    });
    const sanitized = sanitizeGeminiTranscript(`${RECORDS.slice(0, 2).join("\n")}\n${only}\n`, STORE.sessionId)!;
    expect(sanitized.lines.join("\n")).not.toContain("session_context");
    expect(parsed(sanitized.lines).some((r) => r.$patch)).toBe(false);
  });

  it("drops record types it does not know", () => {
    const unknown = JSON.stringify({ id: "x", type: "telemetry", content: "secret-ish" });
    const sanitized = sanitizeGeminiTranscript(`${FIXTURE}\n${unknown}\n`, STORE.sessionId)!;
    expect(sanitized.lines.join("\n")).not.toContain("secret-ish");
  });

  it("drops a torn last line and anything that is not one JSON object", () => {
    const base = sanitizeGeminiTranscript(FIXTURE, STORE.sessionId)!;
    const sanitized = sanitizeGeminiTranscript(`${FIXTURE}\n[1,2]\n"text"\n{"torn":`, STORE.sessionId)!;
    expect(sanitized.lines).toEqual(base.lines);
  });

  it("refuses a file that never names the session, an invalid id, or no record at all", () => {
    expect(sanitizeGeminiTranscript(FIXTURE, "00000000-0000-4000-8000-000000000009")).toBeNull();
    expect(sanitizeGeminiTranscript(FIXTURE, "../etc")).toBeNull();
    expect(sanitizeGeminiTranscript("\n\n", STORE.sessionId)).toBeNull();
  });
});
