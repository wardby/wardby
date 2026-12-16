// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import type { ProjectDetailView, ProjectPageView, StageView, WorkApi, WorkRowView } from "./work-api.js";
import { WorkProject } from "./work-project.js";
import type { WorkNav } from "./work-rows.js";

const NOW = Date.parse("2026-12-12T12:00:00Z");
const nav: WorkNav = { go: () => undefined, refresh: () => undefined, now: () => NOW };

const setRow = (id: string, over: Partial<WorkRowView> = {}): WorkRowView => ({
  id,
  kind: "set",
  title: `Stage ${id}`,
  issue: null,
  agentId: null,
  agentName: null,
  repository: null,
  state: {
    code: "being_written",
    markers: [],
    line: "Being written",
    done: false,
    holder: ["kickoff-writer"],
    working: true,
    archived: false,
    tab: "active",
    words: { stage: "Kickoff", headline: "Being written", sentence: null },
    blocking: false,
    comingToYou: false,
  },
  updatedAt: "2026-12-12T11:00:00Z",
  approvedAt: null,
  documents: [],
  rejectedCount: 0,
  chooseHref: null,
  chooseDocumentId: null,
  canArchive: false,
  archiveIds: [],
  working: { agentName: "kickoff-writer", startedAt: "2026-12-12T11:57:00Z", status: "working" },
  askedAt: null,
  ...over,
});

const stage = (setId: string, over: Partial<StageView> = {}): StageView => ({
  stageId: `st-${setId}`,
  setId,
  label: `Stage ${setId}`,
  chip: "Being written",
  mark: "progress",
  code: "being_written",
  markers: [],
  facts: { done: false, holder: ["kickoff-writer"], working: true },
  active: "Active · kickoff-writer writing",
  here: true,
  optional: false,
  href: `#stage-${setId}`,
  ...over,
});

function page(stages: StageView[], sets: WorkRowView[], over: Partial<ProjectDetailView> = {}): ProjectPageView {
  const project = {
    id: "p1",
    name: "Lead-to-cash",
    state: "open" as const,
    line: "Open",
    issue: null,
    childProjects: null,
    strip: { stages, done: false, here: stages.find((s) => s.here)?.stageId ?? null },
    holder: stages.find((s) => s.here)?.facts.holder ?? [],
    working: stages.find((s) => s.here)?.facts.working ?? false,
    updatedAt: "2026-12-12T11:00:00Z",
    href: "/d/?project=p1",
    owner: { name: "Owner" },
    router: "a-router",
    canAct: false,
    parentId: null,
    parked: null,
    sets,
    children: [],
    ...over,
  };
  return { issue: null, project, loose: [], block: null };
}

async function render(view: ProjectPageView): Promise<HTMLElement> {
  const api = { project: async () => view } as unknown as WorkApi;
  const w = new WorkProject(api, nav, () => undefined);
  await w.show({ project: "p1" });
  return w.el;
}

const card = (el: HTMLElement, setId: string) =>
  el.querySelector<HTMLElement>(`.p-stage-card:has(a[href="#stage-${setId}"])`) as HTMLElement;

describe("stage cards: a live run", () => {
  it("puts the Work row's working marker in the card of the stage with a live run", async () => {
    const el = await render(page([stage("a")], [setRow("a")]));
    const c = card(el, "a");
    expect(c.classList.contains("live")).toBe(true);
    const marker = c.querySelector(".working");
    expect(marker?.textContent).toBe("kickoff-writer working · 3 min");
    expect(marker?.querySelector(".working-dot")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("moves the With … · working line into the card", async () => {
    const el = await render(page([stage("a")], [setRow("a")]));
    expect(el.querySelector(".p-waiting")).toBeNull();
  });

  it("marks only the stage whose run is live", async () => {
    const done = stage("a", { here: false, mark: "done", facts: { done: true, holder: [], working: false } });
    const el = await render(
      page(
        [done, stage("b")],
        [
          setRow("a", { working: null }),
          setRow("b", { working: { agentName: "router", startedAt: "2026-12-12T12:00:00Z", status: "starting" } }),
        ],
      ),
    );
    expect(card(el, "a").querySelector(".working")).toBeNull();
    expect(card(el, "a").classList.contains("live")).toBe(false);
    expect(card(el, "b").querySelector(".working")?.textContent).toBe("router starting");
  });

  it("shows no marker when the state says nobody is working, or the last run failed", async () => {
    const idle = stage("a", { facts: { done: false, holder: ["Ana"], working: false } });
    let el = await render(page([idle], [setRow("a")]));
    expect(card(el, "a").querySelector(".working")).toBeNull();
    expect(el.querySelector(".p-waiting")?.textContent).toBe("With Ana");

    const failed = setRow("a", {
      working: { agentName: "kickoff-writer", startedAt: "2026-12-12T11:00:00Z", status: "failed" },
    });
    el = await render(page([stage("a")], [failed]));
    expect(card(el, "a").querySelector(".working")).toBeNull();
    expect(el.querySelector(".p-waiting")?.textContent).toBe("With kickoff-writer · working");
  });

  it("keeps the With … · working line when the viewer cannot read the working stage's set", async () => {
    const hidden = stage("a", { label: null, chip: null, href: null });
    const el = await render(page([hidden], []));
    expect(el.querySelector(".p-stage-card .working")).toBeNull();
    expect(el.querySelector(".p-waiting")?.textContent).toBe("With kickoff-writer · working");
  });
});

describe("stage cards: Active on every open stage, a click opens its details", () => {
  const boxOf = (setId: string, title: string) => ({
    setId,
    label: `Stage ${setId}`,
    documents: [
      {
        id: `d-${setId}`,
        title,
        version: 1,
        by: "kickoff-writer",
        at: "2026-12-12T11:00:00Z",
        pagePath: `/d/d-${setId}`,
        reviewers: [],
      },
    ],
  });
  const parallel = () =>
    page(
      [
        stage("a", {
          here: false,
          mark: "done",
          active: null,
          facts: { done: true, holder: [], working: false },
          href: "/#stage-a",
        }),
        stage("b", {
          here: true,
          active: "Active · Needs you",
          facts: { done: false, holder: ["Owner"], working: false },
          href: "/#stage-b",
        }),
        stage("c", {
          here: false,
          active: "Active · waiting for Owner",
          facts: { done: false, holder: ["Owner"], working: false },
          href: "/#stage-c",
        }),
        stage("d", { here: false, active: "Active · kickoff-writer writing", href: "/#stage-d" }),
      ],
      [setRow("a", { working: null }), setRow("b", { working: null }), setRow("c", { working: null }), setRow("d")],
      { stageBoxes: [boxOf("a", "Kickoff"), boxOf("b", "Brief"), boxOf("c", "Stories"), boxOf("d", "Explore")] },
    );
  const cardAt = (el: HTMLElement, setId: string) =>
    el.querySelector<HTMLElement>(`.p-stage-card:has(a[href="/#stage-${setId}"])`) as HTMLElement;
  const detailsTitles = (el: HTMLElement) => [...el.querySelectorAll(".p-current-title")].map((a) => a.textContent);

  beforeEach(() => history.replaceState(null, "", "/"));

  it("puts the Active pill on every open stage and none on a done one; no Current pill", async () => {
    const el = await render(parallel());
    const cards = [...el.querySelectorAll(".p-stage-card")];
    // The pill holds only "Active"; who it waits on follows it as plain text.
    expect(cards.map((c) => c.querySelector(".active-pill")?.textContent ?? null)).toEqual([
      null,
      "Active",
      "Active",
      "Active",
    ]);
    expect(cards.map((c) => c.querySelector(".active-who")?.textContent ?? null)).toEqual([
      null,
      "Needs you",
      "waiting for Owner",
      "kickoff-writer writing",
    ]);
    expect(el.querySelector(".here-pill")).toBeNull();
    expect(el.textContent).not.toContain("Current");
  });

  it("opens the here stage's details by default, and the clicked stage's on a click, with its address", async () => {
    const el = await render(parallel());
    expect(el.querySelector(".p-current h2")?.textContent).toBe("Stage · Stage b");
    expect(detailsTitles(el)).toEqual(["Brief v1"]);
    expect(cardAt(el, "b").classList.contains("selected")).toBe(true);

    cardAt(el, "c").querySelector<HTMLElement>(".stage-name")?.click();
    expect(location.hash).toBe("#stage-c");
    expect(detailsTitles(el)).toEqual(["Stories v1"]);
    expect(cardAt(el, "c").classList.contains("selected")).toBe(true);
    expect(cardAt(el, "b").classList.contains("selected")).toBe(false);
    expect(cardAt(el, "c").querySelector("a.stage-name")?.getAttribute("aria-current")).toBe("true");

    // Anywhere on the card does the same; a finished stage opens too.
    cardAt(el, "a").click();
    expect(location.hash).toBe("#stage-a");
    expect(detailsTitles(el)).toEqual(["Kickoff v1"]);
  });

  it("an address naming a stage opens that stage's details on arrival", async () => {
    history.replaceState(null, "", "/#stage-d");
    const el = await render(parallel());
    expect(detailsTitles(el)).toEqual(["Explore v1"]);
    expect(cardAt(el, "d").classList.contains("selected")).toBe(true);
  });

  it("a selected stage with nothing you can open says so", async () => {
    history.replaceState(null, "", "/#stage-c");
    const v = parallel();
    if (v.project) v.project.stageBoxes = [boxOf("b", "Brief")];
    const el = await render(v);
    expect(el.querySelector(".p-current h2")?.textContent).toBe("Stage · Stage c");
    expect(el.querySelector(".p-current p")?.textContent).toBe("Nothing in this stage you can open yet.");
  });
});
