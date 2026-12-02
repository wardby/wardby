import { describe, expect, it } from "vitest";
import { chooseCandidates } from "./choose-candidates.js";

const d = (
  id: string,
  path: string,
  reviewState: string,
  extra: Partial<{ removed: boolean; current: boolean; option: string }> = {},
) => ({
  id,
  title: id.toUpperCase(),
  path,
  reviewState,
  removed: false,
  current: false,
  ...extra,
});

describe("chooseCandidates (shared by the page and the MCP card)", () => {
  it("plan: ticks the chosen option's family, leaves shared screens unticked, skips plan.md and closed ones", () => {
    const out = chooseCandidates([
      d("a", "option-a-tree/home.md", "in_review", { current: true }),
      d("b", "option-b-cards/home.md", "in_review"),
      d("s", "shared/login.md", "approved"),
      d("p", "plan.md", "in_review"),
      d("r", "option-c/home.md", "rejected"),
      d("x", "option-d/home.md", "in_review", { removed: true }),
    ]);
    expect(out.map((c) => [c.id, c.ticked])).toEqual([
      ["b", true],
      ["s", false],
    ]);
  });
  it("options: only the chosen one's group, all ticked", () => {
    const out = chooseCandidates(
      [
        d("a", "a.md", "in_review", { current: true, option: "Layout A" }),
        d("b", "b.md", "changes_requested", { option: "Layout B" }),
        d("e", "epic.md", "in_review"),
      ],
      "options",
    );
    expect(out.map((c) => c.id)).toEqual(["b"]);
    expect(out.every((c) => c.ticked)).toBe(true);
  });
});
