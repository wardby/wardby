// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { PartsDocument, PlanSetPayload, ProjectParts } from "../../core/plans/page-payload.js";
import { documentListWords } from "../../core/states/words.js";

/** The server's words for a document (api.ts sends them from states/words.ts). */
const w = (reviewState: string, removed = false) =>
  documentListWords({ reviewState, version: 1, removed, option: true });
import {
  openChoiceStep,
  partsSheetButton,
  planBarHost,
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
  stateWords: w(reviewState, removed),
  path,
  removed,
  current: false,
  pagePath: `/d/${path}`,
});

/** The list's head: its name, then its summary line (none for a guest's partial set). */
const head = (host: HTMLElement) =>
  [host.querySelector(".parts-name")?.textContent, host.querySelector(".parts-summary")?.textContent]
    .filter(Boolean)
    .join(" · ");

describe("renderPlanBar", () => {
  it("labels a rejected document Not chosen and a removed one Removed (the server's words), both struck through", () => {
    const host = document.createElement("nav");
    renderPlanBar(host, {
      number: 7,
      approved: 2,
      counted: 2,
      summary: "2 of 2 approved",
      documents: [
        doc("plan.md", "approved"),
        doc("option-b/", "approved"),
        doc("option-a/", "rejected", true),
        doc("old.md", "in_review", true),
      ],
    });
    expect(head(host)).toBe("Plan 7 · 2 of 2 approved");
    expect(host.getAttribute("aria-label")).toBe("Documents in this set");
    const states = [...host.querySelectorAll(".plan-state")].map((s) => s.textContent);
    expect(states).toEqual(["Approved", "Approved", "Not chosen", "Removed"]);
    expect([...host.querySelectorAll(".parts-doc.removed s.plan-title")].map((t) => t.textContent)).toEqual([
      "option-a/",
      "old.md",
    ]);
  });

  it("carries the open side-panel tab in its links, set before or after rendering", () => {
    const host = document.createElement("nav");
    const plan = {
      number: 7,
      approved: 0,
      counted: 2,
      summary: "0 of 2 approved",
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
    summary: "1 of 5 approved",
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
    renderPlanBar(host, { ...PLAN, partial: true, summary: undefined });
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
      "You chose option-a/. Rejected: option-b/ and option-c/. Still waiting: screens/.",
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
  /** Each list of the set: its heading (none for plan.md, or a plan with no alternatives) and its titles. */
  const groups = (host: HTMLElement) =>
    [...host.querySelectorAll(".parts-docs")].map((g) => [
      g.closest(".plan-group")?.querySelector("h3")?.textContent ?? "",
      [...g.querySelectorAll(".plan-title")].map((t) => t.textContent),
    ]);

  it("groups plan.md, the alternatives, then the other documents with what left the plan last, struck through", () => {
    const host = document.createElement("nav");
    renderPlanBar(host, {
      number: 3,
      approved: 1,
      counted: 5,
      summary: "1 of 5 approved",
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
      ["Other documents", ["screens/", "option-c/"]],
    ]);
    expect(host.querySelector(".parts-doc.removed s.plan-title")?.textContent).toBe("option-c/");
    expect(host.querySelector('[aria-current="page"] .plan-title')?.textContent).toBe("option-b/");
  });

  it("lists them under no heading when the plan offers no alternatives; a page that left the plan is still marked", () => {
    const host = document.createElement("nav");
    renderPlanBar(host, {
      number: 4,
      approved: 0,
      counted: 2,
      summary: "0 of 2 approved",
      documents: [
        d("pm", "plan.md"),
        d("n", "notes.md"),
        d("x", "old.md", "rejected", { removed: true, current: true }),
      ],
    });
    expect(groups(host)).toEqual([
      ["", ["plan.md"]],
      ["", ["notes.md", "old.md"]],
    ]);
    expect(host.querySelector('[aria-current="page"] s.plan-title')?.textContent).toBe("old.md");
  });

  it("makes the whole row one link (on the open tab): its kind, its title, and its state on a second line", () => {
    const host = document.createElement("nav");
    setPlanBarTab(host, "history");
    renderPlanBar(host, {
      number: 5,
      approved: 0,
      counted: 1,
      summary: "0 of 1 approved",
      documents: [d("pm", "plan.md"), d("w", "flow/")],
    });
    const [page, design] = [...host.querySelectorAll("a.plan-chip")];
    expect(page.getAttribute("href")).toBe("/d/plan.md?tab=history");
    expect(page.querySelector(".plan-kind")?.getAttribute("aria-label")).toBe("Document");
    expect(design.querySelector(".plan-kind")?.getAttribute("aria-label")).toBe("Design");
    expect(page.querySelector(".plan-state")!.textContent).toBe("In review");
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
    summary: "0 of 6 approved",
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
    const groups = [...host.querySelectorAll(".parts-docs")].map((g) => [
      g.closest(".plan-group")?.querySelector("h3")?.textContent ?? "",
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
    stateWords: w(reviewState, removed),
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
    summary: "0 of 2 approved",
    documents: [opt("a", "concept-a"), opt("b", "concept-b")],
  };
  const button = (host: HTMLElement, label: string | RegExp) =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      typeof label === "string" ? b.textContent === label : label.test(b.textContent ?? ""),
    );

  it("is titled by the set's name and lists each option by its label", () => {
    const host = document.createElement("nav");
    renderPlanBar(host, { ...SET, documents: [...SET.documents, opt("c", "concept-c", "rejected", true)] });
    expect(head(host)).toBe("landing · 0 of 2 approved");
    expect([...host.querySelectorAll(".plan-group-head h3")].map((x) => x.textContent)).toEqual(["Concept options"]);
    expect([...host.querySelectorAll(".plan-title")].map((t) => t.textContent)).toEqual([
      "concept-a",
      "concept-b",
      "concept-c",
    ]);
    // Rejected: struck through, last, with the rejected mark, named by its state words.
    expect(host.querySelector(".parts-doc.removed .parts-opt-mark.rejected")?.getAttribute("aria-label")).toBe(
      "Not chosen",
    );
    expect(host.querySelector('[aria-current="page"]')?.getAttribute("href")).toBe("/d/a");
    // A guest's partial bar: the name only.
    renderPlanBar(host, { ...SET, partial: true, summary: undefined });
    expect(head(host)).toBe("landing");
  });

  it("lists the set's inputs under their own title, by title and state, uncounted and never picked", () => {
    const host = document.createElement("nav");
    setPlanBarChooser(host, async () => undefined);
    renderPlanBar(host, {
      ...SET,
      inputs: [
        {
          id: "brief",
          title: "Feature brief",
          kind: "document",
          reviewState: "approved",
          stateWords: w("approved"),
          pagePath: "/d/brief",
        },
        {
          id: "tokens",
          title: "Design tokens",
          kind: "design",
          reviewState: "draft",
          stateWords: w("draft"),
          pagePath: "/d/tokens",
        },
      ],
    });
    expect(head(host)).toBe("landing · 0 of 2 approved");
    const inputs = host.querySelector(".parts-inputs")!;
    expect(inputs.querySelector(".parts-inputs-label")?.textContent).toBe("Inputs · not counted");
    expect([...inputs.querySelectorAll(".plan-title")].map((t) => t.textContent)).toEqual([
      "Feature brief",
      "Design tokens",
    ]);
    expect([...inputs.querySelectorAll(".plan-state")].map((t) => t.textContent)).toEqual([
      "Approved",
      "Being written",
    ]);
    expect(inputs.querySelector("a.plan-chip")?.getAttribute("href")).toBe("/d/brief");
    expect(inputs.querySelector(".plan-pick-open")).toBeNull();
    // Opened with the set: the input's page keeps this rail.
    renderPlanBar(host, {
      ...SET,
      setId: "set1",
      inputs: [
        {
          id: "brief",
          title: "Feature brief",
          kind: "document",
          reviewState: "approved",
          stateWords: w("approved"),
          pagePath: "/d/brief",
        },
      ],
    });
    expect(host.querySelector(".parts-inputs a.plan-chip")?.getAttribute("href")).toBe("/d/brief?set=set1");
    // No inputs: no section.
    renderPlanBar(host, SET);
    expect(host.querySelector(".parts-inputs")).toBeNull();
  });

  it("on an input's own page, shows the set read-only: the input marked, no Pick, and no siblings for Review", () => {
    const host = document.createElement("nav");
    setPlanBarChooser(host, async () => undefined);
    const asInput: PlanSetPayload = {
      ...SET,
      documents: SET.documents.map((d) => ({
        ...d,
        current: false,
        reviewState: "in_review",
        stateWords: w("in_review"),
      })),
      setId: "set1",
      asInput: true,
      inputs: [
        {
          id: "brief",
          title: "Feature brief",
          kind: "document",
          reviewState: "approved",
          stateWords: w("approved"),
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
    expect(host.querySelector(".plan-result span")!.textContent).toBe("You chose concept-b. Rejected: concept-a.");
  });

  it("lists a work set's own documents beside its groups of alternatives", () => {
    const host = document.createElement("nav");
    const own = (id: string, title: string, reviewState: string) => ({
      id,
      title,
      kind: "document" as const,
      reviewState,
      stateWords: w(reviewState),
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
    // With no alternatives, its documents are listed under no heading.
    renderPlanBar(host, { ...SET, documents: [own("e", "Epic", "approved"), own("s", "Stories", "draft")] });
    expect([...host.querySelectorAll(".plan-group-head h3")].map((x) => x.textContent)).toEqual([]);
  });
});

describe("Parts of this feature: a project's stages", () => {
  const pd = (id: string, title: string, over: Partial<PartsDocument> = {}): PartsDocument => ({
    id,
    title,
    kind: "document",
    state: "in_review",
    stateWords: w(over.state ?? "in_review", over.removed ?? false),
    version: 1,
    label: over.stateWords ?? w(over.state ?? "in_review", over.removed ?? false),
    option: null,
    removed: false,
    chosen: false,
    current: false,
    writing: false,
    pagePath: `/d/${id}`,
    ...over,
  });
  const PARTS: ProjectParts = {
    id: "proj-1",
    name: "Checkout",
    pinned: [],
    canPin: [],
    summary: "Open · stage 3 of 4",
    issue: { provider: "jira", key: "PAY-1", href: "/d/?issue=jira:PAY-1" },
    stages: [
      {
        key: "s1",
        label: "Brief",
        mark: "done",
        here: false,
        optional: false,
        headline: "Approved · moved on to Directions →",
        line: null,
        documents: [pd("b1", "Brief", { state: "approved" })],
        chooseHref: null,
        working: null,
      },
      {
        key: "s2",
        label: "Directions",
        mark: "done",
        here: false,
        optional: false,
        headline: "Approved · moved on to Plan →",
        line: null,
        documents: [
          pd("oa", "A title", { option: "a", state: "approved", chosen: true, stateWords: "Chosen" }),
          pd("ob", "B title", { option: "b", state: "rejected", removed: true }),
        ],
        chooseHref: null,
        working: null,
      },
      {
        key: "s3",
        label: "Plan",
        mark: "progress",
        here: true,
        optional: false,
        headline: "In review · 1 of 3 approved",
        line: "Waiting for a reviewer whose name is long enough to wrap onto a second line in a narrow list",
        documents: [
          pd("p1", "Plan overview", { current: true }),
          pd("p2", "Old rollout", { removed: true, state: "archived" }),
          pd("p3", "Data model", { state: "approved" }),
        ],
        chooseHref: null,
        working: null,
      },
      {
        key: "e3",
        label: "Release",
        mark: "todo",
        here: false,
        optional: true,
        headline: "Not run",
        line: null,
        documents: [],
        chooseHref: null,
        working: null,
      },
    ],
  };
  const stages = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>(".parts-stage")];

  it("marks the stage an agent is working on with a pulsing dot and its name, and the row it is writing", () => {
    const host = document.createElement("nav");
    const working = (status: "starting" | "working") => ({
      ...PARTS,
      stages: PARTS.stages.map((st) =>
        st.key === "s3"
          ? {
              ...st,
              working: { agentName: "chris-prototype-builder", startedAt: "2026-12-15T10:00:00Z", status },
              documents: st.documents.map((d) => (d.id === "p3" ? { ...d, writing: true } : d)),
            }
          : st,
      ),
    });
    renderPlanBar(host, undefined, working("working"));
    const markers = [...host.querySelectorAll<HTMLElement>(".parts-working")];
    expect(markers).toHaveLength(1);
    const plan = stages(host)[2];
    expect(plan.contains(markers[0])).toBe(true);
    expect(markers[0].textContent).toBe("chris-prototype-builder working");
    // The dot is decorative: the words say it.
    expect(markers[0].querySelector(".parts-working-dot")?.getAttribute("aria-hidden")).toBe("true");
    // It sits between the stage's head and its state words.
    expect(markers[0].previousElementSibling?.classList.contains("parts-stage-toggle")).toBe(true);
    expect(markers[0].nextElementSibling?.classList.contains("parts-stage-state")).toBe(true);
    // The row being written pulses; the others do not.
    expect([...plan.querySelectorAll(".parts-doc.writing .plan-title")].map((t) => t.textContent)).toEqual([
      "Data model",
    ]);
    expect(plan.querySelector(".parts-doc.writing .parts-doc-dot")?.getAttribute("aria-hidden")).toBe("true");
    // A run that has not started yet: "starting".
    renderPlanBar(host, undefined, working("starting"));
    expect(host.querySelector(".parts-working")?.textContent).toBe("chris-prototype-builder starting");
    // Nobody working: no marker, no pulsing row.
    renderPlanBar(host, undefined, PARTS);
    expect(host.querySelector(".parts-working, .parts-doc.writing")).toBeNull();
  });

  it("pulses the row being written in the page's own stage too (its set as the plan bar knows it)", () => {
    const host = document.createElement("nav");
    const parts: ProjectParts = {
      ...PARTS,
      stages: PARTS.stages.map((st) =>
        st.key === "s3"
          ? {
              ...st,
              documents: [pd("e", "Epic", { current: true }), pd("s", "Stories", { writing: true })],
              working: { agentName: "pm-stories", startedAt: "2026-12-15T10:00:00Z", status: "working" as const },
            }
          : st,
      ),
    };
    const own = (id: string, title: string, reviewState: string) => ({
      id,
      title,
      kind: "document" as const,
      reviewState,
      stateWords: w(reviewState),
      path: title,
      removed: false,
      current: id === "e",
      versionNumber: 1,
      pagePath: `/d/${id}`,
    });
    const set: PlanSetPayload = {
      kind: "options",
      name: "Stories",
      number: 0,
      approved: 0,
      counted: 2,
      summary: "",
      documents: [own("e", "Epic", "approved"), own("s", "Stories", "draft")],
    };
    renderPlanBar(host, set, parts);
    expect([...host.querySelectorAll(".parts-doc.writing .plan-title")].map((t) => t.textContent)).toEqual(["Stories"]);
  });

  it("lists each stage in order with its mark, label and words, its documents nested, the current stage open", () => {
    const host = document.createElement("nav");
    renderPlanBar(host, undefined, PARTS);
    expect(host.hidden).toBe(false);
    expect(host.getAttribute("aria-label")).toBe("Parts of this feature");
    expect(head(host)).toBe("Checkout · Open · stage 3 of 4");
    expect(stages(host).map((st) => st.querySelector(".parts-stage-label")?.textContent)).toEqual([
      "Brief",
      "Directions",
      "Plan",
      "Release (optional)",
    ]);
    expect(stages(host).map((st) => st.querySelector(".parts-mark")?.textContent)).toEqual(["✓", "✓", "●", "○"]);
    expect(stages(host).map((st) => st.querySelector(".parts-stage-state")?.textContent)).toEqual([
      "Approved · moved on to Directions →",
      "Approved · moved on to Plan →",
      "In review · 1 of 3 approved",
      "Not run",
    ]);
    // Open: the current stage; folded: the others. A stage with no documents has nothing to fold.
    const toggles = stages(host).map((st) => st.querySelector("button.parts-stage-toggle"));
    expect(toggles.map((t) => t?.getAttribute("aria-expanded") ?? null)).toEqual(["false", "false", "true", null]);
    expect(stages(host).map((st) => st.querySelector<HTMLElement>(".parts-docs")?.hidden ?? null)).toEqual([
      true,
      true,
      false,
      null,
    ]);
    // Removed: struck through and last in its stage; the page's own row is current.
    const plan = stages(host)[2];
    expect([...plan.querySelectorAll(".plan-title")].map((t) => t.textContent)).toEqual([
      "Plan overview",
      "Data model",
      "Old rollout",
    ]);
    expect(plan.querySelector(".parts-doc.removed s.plan-title")?.textContent).toBe("Old rollout");
    expect(plan.querySelector('[aria-current="page"] .plan-title')?.textContent).toBe("Plan overview");
    // An options stage: by label, the chosen and the rejected marked, each named by its state words.
    const dirs = stages(host)[1];
    expect([...dirs.querySelectorAll(".parts-opt-mark")].map((m) => m.getAttribute("aria-label"))).toEqual([
      "Chosen",
      "Not chosen",
    ]);
    expect([...dirs.querySelectorAll(".plan-title")].map((t) => t.textContent)).toEqual(["a", "b"]);
    // Inputs at the bottom: the issue, uncounted.
    const inputs = host.querySelector(".parts-inputs")!;
    expect(host.lastElementChild).toBe(inputs);
    expect(inputs.querySelector(".parts-inputs-label")?.textContent).toBe("Inputs · not counted");
    expect(inputs.querySelector("a.plan-chip")?.getAttribute("href")).toBe("/d/?issue=jira:PAY-1");
    expect(inputs.querySelector(".plan-title")?.textContent).toBe("PAY-1 · Jira");
  });

  it("folds and unfolds a stage in place, and keeps that across a re-render", () => {
    const host = document.createElement("nav");
    renderPlanBar(host, undefined, PARTS);
    const toggle = () => stages(host)[0].querySelector<HTMLButtonElement>("button.parts-stage-toggle")!;
    toggle().click();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(stages(host)[0].querySelector<HTMLElement>(".parts-docs")!.hidden).toBe(false);
    renderPlanBar(host, undefined, PARTS);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });

  it("offers Pick an option… on a stage that is choosing, linked to its choose step", () => {
    const host = document.createElement("nav");
    const choosing: ProjectParts = {
      ...PARTS,
      stages: [
        {
          ...PARTS.stages[1],
          mark: "progress",
          here: true,
          headline: "Choosing",
          line: "Pick one of 2 directions",
          documents: [pd("oa", "A", { option: "a", current: true }), pd("ob", "B", { option: "b" })],
          chooseHref: "/d/oa?step=choose",
        },
      ],
    };
    renderPlanBar(host, undefined, choosing);
    const link = host.querySelector<HTMLAnchorElement>("a.parts-choose")!;
    expect(link.textContent).toBe("Pick an option…");
    expect(link.getAttribute("href")).toBe("/d/oa?step=choose");
  });

  it("carries the side-panel tab on its document links, not on the issue's", () => {
    const host = document.createElement("nav");
    setPlanBarTab(host, "review");
    renderPlanBar(host, undefined, PARTS);
    expect(host.querySelector('a.plan-chip[href^="/d/b1"]')?.getAttribute("href")).toBe("/d/b1?tab=review");
    expect(host.querySelector(".parts-inputs a.plan-chip")?.getAttribute("href")).toBe("/d/?issue=jira:PAY-1");
  });

  it("the page's own stage lists its set as the plan bar knows it (with Pick), and its inputs below", () => {
    const host = document.createElement("nav");
    setPlanBarChooser(host, vi.fn());
    const set: PlanSetPayload = {
      kind: "options",
      name: "Directions",
      number: 0,
      approved: 0,
      counted: 2,
      summary: "0 of 2 approved",
      documents: [
        { ...doc("a", "in_review"), id: "oa", path: "concept-a", option: "concept-a", current: true, versionNumber: 1 },
        { ...doc("b", "in_review"), id: "ob", path: "concept-b", option: "concept-b", versionNumber: 1 },
      ],
      inputs: [
        {
          id: "brief",
          title: "Feature brief",
          kind: "document",
          reviewState: "approved",
          stateWords: w("approved"),
          pagePath: "/d/brief",
        },
      ],
    };
    const parts: ProjectParts = {
      ...PARTS,
      stages: [{ ...PARTS.stages[1], here: true, documents: [pd("oa", "A", { option: "concept-a", current: true })] }],
    };
    renderPlanBar(host, set, parts);
    expect(stages(host)[0].querySelector(".plan-pick-open")?.textContent).toBe("Pick a concept");
    expect([...host.querySelectorAll(".parts-inputs .plan-title")].map((t) => t.textContent)).toEqual([
      "Feature brief",
      "PAY-1 · Jira",
    ]);
  });
});

describe("Parts of this feature on a phone", () => {
  it("opens the list as a modal sheet from its button: focus moves in, closing puts it back and returns focus", () => {
    document.body.replaceChildren();
    const home = document.createElement("div");
    const host = planBarHost();
    home.append(host);
    document.body.append(home);
    // jsdom has no dialog methods: what the browser does, minimally.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    };
    const button = partsSheetButton(host);
    document.body.prepend(button);
    expect(button.hidden).toBe(true);
    renderPlanBar(host, {
      number: 2,
      approved: 0,
      counted: 1,
      summary: "0 of 1 approved",
      documents: [{ ...doc("plan.md", "in_review"), current: true }],
    });
    expect(button.hidden).toBe(false);
    expect(button.textContent).toBe("Documents in this set▸");
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    button.click();
    const dialog = document.querySelector("dialog.parts-sheet")!;
    expect(dialog.contains(host)).toBe(true);
    expect(dialog.getAttribute("aria-label")).toBe("Documents in this set");
    expect(document.activeElement).toBe(host.querySelector('[aria-current="page"]'));
    // A live update redraws the list while the sheet is open: focus stays on the current page's link.
    renderPlanBar(host, {
      number: 2,
      approved: 0,
      counted: 1,
      summary: "0 of 1 approved",
      documents: [{ ...doc("plan.md", "in_review"), current: true }],
    });
    expect(document.activeElement).toBe(host.querySelector('[aria-current="page"]'));
    (dialog as HTMLDialogElement).close();
    expect(document.querySelector("dialog.parts-sheet")).toBeNull();
    expect(home.contains(host)).toBe(true);
    expect(document.activeElement).toBe(button);
  });
});
