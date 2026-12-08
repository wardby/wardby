// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { inputsNotOpenedHost, nextStageHost, workEndOf } from "./page-extras.js";
import { workEndStatusText } from "../../core/work/state.js";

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
    // Its tense (#721 R16 D-R16-7): the next stage has started, so the work moved on.
    expect(host.el.textContent).toBe("Moved on to Plan →");
    expect(host.el.querySelector("a")?.getAttribute("href")).toBe("/d/d%202");
    host.set(null);
    expect(host.el.hidden).toBe(true);
    expect(host.el.textContent).toBe("");
  });

  it("after the end, the forward link stays while a next stage exists; the end phrase only without one (#721 R16 D-R16-7)", () => {
    const host = nextStageHost();
    // Critics move between pieces by this link (3 of 3 in R15): ending the work keeps it.
    host.set({ id: "p1", title: "Proposal" }, "done");
    expect(host.el.hidden).toBe(false);
    expect(host.el.textContent).toBe("Moved on to Proposal →");
    expect(host.el.querySelector("a")?.getAttribute("href")).toBe("/d/p1");
    expect(host.el.textContent).not.toContain(workEndStatusText("done"));
    // An ended brief (or last stage) has no next stage of its own: it says its end.
    host.set(null, "stopped");
    expect(host.el.textContent).toBe("Stopped: nothing more starts from it.");
    expect(host.el.querySelector("a")).toBeNull();
  });

  it("the end comes from the review's one ended fact", () => {
    expect(workEndOf({ workEnded: "completed" })).toBe("done");
    expect(workEndOf({ workEnded: "stopped" })).toBe("stopped");
    expect(workEndOf({ routing: { handoff: { projectEndKind: "ended" } } })).toBe("ended");
    expect(workEndOf({})).toBeNull();
  });

  it("a stage being rebuilt by a redo has not ended: never 'nothing more starts' under its rebuilt banner", () => {
    expect(workEndOf({ workEnded: "stopped", workRebuilt: true })).toBeNull();
  });
});

describe("v<n> is new: show what changed (#721 R16 P5)", () => {
  it("is a real link to the compare, which opens in place on a plain click", async () => {
    const { newVersionNote } = await import("./page-extras.js");
    history.replaceState(null, "", "/d/doc1?set=s1#thread-2");
    const show = vi.fn();
    const el = newVersionNote(1, 3, show);
    const link = el.querySelector("a")!;
    expect(el.textContent).toBe("v3 is new: show what changed");
    expect(link.getAttribute("href")).toBe("/d/doc1?set=s1&tab=history&compare=1-3");
    // A plain click shows it here; the address is a link a person can open in a new tab or share.
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(show).toHaveBeenCalledWith(1, 3);
    expect(el.hidden).toBe(true);
    // A click meant for a new tab is left to the browser.
    const newTab = new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true });
    newVersionNote(1, 3, show).querySelector("a")!.dispatchEvent(newTab);
    expect(newTab.defaultPrevented).toBe(false);
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("an address naming a compare opens it on arrival, then drops it from the address", async () => {
    const { requestedCompare } = await import("./page-extras.js");
    history.replaceState(null, "", "/d/doc1?set=s1&tab=history&compare=1-3");
    expect(requestedCompare()).toEqual({ from: 1, to: 3 });
    expect(location.search).toBe("?set=s1&tab=history");
    for (const bad of ["3-1", "x-2", "1", "0-0"]) {
      history.replaceState(null, "", `/d/doc1?compare=${bad}`);
      expect(requestedCompare()).toBeUndefined();
    }
  });
});
