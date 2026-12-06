import { describe, expect, it } from "vitest";
import { linkTitle, originalLine, sendStatusText, sentCommentCredit } from "./input-thread-words.js";

describe("input thread words (#721)", () => {
  it("sendStatusText: fixed words from the run status only; nothing once it succeeded", () => {
    expect(sendStatusText("critic", "pending")).toBe("critic is still working on this.");
    expect(sendStatusText("critic", "running")).toBe("critic is still working on this.");
    expect(sendStatusText("critic", "failed")).toBe("Sending to critic failed: the run failed.");
    expect(sendStatusText("critic", "refused")).toBe("Sending to critic failed: the run was refused.");
    expect(sendStatusText("critic", "budget_exhausted")).toBe("Sending to critic failed: the run used up its budget.");
    expect(sendStatusText("critic", "lost")).toBe("Sending to critic failed: the run was lost.");
    expect(sendStatusText("critic", "cancelled")).toBe("Sending to critic failed: the run was stopped.");
    expect(sendStatusText(null, "failed")).toBe("Sending to its agent failed: the run failed.");
    expect(sendStatusText("critic", "succeeded")).toBeNull();
    expect(sendStatusText("critic", null)).toBeNull();
    expect(sendStatusText("critic", "something_new")).toBeNull();
  });

  it("linkTitle: no brackets, line breaks or trailing backslash; never empty", () => {
    expect(linkTitle("Plan [draft]\nTwo")).toBe("Plan draft Two");
    expect(linkTitle("Ends with \\")).toBe("Ends with");
    expect(linkTitle("Many \\\\\\")).toBe("Many");
    expect(linkTitle("  ")).toBe("Untitled");
    expect(linkTitle("[]")).toBe("Untitled");
  });

  it("originalLine: splits the titled and the older form; null without one", () => {
    expect(originalLine("a\nb\nOriginal: [T x](/d/abc123)")).toEqual({
      rest: "a\nb",
      documentId: "abc123",
      title: "T x",
    });
    expect(originalLine("a\nOriginal: /d/abc123")).toEqual({ rest: "a", documentId: "abc123", title: null });
    expect(originalLine("Original: /d/abc123")).toBeNull();
    expect(originalLine("a\nOriginal: /d/abc123 trailing")).toBeNull();
    expect(originalLine("plain")).toBeNull();
  });

  it("sentCommentCredit: the sender only when someone else", () => {
    expect(sentCommentCredit("Riley Reviewer", "Marla Owner")).toBe("Riley Reviewer's comment, sent by Marla Owner");
    expect(sentCommentCredit("Riley Reviewer", "Riley Reviewer")).toBe("Riley Reviewer's comment");
    expect(sentCommentCredit("Riley Reviewer", null)).toBe("Riley Reviewer's comment");
  });
});
