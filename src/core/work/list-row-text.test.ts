import { describe, expect, it } from "vitest";
import { listRowText, matchesElsewhereText } from "./list-row-text.js";

describe("listRowText (#721 R16 3.4)", () => {
  it("leads with the feature, then the title, then why the row is yours", () => {
    expect(
      listRowText({ title: "Directions overview", feature: "gift cards", ask: "review", waitingOn: "", summary: "" }),
    ).toBe("gift cards · Directions overview: your review is asked.");
    expect(listRowText({ title: "Options", feature: null, ask: "choose", waitingOn: "", summary: "" })).toBe(
      "Options: your choice between its options is asked.",
    );
  });

  it("a row that asks nothing says who it waits on, else its state", () => {
    expect(
      listRowText({ title: "Brief: gift cards", feature: null, ask: null, waitingOn: "With Dana Owner", summary: "" }),
    ).toBe("Brief: gift cards: with Dana Owner.");
    expect(listRowText({ title: "Critique", feature: "gift cards", ask: null, waitingOn: "", summary: "Done" })).toBe(
      "gift cards · Critique: done.",
    );
  });

  it("never repeats a feature the title already holds", () => {
    expect(
      listRowText({ title: "Gift cards critique", feature: "gift cards", ask: "review", waitingOn: "", summary: "" }),
    ).toBe("Gift cards critique: your review is asked.");
  });
});

describe("matchesElsewhereText (#721 R16 3.4)", () => {
  it("names the other tabs with matches, or nothing", () => {
    expect(matchesElsewhereText("gift cards", "waiting", { waiting: 0, active: 1, approved: 2 })).toBe(
      'Nothing on this tab matches "gift cards"; 1 on tab: active, 2 on tab: approved. Call again with that tab.',
    );
    expect(matchesElsewhereText("x", "active", { waiting: 0, active: 0, approved: 0 })).toBeNull();
  });
});
