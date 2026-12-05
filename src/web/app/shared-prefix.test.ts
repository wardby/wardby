import { describe, expect, it } from "vitest";
import { sharedPrefix, stripPrefix } from "./shared-prefix.js";

describe("sharedPrefix", () => {
  it("compares words ignoring case and separators", () => {
    const p = sharedPrefix(["expense-hub-first-visit-design", "Expense Hub first visit prototype F3: Add an expense"]);
    expect(p?.words).toEqual(["expense", "hub", "first", "visit"]);
    expect(p?.display).toBe("expense hub first visit");
  });
  it("is null when fewer than two titles share a word", () => {
    expect(sharedPrefix(["alpha-one", "beta-two", "gamma"])).toBeNull();
    expect(sharedPrefix(["only-one"])).toBeNull();
    expect(sharedPrefix([])).toBeNull();
  });
  it("needs at least half of all titles", () => {
    expect(sharedPrefix(["a-x", "a-y", "b", "c", "d"])).toBeNull();
    expect(sharedPrefix(["a-x", "a-y", "b", "c"])?.words).toEqual(["a"]);
  });
  it("takes the longest prefix that is common enough", () => {
    expect(sharedPrefix(["acme-widget-brief", "acme-widget-qa", "acme-other"])?.words).toEqual(["acme", "widget"]);
    expect(sharedPrefix(["acme-widget-brief", "acme-gadget-qa", "acme-other"])?.words).toEqual(["acme"]);
  });
  it("handles non-ASCII words", () => {
    expect(sharedPrefix(["Über-Plan-eins", "über plan zwei"])?.words).toEqual(["über", "plan"]);
  });
});

describe("stripPrefix", () => {
  const prefix = sharedPrefix([
    "expense-hub-first-visit-design",
    "Expense Hub first visit prototype F3: Add an expense",
  ]);
  it("keeps the rest as written and follows the first letter's case", () => {
    expect(stripPrefix("expense-hub-first-visit-design", prefix)).toBe("design");
    expect(stripPrefix("Expense Hub first visit prototype F3: Add an expense", prefix)).toBe(
      "Prototype F3: Add an expense",
    );
  });
  it("leaves a title that would become empty, or does not start with the prefix, whole", () => {
    expect(stripPrefix("expense-hub-first-visit", prefix)).toBe("expense-hub-first-visit");
    expect(stripPrefix("expense hub first visit -", prefix)).toBe("expense hub first visit -");
    expect(stripPrefix("Other thing", prefix)).toBe("Other thing");
  });
  it("does nothing without a prefix", () => {
    expect(stripPrefix("abc", null)).toBe("abc");
  });
  it("strips non-ASCII prefixes", () => {
    const p = sharedPrefix(["Über-Plan-eins", "über plan zwei"]);
    expect(stripPrefix("Über-Plan-eins", p)).toBe("Eins");
    expect(stripPrefix("über plan zwei", p)).toBe("zwei");
  });
});
