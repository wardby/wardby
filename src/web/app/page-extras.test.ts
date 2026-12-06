// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { inputsNotOpenedHost, nextStageHost } from "./page-extras.js";

describe("the inputs-not-opened banner (#721 R6-7)", () => {
  it("names each input as a link, and hides when there is none", () => {
    const host = inputsNotOpenedHost();
    expect(host.el.hidden).toBe(true);
    host.set({
      agent: "marla-critic",
      inputs: [
        { id: "a1", title: "Direction A" },
        { id: "o1", title: "Directions overview" },
      ],
    });
    expect(host.el.hidden).toBe(false);
    expect(host.el.textContent).toBe(
      "marla-critic could not open Direction A and Directions overview the last time it worked on this document, so what it wrote leaves them out.",
    );
    expect([...host.el.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/d/a1", "/d/o1"]);
    host.set(undefined);
    expect(host.el.hidden).toBe(true);
    expect(host.el.textContent).toBe("");
  });
});

describe("the next-stage link (#721 R7-9)", () => {
  it("names where the work went next as a link, and hides without one", () => {
    const host = nextStageHost();
    expect(host.el.hidden).toBe(true);
    host.set({ id: "d 2", title: "Plan" });
    expect(host.el.hidden).toBe(false);
    expect(host.el.textContent).toBe("Next: Plan");
    expect(host.el.querySelector("a")?.getAttribute("href")).toBe("/d/d%202");
    host.set(null);
    expect(host.el.hidden).toBe(true);
    expect(host.el.textContent).toBe("");
  });
});
