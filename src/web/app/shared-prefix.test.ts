import { describe, expect, it } from "vitest";
import { samePrefixWords, sharedPrefix, stripPrefix } from "./shared-prefix.js";

describe("sharedPrefix", () => {
  it("compares words ignoring case and separators", () => {
    const p = sharedPrefix(["expense-hub-first-visit-design", "Expense Hub first visit prototype F3: Add an expense"]);
    expect(p?.words).toEqual(["expense", "hub", "first", "visit"]);
    expect(p?.display).toBe("Expense Hub first visit");
  });
  it("is null when fewer than two titles share a word", () => {
    expect(sharedPrefix(["alpha-one", "beta-two", "gamma"])).toBeNull();
    expect(sharedPrefix(["only-one"])).toBeNull();
    expect(sharedPrefix([])).toBeNull();
  });
  it("needs at least half of all titles", () => {
    expect(sharedPrefix(["a-b-x", "a-b-y", "b", "c", "d"])).toBeNull();
    expect(sharedPrefix(["a-b-x", "a-b-y", "b", "c"])?.words).toEqual(["a", "b"]);
  });
  it("takes the longest prefix that is common enough", () => {
    expect(sharedPrefix(["acme-widget-brief", "acme-widget-qa", "acme-other"])?.words).toEqual(["acme", "widget"]);
    // One shared word is not a prefix: it is usually a common lead word ("Plan for quote").
    expect(sharedPrefix(["acme-widget-brief", "acme-gadget-qa", "acme-other"])).toBeNull();
    expect(sharedPrefix(["Plan for quote", "Plan notes"])).toBeNull();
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
  it("shows the prefix as a capitalised title writes it", () => {
    const p = sharedPrefix([
      "card-on-file-checkout-design",
      "card-on-file-checkout-build",
      "Card-on-file checkout Vault API",
    ]);
    expect(p?.display).toBe("Card-on-file checkout");
  });
  it("knows when the prefix is just the page's own title", () => {
    const p = sharedPrefix(["card-on-file-checkout-design", "Card-on-file checkout Vault API"])!;
    expect(samePrefixWords(p, "Card-on-file checkout")).toBe(true);
    expect(samePrefixWords(p, "Card-on-file checkout v2")).toBe(false);
  });
});
