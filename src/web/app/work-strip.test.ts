// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { StageView, WorkingView } from "./work-api.js";
import { holderText, renderStrip, tickWorking, workingMarker, workingText } from "./work-strip.js";

const stage = (over: Partial<StageView>): StageView => ({
  stageId: "st",
  setId: null,
  label: "Stage",
  chip: "Stage · writing",
  mark: "progress",
  code: "being_written",
  markers: [],
  facts: { done: false, holder: [], working: false },
  active: null,
  here: false,
  optional: false,
  href: null,
  ...over,
});

const NOW = Date.parse("2026-11-29T12:00:00Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

describe("renderStrip", () => {
  it("the Projects list's compact strip shows each stage's mark and label, optional ones marked", () => {
    const el = renderStrip(
      [
        stage({ mark: "done", label: "Brief", chip: "Brief ✓" }),
        stage({ active: "Active · Needs you", label: "Plan", chip: "Plan · in review", href: "/p#stage-plan" }),
        stage({ mark: "todo", label: "Release", chip: "○ Release", optional: true }),
      ],
      undefined,
      { compact: true },
    );
    expect([...el.querySelectorAll(".stage-name")].map((n) => n.textContent)).toEqual([
      "Brief",
      "Plan",
      "Release (optional)",
    ]);
    // The Active pill is a tint on the compact strip: its words go in the title, not the chip.
    expect(el.querySelectorAll(".active-pill")).toHaveLength(0);
    expect(el.querySelector(".stage.active")?.getAttribute("title")).toBe("Plan · in review · Active · Needs you");
    // A readable stage links to its details on the project page.
    expect(el.querySelector(".stage.active a.stage-name")?.getAttribute("href")).toBe("/p#stage-plan");
  });

  it("tints every open stage on the compact strip, not one", () => {
    const el = renderStrip(
      [
        stage({ label: "Brief", active: "Active · waiting for Lee" }),
        stage({ label: "Stories", active: "Active · Needs you" }),
        stage({ label: "Explore", active: "Active · explorer writing" }),
        stage({ label: "Release", mark: "todo" }),
      ],
      undefined,
      { compact: true },
    );
    expect([...el.querySelectorAll(".stage.active .stage-name")].map((n) => n.textContent)).toEqual([
      "Brief",
      "Stories",
      "Explore",
    ]);
  });

  it("draws one chip per stage with the server's words, ✓ ● ○ marks and an accessible label", () => {
    const el = renderStrip([
      stage({ chip: "Directions ✓ → Critique", mark: "done", code: "moved_on", href: "/d/?project=p#stage-a" }),
      stage({ chip: "Critique · in review", mark: "progress", code: "in_review", here: true }),
      stage({ chip: "○ Plan", mark: "todo", code: "not_run" }),
    ]);
    expect(el.getAttribute("aria-label")).toBe(
      "Directions ✓ → Critique done, Critique · in review in progress, ○ Plan not started",
    );
    expect([...el.querySelectorAll(".stage-mark")].map((m) => m.textContent)).toEqual(["✓", "●", "○"]);
    expect([...el.querySelectorAll("li")].map((li) => (li as HTMLElement).dataset.code)).toEqual([
      "moved_on",
      "in_review",
      "not_run",
    ]);
    const links = [...el.querySelectorAll("a")];
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Directions ✓ → Critique", "/d/?project=p#stage-a"],
    ]);
  });

  it("puts the Active pill on every open stage, and none on here alone", () => {
    const el = renderStrip([
      stage({ chip: "Directions ✓ → Critique", mark: "done" }),
      stage({ chip: "Critique · in review", here: true, active: "Active · waiting for Lee and Priya" }),
      stage({ chip: "Plan · being written", active: "Active · feature-writer writing" }),
    ]);
    expect([...el.querySelectorAll(".active-pill")].map((p) => p.textContent)).toEqual(["Active", "Active"]);
    expect([...el.querySelectorAll(".active-who")].map((p) => p.textContent)).toEqual([
      "waiting for Lee and Priya",
      "feature-writer writing",
    ]);
    expect(el.querySelector("[aria-current]")).toBeNull();
    expect(el.getAttribute("aria-label")).toContain(
      "Plan · being written in progress (Active · feature-writer writing)",
    );
  });

  it("draws an unreadable stage as its mark alone: no text, no link", () => {
    const el = renderStrip([
      stage({ chip: "Directions ✓ → Critique", mark: "done", href: "/d/?project=p#stage-a" }),
      stage({ label: null, chip: null, mark: "done", href: null, setId: "hidden" }),
    ]);
    const hidden = el.querySelectorAll("li")[1];
    expect(hidden.querySelector("a")).toBeNull();
    expect(hidden.textContent).toBe("✓");
    expect(el.getAttribute("aria-label")).toBe("Directions ✓ → Critique done, Another stage done");
  });

  it("an Active with nobody named is the pill alone", () => {
    const el = renderStrip([stage({ active: "Active" })]);
    expect(el.querySelector(".active-pill")?.textContent).toBe("Active");
    expect(el.querySelector(".active-who")).toBeNull();
  });

  it("sets every server string as text, never markup", () => {
    const el = renderStrip([stage({ chip: "<img src=x onerror=alert(1)>" })]);
    expect(el.querySelector("img")).toBeNull();
    expect(el.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});

describe("holderText", () => {
  it("names who has the current stage, and says when they are working", () => {
    expect(holderText([], false)).toBe("");
    expect(holderText(["Lee", "Priya"], false)).toBe("Lee and Priya");
    expect(holderText(["Dana", "Lee", "Priya"], false)).toBe("Dana, Lee and Priya");
    expect(holderText(["feature-writer"], true)).toBe("feature-writer · working");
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
});
