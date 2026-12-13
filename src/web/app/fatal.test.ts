// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fatalPage } from "./fatal.js";

describe("fatalPage: a page the app cannot draw", () => {
  it("shows the error card: what happened, why, and Go to Work", () => {
    const root = document.createElement("div");
    root.append("old content");
    fatalPage(root, "This document can’t be shown", "The page is missing its settings. Reload to try again.");
    expect(root.textContent).not.toContain("old content");
    const card = root.querySelector("main.err-page .err-card")!;
    expect(card.querySelector("h1")?.textContent).toBe("This document can’t be shown");
    expect(card.querySelector("p")?.textContent).toBe("The page is missing its settings. Reload to try again.");
    const go = card.querySelector<HTMLAnchorElement>("a.primary")!;
    expect([go.textContent, go.getAttribute("href")]).toEqual(["Go to Work", "/d/"]);
  });

  it("on Work itself, offers Reload instead of a link to the same page", () => {
    const root = document.createElement("div");
    fatalPage(root, "Work can’t be shown", "x", { onWork: true });
    expect(root.querySelector("a.primary")).toBeNull();
    expect(root.querySelector("button.primary")?.textContent).toBe("Reload");
  });
});
