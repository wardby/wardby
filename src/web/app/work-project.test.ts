// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { WORK_STATE_CONTROL_LINES } from "../../core/work/work-state-wording.js";
import type { ProjectDetailView, WorkApi, WorkRowView } from "./work-api.js";
import { defaultOpen, needsYouItems, withoutTitleLine, WorkProject } from "./work-project.js";

const nav = { go: () => undefined, refresh: () => undefined, now: () => Date.parse("2026-11-29T12:00:00Z") };

const project = (over: Partial<ProjectDetailView> = {}): ProjectDetailView => ({
  id: "w1",
  name: "Lead-to-cash",
  issue: { provider: "jira", key: "PROJ-1", title: "Lead", url: null },
  strip: { stages: [], children: [], done: false, here: null },
  waitingOn: "",
  updatedAt: "2026-11-29T11:00:00Z",
  href: "/d/?issue=jira:PROJ-1",
  block: null,
  pinned: [],
  status: [],
  park: { workItemId: "w1", state: null, reason: null, canChange: true },
  sets: [],
  children: [],
  ...over,
});

async function draw(p: ProjectDetailView, api: Partial<Record<keyof WorkApi, unknown>> = {}) {
  document.body.replaceChildren();
  const view = new WorkProject(
    { project: () => Promise.resolve(p), ...api } as unknown as WorkApi,
    nav,
    () => undefined,
  );
  document.body.append(view.el);
  await view.show({ issue: "jira:PROJ-1" });
  return view.el;
}

describe("the project page's Status and Pinned sections", () => {
  it("puts Status first, then Pinned, then the strip, each excerpt as text", async () => {
    const evil = "<img src=x onerror=alert(1)>";
    const el = await draw(
      project({
        status: [
          {
            documentId: "st1",
            kind: "document",
            title: "Loop status",
            excerpt: `# Round 3\n\nAll **green** ${evil}`,
            truncated: true,
            by: "router",
            version: 4,
            updatedAt: "2026-11-29T09:00:00Z",
            pagePath: "/d/st1",
          },
        ],
        pinned: [
          {
            documentId: "p1",
            kind: "document",
            title: "Chosen proposal",
            state: "finished",
            label: "QA: Pass",
            pinnedBy: "router",
            note: evil,
            pagePath: "/d/p1",
          },
        ],
      }),
    );
    const order = [...el.querySelectorAll("h2")].map((x) => x.textContent);
    expect(order.slice(0, 3)).toEqual(["Status", "Pinned", "Work"]);
    const excerpt = el.querySelector(".status-excerpt")!.textContent;
    expect(excerpt).toContain("Round 3");
    expect(excerpt).toContain("All green");
    expect(excerpt.endsWith("…")).toBe(true);
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector(".status-meta")?.textContent).toBe("router · v4 · updated 3h · Open");
    expect(el.querySelector(".status-open")?.getAttribute("href")).toBe("/d/st1");
    const pin = el.querySelector(".pin-row")!;
    expect(pin.textContent).toContain("Finished by author · QA: Pass");
    expect(pin.textContent).toContain("pinned by router");
    expect(pin.querySelector(".pin-note")?.textContent).toBe(evil);
  });

  it("draws no Status or Pinned section when there are none", async () => {
    const el = await draw(project());
    expect([...el.querySelectorAll("h2")].map((x) => x.textContent)).toEqual(["Work"]);
  });

  it("Unpin is the rows' pin toggle at the entry's right end; it posts the pin off and focus moves on", async () => {
    const pinned = (id: string) => ({
      documentId: id,
      kind: "document" as const,
      title: `T ${id}`,
      state: "draft" as const,
      label: null,
      pinnedBy: "Sam",
      note: null,
      pagePath: `/d/${id}`,
    });
    let current = project({ pinned: [pinned("p1"), pinned("p2")] });
    const pin = vi.fn().mockResolvedValue({});
    document.body.replaceChildren();
    const view = new WorkProject(
      { project: () => Promise.resolve(current), pin } as unknown as WorkApi,
      nav,
      () => undefined,
    );
    document.body.append(view.el);
    await view.show({ issue: "jira:PROJ-1" });
    const el = view.el;
    const row = el.querySelector(".pin-row")!;
    // No static pin glyph before the title: the kind icon leads; the toggle is the entry's last control.
    expect(row.firstElementChild?.tagName).toBe("A");
    const toggle = el.querySelector<HTMLButtonElement>('[data-focus-key="unpin:p1"]')!;
    expect(row.lastElementChild).toBe(toggle);
    expect(toggle.classList.contains("w-icon-btn")).toBe(true);
    expect(toggle.classList.contains("w-pin")).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("Unpin");
    expect(toggle.getAttribute("title")).toBe("Unpin");
    expect(toggle.querySelector("svg")?.getAttribute("fill")).toBe("currentColor");
    expect(el.querySelector(".pin-row button.link")).toBeNull();

    toggle.focus();
    toggle.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(pin).toHaveBeenCalledWith("p1", "w1", false);
    // The refetch drops it: focus moves to the next entry's toggle.
    current = project({ pinned: [pinned("p2")] });
    await view.refresh();
    expect((document.activeElement as HTMLElement).dataset.focusKey).toBe("unpin:p2");
    // The last one: focus goes to the Pinned heading, which stays.
    el.querySelector<HTMLButtonElement>('[data-focus-key="unpin:p2"]')!.click();
    await new Promise((r) => setTimeout(r, 0));
    current = project({ pinned: [] });
    await view.refresh();
    expect((document.activeElement as HTMLElement).dataset.focusKey).toBe("pinned-heading");
    expect(document.activeElement?.textContent).toBe("Pinned");
  });

  it("shows the issue's Parked mark with its reason, and Unpark", async () => {
    const workState = vi.fn().mockResolvedValue({ ok: true });
    const el = await draw(
      project({ park: { workItemId: "w1", state: "parked", reason: "Waiting on legal", canChange: true } }),
      { workState },
    );
    expect(el.querySelector(".w-flag-parked")?.textContent).toBe("Parked: Waiting on legal");
    const unpark = el.querySelector<HTMLButtonElement>('[data-focus-key="issue-reopen"]')!;
    expect(unpark.textContent).toBe("Unpark");
    expect(unpark.className).toBe("pill neutral");
    unpark.click();
    expect(workState).toHaveBeenCalledWith({ workItemId: "w1" }, "open");
  });

  // Critic check G5: the Stop and Mark project done dialogs say a person can reopen it; the project page is where.
  it("ended work with no issue offers Reopen, which opens every stage of it", async () => {
    const workState = vi.fn().mockResolvedValue({ ok: true });
    const el = await draw(project({ issue: null, park: null, canReopen: true }), { workState });
    const reopen = el.querySelector<HTMLButtonElement>('[data-focus-key="chain-reopen"]')!;
    // Its scope in its words: the whole project, not one stage (#721 4f).
    expect(reopen.textContent).toBe("Reopen project");
    reopen.click();
    expect(workState).toHaveBeenCalledWith({ work: "w1" }, "open");
    const open = await draw(project({ issue: null, park: null }));
    expect(open.querySelector('[data-focus-key="chain-reopen"]')).toBeNull();
  });

  it("Mark project done is a whole pill at the head, not a faint text button (#721 4f)", async () => {
    const el = await draw(project({ issue: null, park: null, canComplete: true }));
    const btn = el.querySelector<HTMLButtonElement>('[data-focus-key="chain-mark-done"]')!;
    expect(btn.className).toBe("pill neutral w-mark-done");
    expect(btn.textContent).toBe("Mark project done");
  });

  it("an ended project says how it ended: Done only when every stage is done (#721 4f)", async () => {
    const stage = (label: string, mark: "done" | "stopped") => ({
      label,
      mark,
      sub: "",
      here: false,
      href: null,
      setId: label,
      working: null,
    });
    const line = async (marks: ("done" | "stopped")[]) =>
      (
        await draw(
          project({
            strip: { stages: marks.map((m, i) => stage(`S${i}`, m)), children: [], done: true, here: null },
          }),
        )
      ).querySelector(".p-strip .p-ended, .p-strip .p-done")?.textContent;
    expect(await line(["done", "done"])).toBe("Done");
    expect(await line(["stopped", "stopped"])).toBe("Stopped");
    expect(await line(["done", "stopped", "stopped"])).toBe("Ended · 1 done, 2 stopped");
  });

  it("an ended project says who stopped it and why once, under its strip; its rows don't repeat it (#721 R15 1.8)", async () => {
    const stage = (label: string, mark: "done" | "stopped") => ({
      label,
      mark,
      sub: "",
      here: false,
      href: null,
      setId: label,
      working: null,
    });
    const el = await draw(
      project({
        issue: null,
        park: null,
        canReopen: true,
        strip: { stages: [stage("a", "done"), stage("b", "stopped")], children: [], done: true, here: null },
        sets: [
          setRow("a", "Directions"),
          setRow("b", "Critique", {
            workState: "stopped",
            workStateReason: "not needed now",
            workStateBy: "Frank Owner",
          }),
        ],
      }),
    );
    expect(el.querySelector(".p-strip .p-stopped")?.textContent).toBe("Stopped by Frank Owner: not needed now.");
    // The row's chip says Stopped; who and why are said once, under the strip (#721 D-R16-4).
    expect(el.querySelector(".w-flag-stopped")).toBeNull();
    expect(el.querySelector(".rows .w-decision")).toBeNull();
    // One reopen: the title row's Reopen project, none on the stage row.
    expect(el.querySelector('[data-focus-key="chain-reopen"]')?.textContent).toBe("Reopen project");
    expect([...el.querySelectorAll(".rows button")].map((b) => b.textContent)).not.toContain("Reopen");
  });

  it("shows the issue's Park, Stop and Unpark only to someone who may use them (#721)", async () => {
    const open = await draw(project({ park: { workItemId: "w1", state: null, reason: null, canChange: false } }));
    expect(open.querySelector('[data-focus-key^="issue-"]')).toBeNull();
    const parked = await draw(
      project({ park: { workItemId: "w1", state: "parked", reason: "Waiting on legal", canChange: false } }),
    );
    // The mark and its reason stay for every reader; the button does not.
    expect(parked.querySelector(".w-flag-parked")?.textContent).toBe("Parked: Waiting on legal");
    expect(parked.querySelector('[data-focus-key="issue-reopen"]')).toBeNull();
    const writer = await draw(project({}));
    expect(writer.querySelector('[data-focus-key="issue-park"]')).not.toBeNull();
    // One short line under each, so Park and Stop read as different (#721 D3).
    expect([...writer.querySelectorAll(".w-control-note")].map((n) => n.textContent)).toEqual([
      WORK_STATE_CONTROL_LINES.parked,
      WORK_STATE_CONTROL_LINES.stopped,
    ]);
  });
});

type Doc = WorkRowView["documents"][number];
const docOf = (id: string, over: Partial<Doc> = {}): Doc => ({
  id,
  title: `Doc ${id}`,
  kind: "document",
  state: "approved",
  option: null,
  version: 1,
  label: null,
  superState: "closed",
  outcome: "accepted",
  statusPage: false,
  waitingDays: null,
  waitingSince: null,
  inputChanged: false,
  inputChangeCount: 0,
  pagePath: `/d/${id}`,
  canApprove: false,
  canOpenReview: false,
  canChoose: false,
  ...over,
});
const setRow = (id: string, title: string, over: Partial<WorkRowView> = {}): WorkRowView => ({
  id,
  kind: "set",
  title,
  issue: null,
  agentId: null,
  agentName: null,
  repository: null,
  state: {
    summary: "Done",
    tone: "approved",
    done: true,
    archived: false,
    progress: { approved: 1, total: 1 },
    closed: 1,
    superCounts: { working: 0, waiting: 0, closed: 1, archived: 0 },
  },
  waitingOn: "",
  updatedAt: "2026-11-29T11:00:00Z",
  approvedAt: null,
  documents: [docOf(`${id}-d`)],
  rejectedCount: 0,
  canArchive: false,
  canHold: true,
  archiveIds: [],
  working: null,
  ask: null,
  askedAt: null,
  spotChecks: [],
  workState: null,
  workStateReason: null,
  parkedWith: null,
  gate: false,
  gateTier: null,
  stage: null,
  waitingDays: null,
  waitingSince: null,
  waitingThresholdDays: null,
  overdue: false,
  inputChanged: false,
  inputChangeCount: 0,
  runFailed: null,
  canResume: false,
  ...over,
});

describe("the project page leads with what needs the viewer", () => {
  const sets = [
    setRow("design", "Design"),
    setRow("build", "Build", {
      ask: "review",
      documents: [
        docOf("vault", { title: "Vault API contract", state: "in_review", superState: "waiting" }),
        docOf("notes", {
          title: "Checkout UI build notes",
          state: "in_review",
          superState: "waiting",
          asksYou: true,
          canApprove: true,
          waitingDays: 9,
        }),
      ],
      runFailed: { runId: "r1", agentId: "a1", status: "failed" },
      canResume: true,
    }),
    setRow("qa", "QA"),
  ];
  const stages = [
    {
      label: "Design",
      mark: "done" as const,
      sub: "",
      here: false,
      href: "#stage-design",
      setId: "design",
      working: null,
    },
    {
      label: "Build",
      mark: "progress" as const,
      sub: "",
      here: false,
      href: "#stage-build",
      setId: "build",
      working: null,
    },
    { label: "QA", mark: "progress" as const, sub: "", here: true, href: "#stage-qa", setId: "qa", working: null },
  ];

  it("lists the viewer's items above Status, each linking to its set's row", async () => {
    const el = await draw(project({ sets, strip: { stages, children: [], done: false, here: "QA" } }));
    expect([...el.querySelectorAll("h2")].map((x) => x.textContent)[0]).toBe("Needs you");
    const links = [...el.querySelectorAll<HTMLAnchorElement>(".p-needs a")];
    expect(links.map((a) => a.textContent)).toEqual([
      "Review Checkout UI build notes (Build · 9 days)",
      "Run failed in Build → Resume stage",
    ]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["#stage-build", "#stage-build"]);
  });

  it("is hidden when nothing needs the viewer, and caps at five with and N more", async () => {
    expect((await draw(project({ sets: [setRow("design", "Design")] }))).querySelector(".p-needs")).toBeNull();
    const many = Array.from({ length: 7 }, (_, i) =>
      setRow(`s${i}`, `Stage ${i}`, { runFailed: { runId: `r${i}`, agentId: "a", status: "failed" }, canResume: true }),
    );
    const el = await draw(project({ sets: many }));
    expect(el.querySelectorAll(".p-needs a")).toHaveLength(5);
    expect(el.querySelector(".p-needs-more")?.textContent).toBe("and 2 more");
    expect(needsYouItems({ sets: many })).toHaveLength(7);
  });

  it("opens the sets with the viewer's work and the current stage; Done sets start closed", async () => {
    expect(defaultOpen({ sets, strip: { stages, children: [], done: false, here: "QA" } })).toEqual(["build", "qa"]);
    const el = await draw(project({ sets, strip: { stages, children: [], done: false, here: "QA" } }));
    const expanded = (id: string) =>
      el.querySelector(`[data-focus-key="row:${id}:toggle"]`)?.getAttribute("aria-expanded");
    expect([expanded("design"), expanded("build"), expanded("qa")]).toEqual(["false", "true", "true"]);
    // A stage link opens its set and scrolls to it.
    Element.prototype.scrollIntoView = vi.fn();
    el.querySelector<HTMLAnchorElement>('.strip a[href="#stage-design"]')!.click();
    expect(expanded("design")).toBe("true");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("reads Current on the strip, never You are here", async () => {
    const el = await draw(project({ sets, strip: { stages, children: [], done: false, here: "QA" } }));
    expect(el.querySelector(".here-pill")?.textContent).toBe("Current");
    expect(el.textContent).not.toContain("You are here");
  });

  it("the current stage's card says Current too, after its state chip, like the strip (#721 R16 P12)", async () => {
    const qa = setRow("qa", "QA", {
      state: { ...setRow("qa", "QA").state, summary: "In review", tone: "review", done: false },
    });
    const open = [setRow("design", "Design"), setRow("build", "Build"), qa];
    const pills = (el: HTMLElement) =>
      [...el.querySelectorAll(".rows .here-pill")].map((p) => [
        p.closest("li")?.id,
        p.textContent,
        p.previousElementSibling?.className.includes("w-state") ?? false,
      ]);
    const el = await draw(project({ sets: open, strip: { stages, children: [], done: false, here: "qa" } }));
    expect(pills(el)).toEqual([["stage-qa", "Current", true]]);
    // Parked or overdue, it is still the current stage.
    const parked = await draw(
      project({
        sets: [open[0], open[1], { ...qa, workState: "parked", overdue: true }],
        strip: { stages, children: [], done: false, here: "qa" },
      }),
    );
    expect(pills(parked)).toEqual([["stage-qa", "Current", false]].map(([id, t]) => [id, t, expect.any(Boolean)]));
    // An ended project (its title row's Reopen project) has no current stage, on the strip or on a card.
    const ended = await draw(
      project({
        issue: null,
        park: null,
        canReopen: true,
        sets: open,
        strip: { stages: stages.map((x) => ({ ...x, here: false })), children: [], done: true, here: null },
      }),
    );
    expect(ended.querySelectorAll(".here-pill")).toHaveLength(0);
    // A stopped stage is never Current, even if the strip still names it.
    const stopped = await draw(
      project({
        sets: [open[0], open[1], { ...qa, workState: "stopped" }],
        strip: { stages, children: [], done: false, here: "qa" },
      }),
    );
    expect(pills(stopped)).toEqual([]);
  });

  it("prints a status page's title once: the excerpt drops a first line that repeats it", () => {
    expect(withoutTitleLine("PAY-142 status\n\nBuild in progress", "PAY-142 status")).toBe("Build in progress");
    expect(withoutTitleLine("Round 3\nAll green", "Loop status")).toBe("Round 3\nAll green");
  });
});
