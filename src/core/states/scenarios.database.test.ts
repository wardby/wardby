/**
 * The state scenarios (docs/private/restart-from-main/spec.md §12 and plan.md step 1), against real PostgreSQL. Each
 * scenario is a sequence of real events with the real gaps between them; after every event each surface is read and
 * checked against the agreed words and the three facts (spec.test-support.ts). Checks that fail today are listed in
 * known-gaps.test-support.ts and run as expected failures.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { KNOWN_GAPS } from "./known-gaps.test-support.js";
import { expected, type StageContext, type StateCode } from "./spec.test-support.js";
import { observe, type Observed } from "./surfaces.test-support.js";
import { World, type Stage } from "./world.test-support.js";

interface Expectation {
  stage: string;
  code: StateCode;
  context: (w: World) => Omit<StageContext, "stage" | "writer" | "router">;
}

interface Step {
  name: string;
  act: (w: World, stages: Map<string, Stage>) => Promise<void>;
  expect: Expectation[];
}

interface Scenario {
  name: string;
  steps: Step[];
}

const awaiting = (w: World, names: ("lee" | "priya")[], approved: number) => ({
  version: 1,
  waitingFor: names.map((n) => w[n].name),
  approved,
  total: 2,
});

const SMOOTH: Scenario = {
  name: "smooth",
  steps: [
    {
      name: "the writer starts Directions",
      act: async (w, s) => void s.set("Directions", await w.startStage("Directions")),
      expect: [
        {
          stage: "Directions",
          code: "being_written",
          context: () => ({ version: 1, waitingFor: [], approved: 0, total: 0 }),
        },
      ],
    },
    {
      name: "the writer asks Lee and Priya",
      act: (w, s) => w.submit(s.get("Directions")!, [w.lee, w.priya]),
      expect: [{ stage: "Directions", code: "in_review", context: (w) => awaiting(w, ["lee", "priya"], 0) }],
    },
    {
      name: "Lee approves",
      act: (w, s) => w.approve(s.get("Directions")!, w.lee),
      expect: [{ stage: "Directions", code: "in_review", context: (w) => awaiting(w, ["priya"], 1) }],
    },
    {
      name: "Priya approves",
      act: (w, s) => w.approve(s.get("Directions")!, w.priya),
      expect: [{ stage: "Directions", code: "approved", context: (w) => awaiting(w, [], 2) }],
    },
    {
      name: "the router starts",
      act: (w, s) => w.routerStarts(s.get("Directions")!),
      expect: [{ stage: "Directions", code: "approved", context: (w) => awaiting(w, [], 2) }],
    },
    {
      name: "the router starts the Critique",
      act: async (w, s) => void s.set("Critique", await w.routerStartsNext("Critique")),
      expect: [
        { stage: "Directions", code: "moved_on", context: (w) => ({ ...awaiting(w, [], 2), next: "Critique" }) },
        {
          stage: "Critique",
          code: "being_written",
          context: () => ({ version: 1, waitingFor: [], approved: 0, total: 0 }),
        },
      ],
    },
    {
      name: "the router's run ends",
      act: (w) => w.routerEnds(),
      expect: [
        { stage: "Directions", code: "moved_on", context: (w) => ({ ...awaiting(w, [], 2), next: "Critique" }) },
        {
          stage: "Critique",
          code: "being_written",
          context: () => ({ version: 1, waitingFor: [], approved: 0, total: 0 }),
        },
      ],
    },
  ],
};

/** After the smooth path, Priya changes her mind on the approved Directions while the Critique is being written. */
const CHANGE_OF_MIND: Scenario = {
  name: "change of mind",
  steps: [
    ...SMOOTH.steps,
    {
      name: "Priya changes her mind",
      act: (w, s) => w.requestChanges(s.get("Directions")!, w.priya),
      expect: [
        {
          stage: "Directions",
          code: "changes_asked",
          context: (w) => ({ ...awaiting(w, [], 1), askedBy: w.priya.name }),
        },
        {
          stage: "Critique",
          code: "being_written",
          context: () => ({ version: 1, waitingFor: [], approved: 0, total: 0 }),
        },
      ],
    },
  ],
};

const SCENARIOS: Scenario[] = [SMOOTH, CHANGE_OF_MIND];

/** Each check compares one observed value with the agreed one. */
const CHECKS: { name: string; pick: (o: Observed) => unknown; want: (e: ReturnType<typeof expected>) => unknown }[] = [
  { name: "page.headline", pick: (o) => o.page.headline, want: (e) => e.page.headline },
  { name: "page.line", pick: (o) => o.page.line, want: (e) => e.page.line },
  { name: "page.done", pick: (o) => o.page.facts.done, want: (e) => e.facts.done },
  { name: "page.holder", pick: (o) => o.page.facts.holder, want: (e) => e.facts.holder },
  { name: "page.working", pick: (o) => o.page.facts.working, want: (e) => e.facts.working },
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

describe.skipIf(!process.env.DATABASE_URL)("state scenarios (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();

  for (const scenario of SCENARIOS) {
    describe(scenario.name, () => {
      const world = new World(db);
      const stages = new Map<string, Stage>();
      /** Per step, per expected stage: what the surfaces showed and what was agreed. */
      const seen: { observed: Observed; want: ReturnType<typeof expected> }[][] = [];
      /** Per step: the error its event raised, when the app refused it. Later steps still run and are read. */
      const refused: (string | undefined)[] = [];

      beforeAll(async () => {
        await world.setUp();
        for (const step of scenario.steps) {
          try {
            await step.act(world, stages);
            refused.push(undefined);
          } catch (error) {
            refused.push(error instanceof Error ? error.message : String(error));
          }
          const row = [];
          for (const e of step.expect) {
            const stage = stages.get(e.stage);
            if (!stage) throw new Error(`step "${step.name}" names unknown stage ${e.stage}`);
            const context: StageContext = {
              stage: e.stage,
              writer: world.writer,
              router: world.router,
              ...e.context(world),
            };
            row.push({ observed: await observe(db, stage, world.owner), want: expected(e.code, context) });
          }
          seen.push(row);
        }
      });

      afterAll(async () => {
        await world.tearDown();
      });

      scenario.steps.forEach((step, i) => {
        const actKey = `${scenario.name} › ${step.name} › the app allows it`;
        (KNOWN_GAPS.has(actKey) ? it.fails : it)(actKey, () => {
          expect(refused[i]).toBeUndefined();
        });
        step.expect.forEach((e, j) => {
          for (const check of CHECKS) {
            const key = `${scenario.name} › ${step.name} › ${e.stage} › ${check.name}`;
            const run = KNOWN_GAPS.has(key) ? it.fails : it;
            run(key, () => {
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
