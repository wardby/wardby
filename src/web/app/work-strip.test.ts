// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { StageView, WorkingView } from "./work-api.js";
import { renderStrip, tickWorking, workingMarker, workingText } from "./work-strip.js";

const stage = (over: Partial<StageView>): StageView => ({
  label: "Stage",
  mark: "todo",
  sub: "",
  here: false,
  href: null,
  setId: null,
  working: null,
  ...over,
});

const NOW = Date.parse("2026-11-29T12:00:00Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

describe("renderStrip", () => {
  it("draws ✓ ● ◐ ○ with an accessible label for the whole strip and each mark", () => {
    const el = renderStrip([
      stage({ label: "Concepts", mark: "done", setId: "a", href: "/d/?issue=jira:P-1#stage-a" }),
      stage({ label: "Epic", mark: "done", setId: "b", href: "/d/?issue=jira:P-1#stage-b" }),
      stage({ label: "Stories", mark: "partial", sub: "Approved 1 of 2", here: true, setId: "c" }),
      stage({ label: "Review", mark: "progress", setId: "d" }),
      stage({ label: "Children", mark: "todo" }),
    ]);
    expect(el.getAttribute("aria-label")).toBe(
      "Concepts done, Epic done, Stories partly done, Review in progress, Children not started",
    );
    const marks = [...el.querySelectorAll(".stage-mark")];
    expect(marks.map((m) => m.textContent)).toEqual(["✓", "✓", "◐", "●", "○"]);
    expect(marks.map((m) => m.getAttribute("aria-label"))).toEqual([
      "done",
      "done",
      "partly done",
      "in progress",
      "not started",
    ]);
    const links = [...el.querySelectorAll("a")];
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Concepts", "/d/?issue=jira:P-1#stage-a"],
      ["Epic", "/d/?issue=jira:P-1#stage-b"],
    ]);
  });

  it("says a parked or stopped stage as parked or stopped, never not started", () => {
    const el = renderStrip([
      stage({ label: "QA", mark: "parked", sub: "Parked", here: true }),
      stage({ label: "Ship", mark: "stopped", sub: "Stopped" }),
    ]);
    expect(el.getAttribute("aria-label")).toBe("QA parked, Ship stopped");
    expect([...el.querySelectorAll(".stage-sub")].map((s) => s.textContent)).toEqual(["Parked", "Stopped"]);
    expect([...el.querySelectorAll(".stage-mark")].map((m) => m.className)).toEqual([
      "stage-mark mark-parked",
      "stage-mark mark-stopped",
    ]);
  });

  it("puts the You are here pill on the here stage only, with what it waits on", () => {
    const el = renderStrip([
      stage({ label: "Concepts", mark: "done" }),
      stage({ label: "Stories", mark: "progress", sub: "In review 0 of 2", here: true }),
      stage({ label: "Plan", mark: "todo" }),
    ]);
    const pills = [...el.querySelectorAll(".here-pill")];
    expect(pills).toHaveLength(1);
    expect(pills[0].textContent).toBe("You are here");
    const here = pills[0].closest("li");
    expect(here?.textContent).toContain("Stories");
    expect(here?.textContent).toContain("In review 0 of 2");
    expect(here?.getAttribute("aria-current")).toBe("step");
  });

  it("draws an unreadable stage as its mark alone: no text, no link", () => {
    const el = renderStrip([
      stage({ label: "Concepts", mark: "done", href: "/d/?work=a#stage-a" }),
      stage({ label: null, mark: "done", sub: "", href: null, setId: "hidden" }),
    ]);
    const hidden = el.querySelectorAll("li")[1];
    expect(hidden.querySelector("a")).toBeNull();
    expect(hidden.textContent).toBe("✓");
    expect(el.getAttribute("aria-label")).toBe("Concepts done, Another stage done");
  });

  it("sets every server string as text, never markup", () => {
    const el = renderStrip([stage({ label: "<img src=x onerror=alert(1)>", mark: "todo", sub: "<b>x</b>" })]);
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("b")).toBeNull();
    expect(el.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});

describe("the working marker", () => {
  const mark = (status: WorkingView["status"], minutesAgo: number): WorkingView => ({
    agentName: "pm-stories",
    startedAt: at(minutesAgo),
    status,
  });

  it("says who is working and for how long, starting, or that the last run failed", () => {
    expect(workingText(mark("working", 4), NOW)).toBe("pm-stories working · 4 min");
    expect(workingText(mark("starting", 0), NOW)).toBe("pm-stories starting");
    expect(workingText(mark("failed", 30), NOW)).toBe("the last run failed");
  });

  it("ticks its minutes from startedAt", () => {
    const host = document.createElement("div");
    host.append(workingMarker(mark("working", 4), NOW));
    expect(host.textContent).toBe("pm-stories working · 4 min");
    tickWorking(host, NOW + 3 * 60_000);
    expect(host.textContent).toBe("pm-stories working · 7 min");
  });

  it("shows on a stage", () => {
    const el = renderStrip([stage({ label: "Stories", mark: "progress", working: mark("working", 2) })], NOW);
    expect(el.querySelector(".working")?.textContent).toBe("pm-stories working · 2 min");
  });
});
