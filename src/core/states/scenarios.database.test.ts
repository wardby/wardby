/**
 * The state scenarios (docs/private/restart-from-main/spec.md §12–13 and plan.md step 1), against real PostgreSQL.
 * Each scenario is a sequence of real events with the real gaps between them; after every event each surface is read
 * and checked against the agreed words, the three facts and the actions offered (spec.test-support.ts). Each step also
 * checks that the app allows its event. Checks that fail today are listed in known-gaps.test-support.ts and run as
 * expected failures.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { KNOWN_GAPS } from "./known-gaps.test-support.js";
import { expected, type StageContext, type StateCode } from "./spec.test-support.js";
import { observe, type Observed } from "./surfaces.test-support.js";
import { World, type Stage } from "./world.test-support.js";

type Reviewer = "lee" | "priya";

interface Expectation {
  stage: string;
  code: StateCode;
  context: (w: World) => Omit<StageContext, "stage" | "owner" | "writer" | "router">;
  /** The reviewer whose actions are checked (default Priya). */
  reviewer?: Reviewer;
  /**
   * "strip": a stage with no set or document (a children stage), on the Projects strip and get_project only; its
   * document page, Work card and list_work checks do not apply.
   */
  surfaces?: "strip";
}

interface Step {
  name: string;
  act: (w: World, stages: Map<string, Stage>) => Promise<void>;
  expect: Expectation[];
  /** The error code the app refuses this step's event with; absent: the app allows it. */
  refused?: string;
}

interface Scenario {
  name: string;
  steps: Step[];
}

const fresh = () => ({ version: 1, waitingFor: [], approved: 0, total: 0 });
const awaiting = (w: World, names: Reviewer[], approved: number) => ({
  version: 1,
  waitingFor: names.map((n) => w[n].name),
  approved,
  total: 2,
});
const stage = (s: Map<string, Stage>, label: string): Stage => {
  const found = s.get(label);
  if (!found) throw new Error(`no stage ${label} yet`);
  return found;
};

const WRITE_DIRECTIONS: Step = {
  name: "the writer starts Directions",
  act: async (w, s) => void s.set("Directions", await w.startFirstStage("Directions")),
  expect: [{ stage: "Directions", code: "being_written", context: fresh }],
};

const ASK_LEE_AND_PRIYA: Step = {
  name: "the writer asks Lee and Priya",
  act: (w, s) => w.submit(stage(s, "Directions"), [w.lee, w.priya]),
  expect: [{ stage: "Directions", code: "in_review", context: (w) => awaiting(w, ["lee", "priya"], 0) }],
};

const SMOOTH: Scenario = {
  name: "smooth",
  steps: [
    WRITE_DIRECTIONS,
    ASK_LEE_AND_PRIYA,
    {
      name: "Lee approves",
      act: (w, s) => w.approve(stage(s, "Directions"), w.lee),
      expect: [{ stage: "Directions", code: "in_review", context: (w) => awaiting(w, ["priya"], 1) }],
    },
    {
      name: "Priya approves",
      act: (w, s) => w.approve(stage(s, "Directions"), w.priya),
      expect: [{ stage: "Directions", code: "approved", context: (w) => awaiting(w, [], 2) }],
    },
    {
      name: "the router starts",
      act: (w, s) => w.routerStarts(stage(s, "Directions")),
      expect: [{ stage: "Directions", code: "approved", context: (w) => awaiting(w, [], 2) }],
    },
    {
      name: "the router starts the Critique",
      act: async (w, s) => void s.set("Critique", await w.routerStartsNext("Critique")),
      expect: [
        { stage: "Directions", code: "moved_on", context: (w) => ({ ...awaiting(w, [], 2), next: "Critique" }) },
        { stage: "Critique", code: "being_written", context: fresh },
      ],
    },
    {
      name: "the router's run ends",
      act: (w) => w.routerEnds(),
      expect: [
        { stage: "Directions", code: "moved_on", context: (w) => ({ ...awaiting(w, [], 2), next: "Critique" }) },
        { stage: "Critique", code: "being_written", context: fresh },
      ],
    },
  ],
};

/**
 * After the smooth path, Priya changes her mind on the approved Directions while the Critique is being written: the
 * Critique is told (the Update marker) until Dana says it is not needed; the Directions' revision (a change to what the
 * Critique works from) tells it again.
 */
const CHANGE_OF_MIND: Scenario = {
  name: "change of mind",
  steps: [
    ...SMOOTH.steps,
    {
      name: "Priya changes her mind",
      act: (w, s) => w.requestChanges(stage(s, "Directions"), w.priya),
      expect: [
        {
          stage: "Directions",
          code: "changes_asked",
          context: (w) => ({ ...awaiting(w, [], 1), askedBy: w.priya.name }),
        },
        { stage: "Critique", code: "being_written", context: () => ({ ...fresh(), update: "Directions" }) },
      ],
    },
    {
      name: "Dana says the update is not needed",
      act: (w, s) => w.notNeeded(stage(s, "Critique")),
      expect: [{ stage: "Critique", code: "being_written", context: fresh }],
    },
    {
      name: "the router's writer revises the Directions",
      act: (w, s) => w.revise(stage(s, "Directions")),
      expect: [{ stage: "Critique", code: "being_written", context: () => ({ ...fresh(), update: "Directions" }) }],
    },
  ],
};

/** After the smooth path, Dana reopens the approved Directions for review: the Critique is told. */
const REOPEN_EARLIER: Scenario = {
  name: "reopen an earlier stage",
  steps: [
    ...SMOOTH.steps,
    {
      name: "Dana reopens the Directions",
      act: (w, s) => w.reopen(stage(s, "Directions")),
      expect: [{ stage: "Critique", code: "being_written", context: () => ({ ...fresh(), update: "Directions" }) }],
    },
  ],
};

const movedOn = (w: World, closed = false) => ({ ...awaiting(w, [], 2), next: "Critique", closed });

/**
 * The project finishes: the Critique is the last stage; once it is approved and the router's run after the approval
 * starts nothing more, it reads Approved · project done and the project is done. A late change of mind is refused
 * (project_closed). Dana reopens the project: the Critique is the router's again, and the sweep does not finish it
 * again until the router has run since.
 */
const LAST_STAGE: Scenario = {
  name: "last stage done",
  steps: [
    ...SMOOTH.steps,
    {
      name: "the Critique's writer asks Lee and Priya",
      act: (w, s) => w.submit(stage(s, "Critique"), [w.lee, w.priya]),
      expect: [{ stage: "Critique", code: "in_review", context: (w) => awaiting(w, ["lee", "priya"], 0) }],
    },
    {
      name: "Lee and Priya approve the Critique",
      act: async (w, s) => {
        await w.approve(stage(s, "Critique"), w.lee);
        await w.approve(stage(s, "Critique"), w.priya);
      },
      expect: [{ stage: "Critique", code: "approved", context: (w) => awaiting(w, [], 2) }],
    },
    {
      name: "the router starts nothing more and its run ends",
      act: (w) => w.routerEnds(),
      expect: [
        { stage: "Critique", code: "last_stage_done", context: (w) => ({ ...awaiting(w, [], 2), closed: true }) },
        { stage: "Directions", code: "moved_on", context: (w) => movedOn(w, true) },
      ],
    },
    {
      name: "Priya changes her mind on the Critique",
      act: (w, s) => w.requestChanges(stage(s, "Critique"), w.priya),
      refused: "project_closed",
      expect: [
        { stage: "Critique", code: "last_stage_done", context: (w) => ({ ...awaiting(w, [], 2), closed: true }) },
      ],
    },
    {
      name: "Dana reopens the project",
      act: (w) => w.reopenProject(),
      expect: [
        { stage: "Critique", code: "approved", context: (w) => awaiting(w, [], 2) },
        { stage: "Directions", code: "moved_on", context: (w) => movedOn(w) },
      ],
    },
    {
      name: "the scheduler leader's sweep runs again",
      act: (w) => w.routerEnds(),
      expect: [{ stage: "Critique", code: "approved", context: (w) => awaiting(w, [], 2) }],
    },
  ],
};

/** A document in no set, handed to its writer's router at its first review action: it is a stage of a project. */
const WRITE_BRIEF: Step = {
  name: "the brief writer writes a brief in no set",
  act: async (w, s) => void s.set("Brief", await w.writeLoneDocument("Brief")),
  expect: [],
};
const ASK_ON_BRIEF: Step = {
  name: "the brief writer asks Lee and Priya",
  act: (w, s) => w.submit(stage(s, "Brief"), [w.lee, w.priya]),
  expect: [{ stage: "Brief", code: "in_review", context: (w) => awaiting(w, ["lee", "priya"], 0) }],
};

const LONE_APPROVED: Scenario = {
  name: "a document in no set is approved",
  steps: [
    WRITE_BRIEF,
    ASK_ON_BRIEF,
    {
      name: "Lee and Priya approve the brief",
      act: async (w, s) => {
        await w.approve(stage(s, "Brief"), w.lee);
        await w.approve(stage(s, "Brief"), w.priya);
      },
      expect: [{ stage: "Brief", code: "approved", context: (w) => awaiting(w, [], 2) }],
    },
  ],
};

const LONE_PARKED: Scenario = {
  name: "a document in no set is parked",
  steps: [
    WRITE_BRIEF,
    ASK_ON_BRIEF,
    {
      name: "Dana parks the brief's project until Monday",
      act: (w) => w.park(PARK_UNTIL_LONE),
      expect: [
        {
          stage: "Brief",
          code: "in_review",
          context: (w) => ({
            ...awaiting(w, ["lee", "priya"], 0),
            parked: { by: w.owner.name, until: PARK_UNTIL_LONE },
          }),
        },
      ],
    },
  ],
};

const LONE_STOPPED: Scenario = {
  name: "a document in no set is stopped",
  steps: [
    WRITE_BRIEF,
    ASK_ON_BRIEF,
    {
      name: "Dana stops the brief's project",
      act: (w, s) => w.stop(stage(s, "Brief"), "Not now"),
      expect: [
        {
          stage: "Brief",
          code: "ended",
          context: (w) => ({ ...awaiting(w, [], 0), ended: { by: w.owner.name, kind: "stopped", reason: "Not now" } }),
        },
      ],
    },
  ],
};

/** An options stage: the overview is reviewed, then the owner picks one of three directions. */
const CHOOSE: Scenario = {
  name: "choose an option",
  steps: [
    {
      name: "the writer writes Directions with options A, B and C",
      act: async (w, s) => void s.set("Directions", await w.startOptionsStage("Directions", ["a", "b", "c"])),
      expect: [{ stage: "Directions", code: "being_written", context: fresh }],
    },
    ASK_LEE_AND_PRIYA,
    {
      name: "Lee and Priya approve the overview",
      act: async (w, s) => {
        await w.approve(stage(s, "Directions"), w.lee);
        await w.approve(stage(s, "Directions"), w.priya);
      },
      expect: [{ stage: "Directions", code: "choosing", context: (w) => ({ ...awaiting(w, [], 2), options: 3 }) }],
    },
    {
      name: "Dana chooses B",
      act: (w, s) => w.choose(stage(s, "Directions"), "b"),
      expect: [{ stage: "Directions", code: "approved", context: (w) => awaiting(w, [], 2) }],
    },
    {
      name: "the router starts",
      act: (w, s) => w.routerStarts(stage(s, "Directions")),
      expect: [{ stage: "Directions", code: "approved", context: (w) => awaiting(w, [], 2) }],
    },
  ],
};

const STOP: Scenario = {
  name: "stop",
  steps: [
    WRITE_DIRECTIONS,
    ASK_LEE_AND_PRIYA,
    {
      name: "Dana stops it",
      act: (w, s) => w.stop(stage(s, "Directions"), "Out of scope"),
      expect: [
        {
          stage: "Directions",
          code: "ended",
          context: (w) => ({
            ...awaiting(w, [], 0),
            ended: { by: w.owner.name, kind: "stopped", reason: "Out of scope" },
          }),
        },
      ],
    },
  ],
};

const MARK_DONE: Scenario = {
  name: "mark project done",
  steps: [
    WRITE_DIRECTIONS,
    ASK_LEE_AND_PRIYA,
    {
      name: "Dana marks the project done",
      act: (w) => w.markProjectDone(),
      expect: [
        {
          stage: "Directions",
          code: "ended",
          context: (w) => ({ ...awaiting(w, [], 0), ended: { by: w.owner.name, kind: "marked_done", reason: null } }),
        },
      ],
    },
  ],
};

/** Parking keeps the stage's state and adds the Parked marker: out of everyone's Waiting for me until its date. */
const PARK_UNTIL = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
const PARK_UNTIL_LONE = PARK_UNTIL;
const PARK: Scenario = {
  name: "park",
  steps: [
    WRITE_DIRECTIONS,
    ASK_LEE_AND_PRIYA,
    {
      name: "Dana parks the project until Monday",
      act: (w) => w.park(PARK_UNTIL),
      expect: [
        {
          stage: "Directions",
          code: "in_review",
          context: (w) => ({ ...awaiting(w, ["lee", "priya"], 0), parked: { by: w.owner.name, until: PARK_UNTIL } }),
        },
      ],
    },
  ],
};

/**
 * Starting at a later stage of the router's stage list: nothing exists before the hand-off; the router's first set
 * becomes the Critique stage, whatever it is called. (Directions before it reads Not run on the strip: a stage with no
 * set, checked in work/projects.database.test.ts.)
 */
const START_AT: Scenario = {
  name: "start at a later stage",
  steps: [
    { name: "Dana hands a set to the router to start at the Critique", act: (w) => w.startAt("Critique"), expect: [] },
    {
      name: "the router's writer starts the first set",
      act: async (w, s) => void s.set("Critique", await w.routerWritesFirst("Review of the checkout")),
      expect: [{ stage: "Critique", code: "being_written", context: fresh }],
    },
  ],
};

/**
 * A loop that waits for its tickets (spec sections 4 and 6): the router's list ends with an optional children stage.
 * Once the Plan is approved and its tickets get projects of their own (each finds the Plan's project as its parent
 * from the ticket's created_ticket link), the children stage is added and waits until both child projects are done
 * or ended; then it reads approved.
 */
const children = (done: number, total: number) => () => ({ ...fresh(), children: { done, total } });
const CHILDREN: Scenario = {
  name: "wait for child projects",
  steps: [
    {
      name: "the writer starts the Plan",
      act: async (w, s) => {
        await w.startAt("Plan");
        s.set("Plan", await w.routerWritesFirst("Plan"));
      },
      expect: [{ stage: "Plan", code: "being_written", context: fresh }],
    },
    {
      name: "the writer asks Lee and Priya",
      act: (w, s) => w.submit(stage(s, "Plan"), [w.lee, w.priya]),
      expect: [{ stage: "Plan", code: "in_review", context: (w) => awaiting(w, ["lee", "priya"], 0) }],
    },
    {
      name: "Lee and Priya approve the Plan",
      act: async (w, s) => {
        await w.approve(stage(s, "Plan"), w.lee);
        await w.approve(stage(s, "Plan"), w.priya);
      },
      expect: [{ stage: "Plan", code: "approved", context: (w) => awaiting(w, [], 2) }],
    },
    {
      name: "two tickets the Plan created get projects of their own",
      act: async (w, s) => {
        await w.childProject(stage(s, "Plan"));
        await w.childProject(stage(s, "Plan"));
        s.set("Wait for tickets", await w.childrenStage("Wait for tickets"));
      },
      expect: [
        { stage: "Plan", code: "moved_on", context: (w) => ({ ...awaiting(w, [], 2), next: "Wait for tickets" }) },
        { stage: "Wait for tickets", code: "waiting_on_children", context: children(0, 2), surfaces: "strip" },
      ],
    },
    {
      name: "Dana marks the first ticket's project done",
      act: (w) => w.endChild(0, "mark_done"),
      expect: [{ stage: "Wait for tickets", code: "waiting_on_children", context: children(1, 2), surfaces: "strip" }],
    },
    {
      name: "Dana stops the second ticket's project",
      act: (w) => w.endChild(1, "stop"),
      expect: [{ stage: "Wait for tickets", code: "approved", context: fresh, surfaces: "strip" }],
    },
  ],
};

const SCENARIOS: Scenario[] = [
  SMOOTH,
  CHANGE_OF_MIND,
  REOPEN_EARLIER,
  LAST_STAGE,
  CHOOSE,
  STOP,
  MARK_DONE,
  PARK,
  START_AT,
  CHILDREN,
  LONE_APPROVED,
  LONE_PARKED,
  LONE_STOPPED,
];

type Want = ReturnType<typeof expected>;

/** Each check compares one observed value with the agreed one. */
const CHECKS: { name: string; pick: (o: Observed) => unknown; want: (e: Want) => unknown }[] = [
  { name: "page.headline", pick: (o) => o.page.headline, want: (e) => e.page.headline },
  { name: "page.line", pick: (o) => o.page.line, want: (e) => e.page.line },
  { name: "page.done", pick: (o) => o.page.facts.done, want: (e) => e.facts.done },
  { name: "page.holder", pick: (o) => o.page.facts.holder, want: (e) => e.facts.holder },
  { name: "page.working", pick: (o) => o.page.facts.working, want: (e) => e.facts.working },
  { name: "page.actions.owner", pick: (o) => o.actions.owner, want: (e) => e.actions.owner },
  { name: "page.actions.reviewer", pick: (o) => o.actions.reviewer, want: (e) => e.actions.reviewer },
  { name: "work.words", pick: (o) => o.work.words, want: (e) => e.work },
  { name: "work.done", pick: (o) => o.work.facts.done, want: (e) => e.facts.done },
  { name: "work.holder", pick: (o) => o.work.facts.holder, want: (e) => e.facts.holder },
  { name: "work.working", pick: (o) => o.work.facts.working, want: (e) => e.facts.working },
  { name: "projects.words", pick: (o) => o.projects.words, want: (e) => e.projects },
  { name: "projects.done", pick: (o) => o.projects.facts.done, want: (e) => e.facts.done },
  { name: "projects.holder", pick: (o) => o.projects.facts.holder, want: (e) => e.facts.holder },
  { name: "projects.working", pick: (o) => o.projects.facts.working, want: (e) => e.facts.working },
  { name: "mcp.code", pick: (o) => o.mcp.code, want: (e) => e.code },
  { name: "mcp.done", pick: (o) => o.mcp.facts.done, want: (e) => e.facts.done },
  { name: "mcp.holder", pick: (o) => o.mcp.facts.holder, want: (e) => e.facts.holder },
  { name: "mcp.working", pick: (o) => o.mcp.facts.working, want: (e) => e.facts.working },
];

/** The checks a stage with no set has: its strip chip and get_project's code, each with the three facts. */
const STRIP_CHECKS = new Set(CHECKS.filter((c) => /^(projects|mcp)\./.test(c.name)).map((c) => c.name));

describe.skipIf(!process.env.DATABASE_URL)("state scenarios (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();

  for (const scenario of SCENARIOS) {
    describe(scenario.name, () => {
      const world = new World(db);
      const stages = new Map<string, Stage>();
      /** Per step, per expected stage: what the surfaces showed and what was agreed. */
      const seen: { observed: Observed; want: Want }[][] = [];
      /** Per step: the error its event raised, when the app refused it. Later steps still run and are read. */
      const refused: (string | undefined)[] = [];

      beforeAll(async () => {
        await world.setUp({ routing: true });
        for (const step of scenario.steps) {
          try {
            await step.act(world, stages);
            refused.push(undefined);
          } catch (error) {
            refused.push(error instanceof Error ? error.message : String(error));
          }
          const row = [];
          for (const e of step.expect) {
            const context: StageContext = {
              stage: e.stage,
              owner: world.owner.name,
              writer: world.writer,
              router: world.router,
              ...e.context(world),
            };
            const observed = await observe(db, stage(stages, e.stage), world.owner, world[e.reviewer ?? "priya"]);
            row.push({ observed, want: expected(e.code, context) });
          }
          seen.push(row);
        }
      }, 120_000);

      afterAll(async () => {
        await world.tearDown();
      }, 60_000);

      scenario.steps.forEach((step, i) => {
        const actKey = step.refused
          ? `${scenario.name} › ${step.name} › the app refuses it (${step.refused})`
          : `${scenario.name} › ${step.name} › the app allows it`;
        (KNOWN_GAPS.has(actKey) ? it.fails : it)(actKey, () => {
          expect(refused[i]).toBe(step.refused);
        });
        step.expect.forEach((e, j) => {
          for (const check of CHECKS) {
            if (e.surfaces === "strip" && !STRIP_CHECKS.has(check.name)) continue;
            const key = `${scenario.name} › ${step.name} › ${e.stage} › ${check.name}`;
            (KNOWN_GAPS.has(key) ? it.fails : it)(key, () => {
              const { observed, want } = seen[i][j];
              expect(check.pick(observed)).toEqual(check.want(want));
            });
          }
        });
      });
    });
  }

  afterAll(async () => {
    await db.$disconnect();
  });
});
