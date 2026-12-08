/** The sign-in, consent and secret-entry pages read as the app (#721 4g: DESIGN.md's tokens, one blue accent). */
import { describe, expect, it } from "vitest";
import { PAGE_STYLE } from "./page-style.js";

describe("PAGE_STYLE", () => {
  it("uses the app's system font, its one blue accent in both themes, and no gradients", () => {
    expect(PAGE_STYLE).toContain("system-ui");
    expect(PAGE_STYLE).not.toMatch(/Avenir|Futura/);
    expect(PAGE_STYLE).not.toMatch(/gradient\(/);
    expect(PAGE_STYLE).toContain("--accent: #2f6fed");
    expect(PAGE_STYLE).toContain("--accent: #6c9bff");
    expect(PAGE_STYLE).not.toMatch(/--(mint|gold|cream|sky)\b/);
  });
});
