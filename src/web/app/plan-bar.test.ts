// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { PlanSetPayload } from "../../core/plans/page-payload.js";
import {
  openChoiceStep,
  planDocumentsOf,
  renderPlanBar,
  requestedStep,
  requestedTab,
  setPlanBarChooser,
  setPlanBarTab,
} from "./plan-bar.js";

const doc = (path: string, reviewState: string, removed = false): PlanSetPayload["documents"][number] => ({
  id: path,
  title: path,
  kind: path.endsWith("/") ? "design" : "document",
  reviewState,
  path,
  removed,
  current: false,
  pagePath: `/d/${path}`,
});

describe("renderPlanBar", () => {
  it("on a phone the set is one line, its count and where you are; a tap opens the whole list (#721 c5)", () => {
    const host = document.createElement("nav");
    const plan = {
      kind: "options" as const,
      name: "saved card reminders · Directions",
      number: 0,
      approved: 1,
      counted: 4,
      documents: [{ ...doc("a.md", "approved"), path: "Direction A", current: true }, doc("b.md", "in_review")],
    };
    renderPlanBar(host, plan);
    const toggle = host.querySelector<HTMLButtonElement>("button.plan-phone-toggle")!;
    expect(toggle.textContent).toBe(
      "saved card reminders · Directions · 1 of 4 documents approved ▸ You are on: Direction A",
    );
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.classList.contains("phone-shut")).toBe(true);
    toggle.click();
    expect(host.classList.contains("phone-shut")).toBe(false);
    // It stays open when the rail is drawn again.
    renderPlanBar(host, plan);
    expect(host.querySelector("button.plan-phone-toggle")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("a row's colour is the state line's tone from the server, and a set a person stopped says Stopped, never an approval count (Impeccable b2, b3)", () => {
    const host = document.createElement("nav");
    // The server sends the state line's label and tone together (documentStateLine): the row never reads the words.
    const stopped = { ...doc("a.md", "approved"), stateLabel: "Stopped", stateTone: "ended" as const };
    renderPlanBar(host, {
      kind: "options",
      name: "directions",
      number: 0,
      approved: 1,
      counted: 2,
      workState: "stopped",
      documents: [stopped, doc("b.md", "in_review")],
    });
    expect(host.querySelector(".plan-count")?.textContent).toBe("directions · Stopped");
    // A long name is cut to two lines: its whole text is the tooltip (#721 c3).
    expect(host.querySelector(".plan-count")?.getAttribute("title")).toBe("directions · Stopped");
    const rows = [...host.querySelectorAll(".plan-row")];
    expect(rows[0].querySelector(".plan-state")?.textContent).toBe("Stopped");
    expect(rows[0].classList.contains("tone-ended")).toBe(true);
    expect(rows[0].classList.contains("tone-approved")).toBe(false);
    expect(rows[1].classList.contains("tone-review")).toBe(true);
    // A set marked done reads Done.
    renderPlanBar(host, {
      kind: "options",
      name: "d",
      number: 0,
      approved: 0,
      counted: 1,
      workState: "completed",
      documents: [doc("c.md", "draft")],
    });
    expect(host.querySelector(".plan-count")?.textContent).toBe("d · Done");
  });

  it("labels a rejected document Rejected and a removed one Removed, both struck through", () => {
    const host = document.createElement("nav");
    renderPlanBar(host, {
      number: 7,
      approved: 2,
      counted: 2,
      documents: [
        doc("plan.md", "approved"),
        doc("option-b/", "approved"),
        doc("option-a/", "rejected", true),
        doc("old.md", "in_review", true),
      ],
    });
    expect(host.querySelector(".plan-count")?.textContent).toBe("Plan #7 · 2 of 2 documents approved");
    const states = [...host.querySelectorAll(".plan-state")].map((s) => s.textContent);
    expect(states).toEqual(["Done · Accepted", "Done · Accepted", "Done · Declined", "Removed"]);
    expect([...host.querySelectorAll(".plan-chips s .plan-title")].map((t) => t.textContent)).toEqual([
      "option-a/",
      "old.md",
    ]);
  });

  it("a set closed without approvals shows its outcome as its Work row does, not 0 of N approved", () => {
    const host = document.createElement("nav");
    const bar = (documents: ReturnType<typeof doc>[]) => {
      renderPlanBar(host, {
        kind: "options",
        name: "directions",
        number: 0,
        approved: 0,
        counted: documents.length,
        documents,
      });
      return host.querySelector(".plan-count")?.textContent;
    };
    expect(bar([doc("a.md", "replaced"), doc("b.md", "replaced"), doc("c.md", "finished")])).toBe("directions · Done");
    expect(bar([doc("brief.md", "finished")])).toBe("directions · Done");
    expect(bar([doc("a.md", "rejected"), doc("b.md", "replaced")])).toBe("directions · Done · nothing accepted");
    // A report keeps its own count: it is its outcome.
    renderPlanBar(host, { number: 4, report: true, approved: 0, counted: 1, documents: [doc("plan.md", "finished")] });
    expect(host.querySelector(".plan-count")?.textContent).toBe("Report #4 · 1 of 1 finished");
    // Still open: the approval count, as before.
    expect(bar([doc("a.md", "replaced"), doc("b.md", "in_review")])).toBe("directions · 0 of 2 documents approved");
  });

  it("a report says Report N and counts finished documents, not approvals", () => {
    const host = document.createElement("nav");
    renderPlanBar(host, {
      number: 4,
      report: true,
      approved: 0,
      counted: 2,
      documents: [doc("plan.md", "finished"), doc("map.md", "draft"), doc("old.md", "finished", true)],
    });
    expect(host.querySelector(".plan-count")?.textContent).toBe("Report #4 · 1 of 2 finished");
    expect(host.querySelector(".plan-out summary")?.textContent).toBe("Out of the report (1)");
  });

  it("carries the open side-panel tab in its links, set before or after rendering", () => {
    const host = document.createElement("nav");
    const plan = {
      number: 7,
      approved: 0,
      counted: 2,
      documents: [doc("plan.md", "in_review"), doc("option-a/", "in_review")],
    };
    renderPlanBar(host, plan);
    const hrefs = () => [...host.querySelectorAll("a.plan-chip")].map((a) => a.getAttribute("href"));
    expect(hrefs()).toEqual(["/d/plan.md", "/d/option-a/"]);
    setPlanBarTab(host, "review");
    expect(hrefs()).toEqual(["/d/plan.md?tab=review", "/d/option-a/?tab=review"]);
    renderPlanBar(host, plan);
    expect(hrefs()).toEqual(["/d/plan.md?tab=review", "/d/option-a/?tab=review"]);
  });
});

describe("requestedTab", () => {
  it("returns the asked tab, mapped and only if this page has it, and drops it from the address", () => {
    history.replaceState(null, "", "/d/x?tab=review#c1");
    expect(requestedTab(["comments", "review", "history"] as const)).toBe("review");
    expect(location.pathname + location.search + location.hash).toBe("/d/x#c1");
    history.replaceState(null, "", "/d/x?tab=history");
    expect(requestedTab(["comments", "review", "history"] as const)).toBe("history");
    history.replaceState(null, "", "/d/x?tab=style");
    expect(requestedTab(["comments", "review", "history"] as const, { style: "comments" })).toBe("comments");
    history.replaceState(null, "", "/d/x?tab=settings");
    expect(requestedTab(["comments", "review", "history"] as const)).toBeUndefined();
    history.replaceState(null, "", "/d/x");
    expect(requestedTab(["comments"] as const)).toBeUndefined();
  });
});

describe("requestedStep", () => {
  it("returns choose when the index's Choose… asked for it, and drops it from the address", () => {
    history.replaceState(null, "", "/d/x?step=choose&tab=review#c1");
    expect(requestedStep()).toBe("choose");
    expect(location.pathname + location.search + location.hash).toBe("/d/x?tab=review#c1");
    history.replaceState(null, "", "/d/x?step=other");
    expect(requestedStep()).toBeUndefined();
    expect(location.search).toBe("");
    history.replaceState(null, "", "/d/x");
    expect(requestedStep()).toBeUndefined();
  });
});

describe("Pick an option", () => {
  const opt = (id: string, path: string, reviewState = "in_review") => ({
    ...doc(path, reviewState),
    id,
    versionNumber: 3,
  });
  const PLAN = {
    number: 9,
    approved: 1,
    counted: 5,
    documents: [
      opt("pm", "plan.md", "approved"),
      opt("a", "option-a/"),
      opt("b", "option-b/"),
      opt("c", "option-c/"),
      opt("s", "screens/"),
    ],
  };
  const button = (host: HTMLElement, label: string | RegExp) =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      typeof label === "string" ? b.textContent === label : label.test(b.textContent ?? ""),
    );

  it("is offered to members with a chooser when there are options, never to a guest's partial bar", () => {
    const host = document.createElement("nav");
    renderPlanBar(host, PLAN);
    expect(button(host, "Pick an option")).toBeUndefined();
    setPlanBarChooser(host, vi.fn());
    expect(button(host, "Pick an option")).toBeDefined();
    renderPlanBar(host, { ...PLAN, partial: true });
    expect(button(host, "Pick an option")).toBeUndefined();
    // Decided: one option left beside shared screens; nothing to pick.
    const lone = {
      ...PLAN,
      documents: [opt("pm", "plan.md", "approved"), opt("a", "option-a/"), opt("s", "screens/")],
    };
    renderPlanBar(host, lone);
    expect(button(host, "Pick an option")).toBeUndefined();
  });

  it("picks the option, ticks its siblings to reject, and posts the choice to the chosen option", async () => {
    const host = document.createElement("nav");
    document.body.replaceChildren(host);
    const chooser = vi.fn(() => Promise.reject(new Error("document_review_forbidden")));
    setPlanBarChooser(host, chooser);
    renderPlanBar(host, PLAN);
    button(host, "Pick an option")!.click();
    const radios = [...host.querySelectorAll<HTMLInputElement>('.plan-pick input[type="radio"]')];
    // screens/ is not an alternative (no family): not offered to build, only (unticked) to reject.
    expect(radios.map((r) => r.parentElement!.querySelector("span")!.textContent)).toEqual([
      "option-a/",
      "option-b/",
      "option-c/",
    ]);
    radios[1].checked = true;
    radios[1].dispatchEvent(new Event("change"));
    const ticks = [...host.querySelectorAll<HTMLInputElement>('.plan-pick input[type="checkbox"]')].map((b) => [
      b.parentElement!.querySelector("span")!.textContent,
      b.checked,
    ]);
    expect(ticks).toEqual([
      ["option-a/", true],
      ["option-c/", true],
      ["screens/", false],
    ]);
    expect(host.querySelector(".ch-summary")!.textContent).toBe(
      "This approves option-b/ and rejects option-a/ and option-c/.",
    );
    button(host, /^Approve and reject/)!.click();
    await vi.waitFor(() => expect(chooser).toHaveBeenCalled());
    expect(chooser).toHaveBeenCalledWith("b", { action: "choose", versionNumber: 3, reject: ["a", "c"] });
    // A refusal is shown in the step, which stays open.
    await vi.waitFor(() => expect(host.querySelector(".plan-pick [role=alert]")).not.toBeNull());
  });

  it("says what the choice did under the bar, without leaving the page", async () => {
    const host = document.createElement("nav");
    document.body.replaceChildren(host);
    setPlanBarChooser(
      host,
      vi.fn(() => Promise.resolve({ review: { state: "approved" } })),
    );
    renderPlanBar(host, PLAN);
    button(host, "Pick an option")!.click();
    const radio = host.querySelectorAll<HTMLInputElement>('.plan-pick input[type="radio"]')[0];
    radio.checked = true;
    radio.dispatchEvent(new Event("change"));
    button(host, /^Approve and reject/)!.click();
    await vi.waitFor(() => expect(host.querySelector(".plan-result")).not.toBeNull());
    expect(host.querySelector(".plan-result span")!.textContent).toBe(
      "You chose option-a/. Not chosen: option-b/ and option-c/. Still waiting: screens/.",
    );
    expect(host.querySelector(".plan-pick")).toBeNull();
    button(host, "Dismiss")!.click();
    expect(host.querySelector(".plan-result")).toBeNull();
  });
  it("openChoiceStep: on a plan's option, opens the bar's pick step for its family; else the Review tab's step", () => {
    const host = document.createElement("nav");
    document.body.replaceChildren(host);
    setPlanBarChooser(host, vi.fn());
    renderPlanBar(host, PLAN);
    const review = vi.fn(() => true);
    expect(openChoiceStep(host, "b", review)).toBe(true);
    expect(review).not.toHaveBeenCalled();
    expect(host.querySelector('.plan-pick[aria-label="Pick an option"]')).not.toBeNull();
    expect(button(host, "Pick an option")?.getAttribute("aria-expanded")).toBe("true");

    // Not one of the plan's alternatives (screens/): the Review tab's step decides.
    const other = document.createElement("nav");
    setPlanBarChooser(other, vi.fn());
    renderPlanBar(other, PLAN);
    const fallback = vi.fn(() => false);
    expect(openChoiceStep(other, "s", fallback)).toBe(false);
    expect(fallback).toHaveBeenCalled();
    expect(other.querySelector(".plan-pick")).toBeNull();

    // A native option set: the Review tab's "Choose this option".
    const set = document.createElement("nav");
    setPlanBarChooser(set, vi.fn());
    renderPlanBar(set, {
      ...PLAN,
      kind: "options",
      documents: [
        { ...opt("a", "a"), option: "option-a" },
        { ...opt("b", "b"), option: "option-b" },
      ],
    });
    const viaReview = vi.fn(() => true);
    expect(openChoiceStep(set, "a", viaReview)).toBe(true);
    expect(viaReview).toHaveBeenCalled();
    expect(set.querySelector(".plan-pick")).toBeNull();
  });
});

describe("the plan rail's outline", () => {
  const d = (
    id: string,
    path: string,
    reviewState = "in_review",
    over: { removed?: boolean; current?: boolean } = {},
  ) => ({
    ...doc(path, reviewState, over.removed ?? false),
    id,
    current: over.current ?? false,
    versionNumber: 1,
  });
  const groups = (host: HTMLElement) =>
    [...host.querySelectorAll(".plan-group")].map((g) => [
      g.querySelector("h3, summary")?.textContent ?? "",
      [...g.querySelectorAll(".plan-title")].map((t) => t.textContent),
    ]);

  it("groups plan.md, the alternatives, the other documents, and what left the plan (folded)", () => {
    const host = document.createElement("nav");
    renderPlanBar(host, {
      number: 3,
      approved: 1,
      counted: 5,
      documents: [
        d("pm", "plan.md", "approved"),
        d("a", "option-a/"),
        d("b", "option-b/", "in_review", { current: true }),
        d("s", "screens/"),
        d("c", "option-c/", "rejected", { removed: true }),
      ],
    });
    expect(groups(host)).toEqual([
      ["", ["plan.md"]],
      ["Options", ["option-a/", "option-b/"]],
      ["Other documents", ["screens/"]],
      ["Out of the plan (1)", ["option-c/"]],
    ]);
    expect(host.querySelector<HTMLDetailsElement>("details.plan-out")!.open).toBe(false);
    expect(host.querySelector(".plan-row.current .plan-title")?.textContent).toBe("option-b/");
  });

  it("calls them Documents when the plan offers no alternatives, and opens the fold on a page that left the plan", () => {
    const host = document.createElement("nav");
    renderPlanBar(host, {
      number: 4,
      approved: 0,
      counted: 2,
      documents: [
        d("pm", "plan.md"),
        d("n", "notes.md"),
        d("x", "old.md", "rejected", { removed: true, current: true }),
      ],
    });
    expect(groups(host).map(([title]) => title)).toEqual(["", "Documents", "Out of the plan (1)"]);
    expect(host.querySelector<HTMLDetailsElement>("details.plan-out")!.open).toBe(true);
  });

  it("links a row's name to the document (on the open tab) and its state to the document's Review tab", () => {
    const host = document.createElement("nav");
    setPlanBarTab(host, "history");
    renderPlanBar(host, { number: 5, approved: 0, counted: 1, documents: [d("pm", "plan.md")] });
    expect(host.querySelector("a.plan-chip")!.getAttribute("href")).toBe("/d/plan.md?tab=history");
    const review = host.querySelector("a.plan-review")!;
    expect(review.getAttribute("href")).toBe("/d/plan.md?tab=review");
    expect(review.querySelector(".plan-state")!.textContent).toBe("Waiting");
    // A narrow rail cuts a long state with an ellipsis: its whole text is on hover (#721).
    expect(review.querySelector(".plan-state")!.getAttribute("title")).toBe("Waiting");
  });
});

describe("several option sets", () => {
  const d = (id: string, path: string, reviewState = "in_review") => ({
    ...doc(path, reviewState),
    id,
    versionNumber: 2,
  });
  const PLAN = {
    number: 8,
    approved: 0,
    counted: 6,
    documents: [
      d("pm", "plan.md"),
      d("la", "layout-a-tree/"),
      d("lb", "layout-b-cards/"),
      d("ca", "color-a-light/"),
      d("cb", "color-b-dark/"),
      d("s", "screens/"),
    ],
  };
  const buttons = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>("button.plan-pick-open")];

  it("groups each set on its own, with its own Pick button", () => {
    const host = document.createElement("nav");
    setPlanBarChooser(host, vi.fn());
    renderPlanBar(host, PLAN);
    const groups = [...host.querySelectorAll(".plan-group")].map((g) => [
      g.querySelector("h3")?.textContent ?? "",
      [...g.querySelectorAll(".plan-title")].map((t) => t.textContent),
    ]);
    expect(groups).toEqual([
      ["", ["plan.md"]],
      ["Layout options", ["layout-a-tree/", "layout-b-cards/"]],
      ["Color options", ["color-a-light/", "color-b-dark/"]],
      ["Other documents", ["screens/"]],
    ]);
    expect(buttons(host).map((b) => b.textContent)).toEqual(["Pick a layout", "Pick a color"]);
  });

  it("a set's pick asks about that set only, and rejects only within it", async () => {
    const host = document.createElement("nav");
    document.body.replaceChildren(host);
    const chooser = vi.fn(() => Promise.resolve({ review: { state: "approved" } }));
    setPlanBarChooser(host, chooser);
    renderPlanBar(host, PLAN);
    buttons(host)[1].click();
    const panel = host.querySelector(".plan-pick")!;
    expect(panel.querySelector("h3")!.textContent).toBe("Which color should be built?");
    const radios = [...panel.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((r) => r.parentElement!.querySelector("span")!.textContent)).toEqual([
      "color-a-light/",
      "color-b-dark/",
    ]);
    radios[1].checked = true;
    radios[1].dispatchEvent(new Event("change"));
    const ticked = [...host.querySelectorAll<HTMLInputElement>('.plan-pick input[type="checkbox"]')]
      .filter((b) => b.checked)
      .map((b) => b.parentElement!.querySelector("span")!.textContent);
    expect(ticked).toEqual(["color-a-light/"]);
    [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => /^Approve and reject/.test(b.textContent ?? ""))!
      .click();
    await vi.waitFor(() => expect(chooser).toHaveBeenCalled());
    expect(chooser).toHaveBeenCalledWith("cb", { action: "choose", versionNumber: 2, reject: ["ca"] });
  });
});

describe("a native set's bar", () => {
  const opt = (id: string, option: string, reviewState = "in_review", removed = false) => ({
    id,
    title: `Title of ${option}`,
    kind: "document" as const,
    reviewState,
    path: option,
    option,
    removed,
    current: id === "a",
    versionNumber: 2,
    pagePath: `/d/${id}`,
  });
  const SET: PlanSetPayload = {
    kind: "options",
    name: "landing",
    number: 0,
    approved: 0,
    counted: 2,
    documents: [opt("a", "concept-a"), opt("b", "concept-b")],
  };
  const button = (host: HTMLElement, label: string | RegExp) =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      typeof label === "string" ? b.textContent === label : label.test(b.textContent ?? ""),
    );

  it("is titled by the set's name and lists each option by its label", () => {
    const host = document.createElement("nav");
    renderPlanBar(host, { ...SET, documents: [...SET.documents, opt("c", "concept-c", "rejected", true)] });
    expect(host.querySelector(".plan-count")?.textContent).toBe("landing · 0 of 2 documents approved");
    expect([...host.querySelectorAll(".plan-group-head h3")].map((x) => x.textContent)).toEqual(["Concept options"]);
    expect([...host.querySelectorAll(".plan-title")].map((t) => t.textContent)).toEqual([
      "concept-a",
      "concept-b",
      "concept-c",
    ]);
    expect(host.querySelector(".plan-out summary")?.textContent).toBe("Out of the set (1)");
    expect(host.querySelector('[aria-current="page"]')?.getAttribute("href")).toBe("/d/a");
    // A guest's partial bar: the name only.
    renderPlanBar(host, { ...SET, partial: true });
    expect(host.querySelector(".plan-count")?.textContent).toBe("landing");
  });

  it("lists the set's inputs under their own title, by title and state, uncounted and never picked", () => {
    const host = document.createElement("nav");
    setPlanBarChooser(host, async () => undefined);
    renderPlanBar(host, {
      ...SET,
      inputs: [
        { id: "brief", title: "Feature brief", kind: "document", reviewState: "approved", pagePath: "/d/brief" },
        { id: "tokens", title: "Design tokens", kind: "design", reviewState: "draft", pagePath: "/d/tokens" },
      ],
    });
    expect(host.querySelector(".plan-count")?.textContent).toBe("landing · 0 of 2 documents approved");
    const inputs = [...host.querySelectorAll(".plan-group")].find(
      (g) => g.querySelector("h3")?.textContent === "Inputs",
    )!;
    expect([...inputs.querySelectorAll(".plan-title")].map((t) => t.textContent)).toEqual([
      "Feature brief",
      "Design tokens",
    ]);
    expect([...inputs.querySelectorAll(".plan-state")].map((t) => t.textContent)).toEqual([
      "Done · Accepted",
      "Working",
    ]);
    expect(inputs.querySelector("a.plan-chip")?.getAttribute("href")).toBe("/d/brief");
    expect(inputs.querySelector("button")).toBeNull();
    // Opened with the set: the input's page keeps this rail.
    renderPlanBar(host, {
      ...SET,
      setId: "set1",
      inputs: [
        { id: "brief", title: "Feature brief", kind: "document", reviewState: "approved", pagePath: "/d/brief" },
      ],
    });
    expect(host.querySelector(".plan-group:last-child a.plan-chip")?.getAttribute("href")).toBe("/d/brief?set=set1");
    // No inputs: no section.
    renderPlanBar(host, SET);
    expect([...host.querySelectorAll(".plan-group h3")].map((x) => x.textContent)).not.toContain("Inputs");
  });

  it("on an input's own page, shows the set read-only: the input marked, no Pick, and no siblings for Review", () => {
    const host = document.createElement("nav");
    setPlanBarChooser(host, async () => undefined);
    const asInput: PlanSetPayload = {
      ...SET,
      documents: SET.documents.map((d) => ({ ...d, current: false, reviewState: "in_review" })),
      setId: "set1",
      asInput: true,
      inputs: [
        {
          id: "brief",
          title: "Feature brief",
          kind: "document",
          reviewState: "approved",
          pagePath: "/d/brief",
          current: true,
        },
      ],
    };
    renderPlanBar(host, asInput);
    expect(host.querySelector('[aria-current="page"] .plan-title')?.textContent).toBe("Feature brief");
    expect(host.querySelector(".plan-pick-open")).toBeNull();
    expect(planDocumentsOf(host)).toEqual([]);
    // The same set on a member's page offers Pick.
    renderPlanBar(host, { ...asInput, asInput: false });
    expect(host.querySelector(".plan-pick-open")).not.toBeNull();
  });

  it("picks between a group's open options, ticks the others, and says what the choice did", async () => {
    const host = document.createElement("nav");
    document.body.replaceChildren(host);
    const chooser = vi.fn(() => Promise.resolve({ review: { state: "approved" } }));
    setPlanBarChooser(host, chooser);
    renderPlanBar(host, SET);
    button(host, "Pick a concept")!.click();
    expect(host.querySelector(".plan-pick h3")?.textContent).toBe("Which concept should be kept?");
    const radios = [...host.querySelectorAll<HTMLInputElement>('.plan-pick input[type="radio"]')];
    expect(radios.map((r) => r.parentElement!.querySelector("span")!.textContent)).toEqual(["concept-a", "concept-b"]);
    radios[1].checked = true;
    radios[1].dispatchEvent(new Event("change"));
    const ticks = [...host.querySelectorAll<HTMLInputElement>('.plan-pick input[type="checkbox"]')].map((b) => [
      b.parentElement!.querySelector("span")!.textContent,
      b.checked,
    ]);
    expect(ticks).toEqual([["concept-a", true]]);
    // An option set is never built: no "ready to build" sentence.
    expect(host.querySelector(".ch-summary")!.textContent).toBe("This approves concept-b and rejects concept-a.");
    button(host, /^Approve and reject/)!.click();
    await vi.waitFor(() => expect(host.querySelector(".plan-result")).not.toBeNull());
    expect(chooser).toHaveBeenCalledWith("b", { action: "choose", versionNumber: 2, reject: ["a"] });
    expect(host.querySelector(".plan-result span")!.textContent).toBe("You chose concept-b. Not chosen: concept-a.");
  });

  it("lists a work set's own documents beside its groups of alternatives", () => {
    const host = document.createElement("nav");
    const own = (id: string, title: string, reviewState: string) => ({
      id,
      title,
      kind: "document" as const,
      reviewState,
      path: title,
      removed: false,
      current: false,
      versionNumber: 1,
      pagePath: `/d/${id}`,
    });
    renderPlanBar(host, {
      ...SET,
      name: "Coffee Shop Loyalty",
      documents: [
        own("e", "Epic", "approved"),
        opt("a", "wireframes-a"),
        opt("b", "wireframes-b"),
        own("s", "Stories", "draft"),
      ],
    });
    expect([...host.querySelectorAll(".plan-group-head h3")].map((x) => x.textContent)).toEqual([
      "Wireframes options",
      "Other documents",
    ]);
    expect([...host.querySelectorAll(".plan-title")].map((t) => t.textContent)).toEqual([
      "wireframes-a",
      "wireframes-b",
      "Epic",
      "Stories",
    ]);
    // With no alternatives, its documents are just Documents.
    renderPlanBar(host, { ...SET, documents: [own("e", "Epic", "approved"), own("s", "Stories", "draft")] });
    expect([...host.querySelectorAll(".plan-group-head h3")].map((x) => x.textContent)).toEqual(["Documents"]);
  });
});
