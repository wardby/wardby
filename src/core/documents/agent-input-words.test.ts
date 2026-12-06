import { describe, expect, it } from "vitest";
import { inputsNotOpenedText, namesPhrase } from "./agent-input-words.js";

describe("inputs an agent could not open (#721 R6-7)", () => {
  it("names one input", () => {
    expect(inputsNotOpenedText("marla-critic", ['"Directions overview"'])).toBe(
      'marla-critic could not open "Directions overview" the last time it worked on this document, so what it wrote leaves it out.',
    );
  });
  it("names several", () => {
    expect(namesPhrase(["A", "B", "C"])).toBe("A, B and C");
    expect(inputsNotOpenedText("c", ["A", "B"])).toBe(
      "c could not open A and B the last time it worked on this document, so what it wrote leaves them out.",
    );
  });
});
