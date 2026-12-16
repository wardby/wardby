/**
 * The state scenarios, against real PostgreSQL. docs/states.md is the source of truth (CLAUDE.md "State model"):
 * every expected word, fact and action is read from its tables (doc-expect.test-support.ts), and the coverage checks
 * at the end fail for any row of its tables, or arrow of its diagrams, that no scenario reaches. Each scenario is a
 * sequence of real events; after every event each surface is read and checked. Each step also checks that the app
 * allows its event. Checks that fail today are listed in known-gaps.test-support.ts, each with the plan task that
 * fixes it, and run as expected failures.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import {
  ACTIVE_TABLE,
  actionRowFor,
  DOC,
  expectFromDoc,
  type Expected,
  type StageContext,
} from "./doc-expect.test-support.js";
import { listArchived } from "../work/rows.js";
import { knownGap } from "./known-gaps.test-support.js";
import { observe, observeProject, underItsSet, type Observed, type ObservedProject } from "./surfaces.test-support.js";
import { World, type Stage } from "./world.test-support.js";

type Reviewer = "lee" | "priya";
type Context = Omit<StageContext, "stage" | "owner" | "writer" | "router">;

interface Expectation {
  stage: string;
  /** The row of docs/states.md's words table. */
  row: string;
  /** Rows of its markers table on this stage. */
  markers?: string[];
  context: (w: World) => Context;
  /** The reviewer whose actions are checked (default Priya). */
  reviewer?: Reviewer;
  /**
   * "strip": a stage with no set or document (a children stage, a stage not run), on the Projects strip and
   * get_project only; its document page, Work card and list_work checks do not apply. "page": a document the stage
   * does not count (an option, an archived one), on its own document page only.
   */
  surfaces?: "strip" | "page";
}

interface Step {
  name: string;
  act: (w: World, stages: Map<string, Stage>) => Promise<void>;
  expect: Expectation[];
  /** The project's row of docs/states.md's project states table, checked after this step. */
  project?: { row: "Open" | "Parked" | "Done" | "Ended" };
  /**
   * A line the router's task carries when this step's events start it, and no other task of the scenario carries.
   */
  told?: string | ((w: World) => string);
  /** A line no router task this step's events start carries. */
  notTold?: string;
  /** The error code the app refuses this step's event with; absent: the app allows it. */
  refused?: string;
  /**
   * Rows of docs/states.md's rule tables this step shows, as "<table> › <first cell>": the step's own checks prove
   * them (its words, facts, actions or refusal).
   */
  covers?: string[];
}

interface Scenario {
  name: string;
  steps: Step[];
}

const fresh = (): Context => ({ version: 1, waitingFor: [], approved: 0, total: 0 });
const awaiting = (w: World, names: Reviewer[], approved: number): Context => ({
  version: 1,
  waitingFor: names.map((n) => w[n].name),
  approved,
  total: 2,
});
/** A row of the Being revised label table, by who asked and the open threads ("Priya · 3"). */
const revisedKey = (r: { name: string; cells: Record<string, string> }) =>
  `${r.name} · ${r.cells["Open comment threads"]}`;
const stage = (s: Map<string, Stage>, label: string): Stage => {
  const found = s.get(label);
  if (!found) throw new Error(`no stage ${label} yet`);
  return found;
};
const PROJECT_DONE = { project: "Project done, ended" as const };
const ended = (w: World, reason: string | null) => ({ ...PROJECT_DONE, ended: { by: w.owner.name, reason } });

const UPDATE_CAUSES = "What puts the Update marker on later stages (it is the one mechanism for all of these)";

const WRITE_DIRECTIONS: Step = {
  name: "the writer starts Directions",
  act: async (w, s) => void s.set("Directions", await w.startFirstStage("Directions")),
  expect: [{ stage: "Directions", row: "Being written", context: fresh }],
  covers: ["Document rules › Being written or Being revised, with a live run", "How a stage gets its state › 8"],
};

const ASK_LEE_AND_PRIYA: Step = {
  name: "the writer asks Lee and Priya",
  act: (w, s) => w.submit(stage(s, "Directions"), [w.lee, w.priya]),
  expect: [{ stage: "Directions", row: "In review", context: (w) => awaiting(w, ["lee", "priya"], 0) }],
  covers: ["Document states › In review"],
};

const SMOOTH: Scenario = {
  name: "smooth",
  steps: [
    WRITE_DIRECTIONS,
    ASK_LEE_AND_PRIYA,
    {
      name: "Lee approves",
      act: (w, s) => w.approve(stage(s, "Directions"), w.lee),
      expect: [{ stage: "Directions", row: "In review", context: (w) => awaiting(w, ["priya"], 1) }],
    },
    {
      name: "Priya approves",
      act: (w, s) => w.approve(stage(s, "Directions"), w.priya),
      expect: [{ stage: "Directions", row: "Approved", context: (w) => awaiting(w, [], 2) }],
    },
    {
      name: "the router starts",
      act: (w, s) => w.routerStarts(stage(s, "Directions")),
      expect: [{ stage: "Directions", row: "Approved", context: (w) => awaiting(w, [], 2) }],
      project: { row: "Open" },
    },
    {
      name: "the router starts the Critique",
      act: async (w, s) => void s.set("Critique", await w.routerStartsNext("Critique")),
      expect: [
        { stage: "Directions", row: "Moved on", context: (w) => ({ ...awaiting(w, [], 2), next: "Critique" }) },
        { stage: "Critique", row: "Being written", context: fresh },
      ],
    },
    {
      name: "the router's run ends",
      act: (w) => w.routerEnds(),
      expect: [
        { stage: "Directions", row: "Moved on", context: (w) => ({ ...awaiting(w, [], 2), next: "Critique" }) },
        { stage: "Critique", row: "Being written", context: fresh },
      ],
    },
  ],
};

/**
 * After the smooth path, Priya changes her mind on the approved Directions while the Critique is being written: the
 * Critique gets the Update marker until Dana says it is not needed; the Directions' revision tells it again.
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
          row: "Changes asked",
          context: (w) => ({ ...awaiting(w, [], 1), askers: [w.priya.name], role: "asker" }),
        },
        {
          stage: "Critique",
          row: "Being written",
          markers: ["Update incoming"],
          context: () => ({ ...fresh(), update: { from: "Directions", version: 1 } }),
        },
      ],
      covers: [
        "Document rules › a reviewer changes their mind on an approved document",
        "How a stage gets its state › 3",
        "Markers › Update",
        "The Update marker, step by step › 1",
        "The Update marker, step by step › 2",
        `${UPDATE_CAUSES} › a change of mind`,
      ],
    },
    {
      name: "Dana says the update is not needed",
      act: (w, s) => w.notNeeded(stage(s, "Critique")),
      expect: [{ stage: "Critique", row: "Being written", context: fresh }],
      covers: ["The Update marker, step by step › any time before step 3"],
    },
    {
      name: "the router's writer revises the Directions",
      act: (w, s) => w.revise(stage(s, "Directions")),
      expect: [
        {
          stage: "Critique",
          row: "Being written",
          markers: ["Update incoming"],
          context: () => ({ ...fresh(), update: { from: "Directions", version: 2 } }),
        },
      ],
    },
    {
      name: "Lee and Priya approve the Directions v2",
      act: async (w, s) => {
        await w.approve(stage(s, "Directions"), w.lee);
        await w.approve(stage(s, "Directions"), w.priya);
      },
      told: "Update the Critique from Directions v2",
      covers: ["The Update marker, step by step › 3"],
      expect: [
        {
          stage: "Critique",
          row: "Being written",
          markers: ["Update incoming"],
          context: () => ({ ...fresh(), update: { from: "Directions", version: 2 } }),
        },
      ],
    },
    {
      name: "the router starts an agent on the Critique",
      act: async (w, s) => {
        await w.routerStarts(stage(s, "Directions"));
        await w.routerUpdates(stage(s, "Critique"));
      },
      expect: [
        {
          stage: "Critique",
          row: "Being written",
          markers: ["Being updated"],
          context: () => ({ ...fresh(), update: { from: "Directions", version: 2 } }),
        },
      ],
      covers: ["Markers › Being updated"],
    },
    {
      name: "the Critique's agent finishes the update",
      act: (w, s) => w.updateDone(stage(s, "Critique")),
      // The update is its next version (v2).
      expect: [{ stage: "Critique", row: "Being revised, no live run", context: () => ({ ...fresh(), version: 2 }) }],
      covers: ["The Update marker, step by step › 4"],
    },
  ],
};

/**
 * The Critique is already in review when the Directions changes: once the router starts an agent on it, the agent
 * has it and is working (docs/states.md markers, Being updated), whatever the Critique's own state.
 */
const UPDATE_IN_REVIEW: Scenario = {
  name: "update while in review",
  steps: [
    ...SMOOTH.steps,
    {
      name: "the Critique's writer sends it to Lee and Priya",
      act: (w, s) => w.submit(stage(s, "Critique"), [w.lee, w.priya]),
      expect: [],
    },
    { name: "Priya changes her mind", act: (w, s) => w.requestChanges(stage(s, "Directions"), w.priya), expect: [] },
    { name: "the router's writer revises the Directions", act: (w, s) => w.revise(stage(s, "Directions")), expect: [] },
    {
      name: "Lee and Priya approve the Directions v2",
      act: async (w, s) => {
        await w.approve(stage(s, "Directions"), w.lee);
        await w.approve(stage(s, "Directions"), w.priya);
      },
      expect: [],
    },
    {
      name: "the router starts an agent on the Critique",
      act: async (w, s) => {
        await w.routerStarts(stage(s, "Directions"));
        await w.routerUpdates(stage(s, "Critique"));
      },
      expect: [
        {
          stage: "Critique",
          row: "In review",
          markers: ["Being updated"],
          context: (w) => ({ ...awaiting(w, ["lee", "priya"], 0), update: { from: "Directions", version: 2 } }),
        },
      ],
    },
  ],
};

/**
 * One writer agent writes both stages. While it revises the Directions, the Critique (whose own writer ended) is not
 * being written: a run started under the Directions' router counts for the Critique only after the new version is
 * approved.
 */
const SHARED_WRITER: Scenario = {
  name: "one writer on both stages",
  steps: [
    ...SMOOTH.steps,
    {
      name: "the Critique's writer stops",
      act: (w, s) => w.writerStops(stage(s, "Critique")),
      expect: [{ stage: "Critique", row: "Being written, no live run", context: fresh }],
    },
    { name: "Priya changes her mind", act: (w, s) => w.requestChanges(stage(s, "Directions"), w.priya), expect: [] },
    {
      name: "the router's writer starts revising the Directions",
      act: async (w, s) => {
        await w.routerStarts(stage(s, "Directions"));
        await w.startRevision(stage(s, "Directions"));
      },
      expect: [
        {
          stage: "Critique",
          row: "Being written, no live run",
          markers: ["Update incoming"],
          context: () => ({ ...fresh(), update: { from: "Directions", version: 1 } }),
        },
      ],
    },
  ],
};

/** The agent the router started on the Critique ends without writing: the update was not applied, so it stays. */
const UPDATE_NOT_WRITTEN: Scenario = (() => {
  const upTo = CHANGE_OF_MIND.steps.findIndex((st) => st.name === "the Critique's agent finishes the update");
  return {
    name: "update not written",
    steps: [
      ...CHANGE_OF_MIND.steps.slice(0, upTo),
      {
        name: "the Critique's agent ends without writing",
        act: (w, s) => w.updateEndsWithoutWriting(stage(s, "Critique")),
        expect: [
          {
            stage: "Critique",
            row: "Being written, no live run",
            markers: ["Update incoming"],
            context: () => ({ ...fresh(), update: { from: "Directions", version: 2 } }),
          },
        ],
      },
    ],
  };
})();

/**
 * The agent the router started on the Critique wrote v2 and finished; before the leader's sweep clears the marker, the
 * Critique goes to review: the router, asked again, is not told to update the Critique a second time.
 */
const UPDATE_TOLD_ONCE: Scenario = (() => {
  const upTo = CHANGE_OF_MIND.steps.findIndex((st) => st.name === "the Critique's agent finishes the update");
  return {
    name: "update told once",
    steps: [
      ...CHANGE_OF_MIND.steps.slice(0, upTo),
      {
        name: "the Critique's agent writes v2 and ends, before the sweep",
        act: (w, s) => w.updateWritten(stage(s, "Critique")),
        expect: [],
      },
      {
        name: "the Critique goes to Lee and Priya",
        act: (w, s) => w.submit(stage(s, "Critique"), [w.lee, w.priya]),
        expect: [],
      },
    ],
  };
})();

/**
 * A note in the Directions' set is approved while the Directions itself still has changes asked: the Directions'
 * new version is not approved, so the router is not told to update the Critique.
 */
const UPDATE_NOT_READY: Scenario = (() => {
  const notes = new Map<string, Stage>();
  return {
    name: "update not ready",
    steps: [
      ...SMOOTH.steps,
      { name: "Priya changes her mind", act: (w, s) => w.requestChanges(stage(s, "Directions"), w.priya), expect: [] },
      {
        name: "the writer adds a note to the Directions' set and sends it to Lee",
        act: async (w, s) => {
          const note = await w.addDocument(stage(s, "Directions"), "Directions notes");
          notes.set("note", note);
          await w.submit(note, [w.lee]);
        },
        expect: [],
      },
      {
        name: "Lee approves the note",
        act: async (w) => {
          const note = notes.get("note");
          if (!note) throw new Error("no note");
          await w.approve(note, w.lee);
        },
        notTold: "Update the Critique",
        expect: [
          {
            stage: "Critique",
            row: "Being written",
            markers: ["Update incoming"],
            context: () => ({ ...fresh(), update: { from: "Directions", version: 1 } }),
          },
        ],
      },
    ],
  };
})();

/**
 * Two rounds on the Directions before it is approved again: the router is told to update the Critique once, at the
 * approval, never at a round.
 */
const UPDATE_AFTER_TWO_ROUNDS: Scenario = {
  name: "update after two rounds",
  steps: [
    ...SMOOTH.steps,
    { name: "Priya changes her mind", act: (w, s) => w.requestChanges(stage(s, "Directions"), w.priya), expect: [] },
    { name: "the router's writer writes v2", act: (w, s) => w.revise(stage(s, "Directions")), expect: [] },
    { name: "Lee asks for changes on v2", act: (w, s) => w.requestChanges(stage(s, "Directions"), w.lee), expect: [] },
    {
      name: "the router's writer writes v3",
      act: async (w, s) => {
        await w.routerStarts(stage(s, "Directions"));
        await w.revise(stage(s, "Directions"));
      },
      expect: [],
    },
    {
      name: "Lee and Priya approve the Directions v3",
      act: async (w, s) => {
        await w.approve(stage(s, "Directions"), w.lee);
        await w.approve(stage(s, "Directions"), w.priya);
      },
      told: "Update the Critique from Directions v3",
      expect: [
        {
          stage: "Critique",
          row: "Being written",
          markers: ["Update incoming"],
          context: () => ({ ...fresh(), update: { from: "Directions", version: 3 } }),
        },
      ],
    },
  ],
};

/**
 * The project has an issue; the router's writer on the Critique works on another one: the Critique's set joins with
 * its own issue, and the owner is asked which applies.
 */
const ISSUE_TO_CONFIRM: Scenario = (() => {
  const keys = { set: "", project: "" };
  const upTo = SMOOTH.steps.findIndex((st) => st.name === "the router starts the Critique");
  return {
    name: "issue to confirm",
    steps: [
      ...SMOOTH.steps.slice(0, upTo),
      {
        name: "the project has issue 123; the router starts the Critique on issue 9",
        act: async (w, s) => {
          keys.project = await w.projectIssue("123");
          const { stage: critique, key } = await w.routerStartsNextOnIssue("Critique", "9");
          keys.set = key;
          s.set("Critique", critique);
        },
        expect: [
          {
            stage: "Critique",
            row: "Being written",
            markers: ["Issue to confirm"],
            context: () => ({ ...fresh(), issues: { ...keys } }),
          },
        ],
        covers: ["Markers › Issue to confirm"],
      },
    ],
  };
})();

/** After the smooth path, Dana reopens the approved Directions for review: the Critique is told. */
const REOPEN_EARLIER: Scenario = {
  name: "reopen an earlier stage",
  steps: [
    ...SMOOTH.steps,
    {
      name: "Dana reopens the Directions",
      act: (w, s) => w.reopen(stage(s, "Directions")),
      expect: [
        {
          stage: "Critique",
          row: "Being written",
          markers: ["Update incoming"],
          // A Reopen writes the next version ("Reopened for review from v1"): Directions is at v2.
          context: () => ({ ...fresh(), update: { from: "Directions", version: 2 } }),
        },
      ],
      covers: [`${UPDATE_CAUSES} › a Reopen`],
    },
  ],
};

const movedOn = (w: World, done = false): Context => ({
  ...awaiting(w, [], 2),
  next: "Critique",
  ...(done ? PROJECT_DONE : {}),
});

/**
 * The project finishes: the Critique is the last stage; once it is approved and the router's run after the approval
 * starts nothing more, it reads Last stage done and the project is done. A late change of mind is refused
 * (project_closed). Dana reopens the project: the Critique is the router's again.
 */
const LAST_STAGE: Scenario = {
  name: "last stage done",
  steps: [
    ...SMOOTH.steps,
    {
      name: "the Critique's writer asks Lee and Priya",
      act: (w, s) => w.submit(stage(s, "Critique"), [w.lee, w.priya]),
      expect: [{ stage: "Critique", row: "In review", context: (w) => awaiting(w, ["lee", "priya"], 0) }],
    },
    {
      name: "Lee and Priya approve the Critique",
      act: async (w, s) => {
        await w.approve(stage(s, "Critique"), w.lee);
        await w.approve(stage(s, "Critique"), w.priya);
      },
      expect: [{ stage: "Critique", row: "Approved", context: (w) => awaiting(w, [], 2) }],
    },
    {
      name: "the router starts nothing more and its run ends",
      act: (w) => w.routerEnds(),
      expect: [
        { stage: "Critique", row: "Last stage done", context: (w) => ({ ...awaiting(w, [], 2), ...PROJECT_DONE }) },
        { stage: "Directions", row: "Moved on", context: (w) => movedOn(w, true) },
      ],
      covers: ["How a stage gets its state › 5", "Shapes and what counts › single"],
      project: { row: "Done" },
    },
    {
      name: "Priya changes her mind on the Critique",
      act: (w, s) => w.requestChanges(stage(s, "Critique"), w.priya),
      refused: "project_closed",
      expect: [
        { stage: "Critique", row: "Last stage done", context: (w) => ({ ...awaiting(w, [], 2), ...PROJECT_DONE }) },
      ],
    },
    {
      name: "Dana reopens the project, saying why the work is not done",
      act: (w) => w.reopenProject("The API section is missing."),
      expect: [
        { stage: "Critique", row: "Approved", context: (w) => awaiting(w, [], 2) },
        { stage: "Directions", row: "Moved on", context: (w) => movedOn(w) },
      ],
      told: (w) => `Note from ${w.owner.name}: "The API section is missing."`,
      covers: [
        "Project rules › the owner reopens a done or ended project",
        "Project rules › the owner reopens a done project and no review action was held",
      ],
      project: { row: "Open" },
    },
    {
      name: "the router, asked again, starts nothing more and its run ends",
      act: (w) => w.routerEnds(),
      expect: [
        { stage: "Critique", row: "Last stage done", context: (w) => ({ ...awaiting(w, [], 2), ...PROJECT_DONE }) },
      ],
      covers: ["How a router finishes › implicit"],
      project: { row: "Done" },
    },
  ],
};

/** The Critique's two reviewers approve it (the router's run for the approval is the one deciding next). */
const APPROVE_CRITIQUE: Step[] = [
  {
    name: "the Critique's writer asks Lee and Priya",
    act: (w, s) => w.submit(stage(s, "Critique"), [w.lee, w.priya]),
    expect: [{ stage: "Critique", row: "In review", context: (w) => awaiting(w, ["lee", "priya"], 0) }],
  },
  {
    name: "Lee and Priya approve the Critique",
    act: async (w, s) => {
      await w.approve(stage(s, "Critique"), w.lee);
      await w.approve(stage(s, "Critique"), w.priya);
    },
    expect: [{ stage: "Critique", row: "Approved", context: (w) => awaiting(w, [], 2) }],
  },
];

const EXPLICIT: Step = {
  name: "Dana makes the router's finish explicit",
  act: (w) => w.setRouterFinish("explicit"),
  expect: [],
};

/**
 * A router whose finish is explicit (docs/states.md "How a router finishes"): when its run after the approval starts
 * nothing, the project stays open and the stage waits, with no reason and then with one; a review action brings the
 * work back to the router; the owner can still mark the project done.
 */
const EXPLICIT_WAIT: Scenario = {
  name: "explicit finish, the router waits",
  steps: [
    EXPLICIT,
    ...SMOOTH.steps,
    ...APPROVE_CRITIQUE,
    {
      name: "the router's run ends, starting nothing and saying nothing",
      act: (w) => w.routerEnds(),
      expect: [{ stage: "Critique", row: "Approved, waiting on no reason", context: (w) => awaiting(w, [], 2) }],
      covers: ["How a router finishes › explicit", "The router saying where things stand › stays without saying why"],
      project: { row: "Open" },
    },
    {
      name: "Priya changes her mind on the Critique",
      act: (w, s) => w.requestChanges(stage(s, "Critique"), w.priya),
      expect: [
        {
          stage: "Critique",
          row: "Changes asked",
          context: (w) => ({ ...awaiting(w, [], 1), askers: [w.priya.name], role: "asker" }),
        },
      ],
      told: "Review action: changes requested",
      covers: ["Leaving the wait › a review action happens on the stage's set"],
    },
    {
      name: "the Critique's writer revises it",
      act: (w, s) => w.revise(stage(s, "Critique")),
      expect: [],
    },
    {
      name: "Lee and Priya approve the Critique v2",
      act: async (w, s) => {
        await w.approve(stage(s, "Critique"), w.lee);
        await w.approve(stage(s, "Critique"), w.priya);
      },
      expect: [{ stage: "Critique", row: "Approved", context: (w) => ({ ...awaiting(w, [], 2), version: 2 }) }],
    },
    {
      name: "the router says what it is waiting on",
      act: (w) => w.routerSaysWaiting("target user and success metric are empty"),
      expect: [{ stage: "Critique", row: "Approved", context: (w) => ({ ...awaiting(w, [], 2), version: 2 }) }],
    },
    {
      name: "the router's run ends, starting nothing",
      act: (w) => w.routerEnds(),
      expect: [
        {
          stage: "Critique",
          row: "Approved, waiting on a reason",
          context: (w) => ({
            ...awaiting(w, [], 2),
            version: 2,
            waitingOn: "target user and success metric are empty",
          }),
        },
      ],
      covers: [
        "The router saying where things stand › says what it is waiting on (project_waiting)",
        "The router saying where things stand › stays, waiting on a reason",
      ],
      project: { row: "Open" },
    },
    {
      name: "the scheduler leader's sweep runs again",
      act: (w) => w.routerEnds(),
      expect: [
        {
          stage: "Critique",
          row: "Approved, waiting on a reason",
          context: (w) => ({
            ...awaiting(w, [], 2),
            version: 2,
            waitingOn: "target user and success metric are empty",
          }),
        },
      ],
    },
    {
      name: "Dana marks the project done",
      act: (w) => w.markProjectDone(),
      expect: [
        {
          stage: "Critique",
          row: "Ended by a person, marked done",
          context: (w) => ({ ...awaiting(w, [], 2), version: 2, ...ended(w, null) }),
        },
      ],
      covers: ["Leaving the wait › the owner marks the project done"],
      project: { row: "Ended" },
    },
  ],
};

/** An explicit router says the work is done: refused before the stage is approved, then the project is done. */
const EXPLICIT_DONE: Scenario = {
  name: "explicit finish, the router says done",
  steps: [
    EXPLICIT,
    ...SMOOTH.steps,
    APPROVE_CRITIQUE[0],
    {
      name: "the router says the work is done while the Critique is in review",
      act: (w) => w.routerSaysDone("Everything is written."),
      refused: "project_done_not_approved",
      expect: [{ stage: "Critique", row: "In review", context: (w) => awaiting(w, ["lee", "priya"], 0) }],
      covers: ["The router saying where things stand › says the work is done while the newest stage is not approved"],
    },
    APPROVE_CRITIQUE[1],
    {
      name: "the router says the work is done",
      act: (w) => w.routerSaysDone("The critique is approved and nothing is left."),
      expect: [
        { stage: "Critique", row: "Last stage done", context: (w) => ({ ...awaiting(w, [], 2), ...PROJECT_DONE }) },
      ],
      covers: ["The router saying where things stand › says the work is done while the newest stage is approved"],
      project: { row: "Done" },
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
  expect: [{ stage: "Brief", row: "In review", context: (w) => awaiting(w, ["lee", "priya"], 0) }],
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
      expect: [{ stage: "Brief", row: "Approved", context: (w) => awaiting(w, [], 2) }],
    },
  ],
};

/** A set with no router is approved: it is in no project, and nothing comes next. */
const LOOSE_APPROVED: Scenario = {
  name: "a set in no project is approved",
  steps: [
    {
      name: "the writer starts Notes, a set with no router",
      act: async (w, s) => void s.set("Notes", await w.startStage("Notes", { router: false })),
      expect: [],
    },
    {
      name: "the writer asks Lee and Priya",
      act: (w, s) => w.submit(stage(s, "Notes"), [w.lee, w.priya]),
      expect: [],
    },
    {
      name: "Lee and Priya approve the Notes",
      act: async (w, s) => {
        await w.approve(stage(s, "Notes"), w.lee);
        await w.approve(stage(s, "Notes"), w.priya);
      },
      expect: [
        {
          stage: "Notes",
          row: "Approved, not in a project",
          context: (w) => ({ ...awaiting(w, [], 2), project: "none" }),
        },
      ],
    },
  ],
};

/** A document its owner wrote, in no set and no project, approved without waiting: the page names who forced it. */
const OWN_FORCED: Scenario = {
  name: "a document in no project is approved without waiting",
  steps: [
    {
      name: "Dana writes a document herself and asks Lee and Priya, with herself as final approver",
      act: async (w, s) => {
        const own = await w.writeOwnDocument("Notes");
        s.set("Notes", own);
        await w.submitOwn(own, [w.lee, w.priya], w.owner);
      },
      expect: [],
    },
    {
      name: "Priya approves, then Dana approves without waiting for Lee",
      act: async (w, s) => {
        await w.approve(stage(s, "Notes"), w.priya);
        await w.forceApprove(stage(s, "Notes"), w.owner, "Ship it.");
      },
      expect: [
        {
          stage: "Notes",
          row: "Approved without waiting, not in a project",
          reviewer: "priya",
          context: (w) => ({
            ...awaiting(w, [], 1),
            forced: { by: w.owner.name, skipped: [w.lee.name] },
            project: "none",
          }),
        },
      ],
    },
  ],
};

/**
 * A document in a set its stage does not count is Content: never reviewed. A single stage counts its current (newest)
 * document, so the writer's second draft in the set makes the first an older document.
 */
const CONTENT: Scenario = {
  name: "a document its stage does not count is content",
  steps: [
    {
      name: "the router starts the Critique, a single stage on its stage list",
      act: async (w, s) => {
        await w.useStageList();
        s.set("Critique", await w.startFirstStage("Critique"));
      },
      expect: [],
    },
    {
      name: "the writer writes a second draft in the Critique's set: the first is an older document",
      act: async (w, s) => {
        s.set("Critique first draft", { ...stage(s, "Critique"), label: "Critique first draft" });
        s.set("Critique", await w.addDocument(stage(s, "Critique"), "Critique second draft"));
      },
      expect: [{ stage: "Critique first draft", row: "Content, not in review", context: fresh, surfaces: "page" }],
      covers: ["Document states › Content"],
    },
    {
      name: "the first draft is under its set, not a card of its own",
      act: async (w, s) => {
        const first = await underItsSet(w.db, stage(s, "Critique first draft"), w.owner);
        expect(first).toEqual({ ownCard: false, words: "Content · not in review" });
      },
      expect: [],
      covers: ["Off the board › Content"],
    },
    {
      name: "the writer sends the first draft for review",
      act: (w, s) => w.submit(stage(s, "Critique first draft"), [w.lee]),
      refused: "document_review_state_invalid",
      expect: [{ stage: "Critique first draft", row: "Content, not in review", context: fresh, surfaces: "page" }],
      covers: ["Document rules › a document is in a set whose stage does not count it"],
    },
  ],
};

/** Parking keeps the stage's state and adds the Parked marker: out of everyone's Waiting for me until its date. */
const PARK_UNTIL = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
const parkedContext = (w: World, names: Reviewer[]): Context => ({
  ...awaiting(w, names, 0),
  parked: { by: w.owner.name, until: PARK_UNTIL },
  project: "Project parked",
});

const LONE_PARKED: Scenario = {
  name: "a document in no set is parked",
  steps: [
    WRITE_BRIEF,
    ASK_ON_BRIEF,
    {
      name: "Dana parks the brief's project until Monday",
      act: (w) => w.park(PARK_UNTIL),
      expect: [
        { stage: "Brief", row: "In review", markers: ["Parked"], context: (w) => parkedContext(w, ["lee", "priya"]) },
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
          row: "Ended by a person, stopped",
          context: (w) => ({ ...awaiting(w, [], 0), ...ended(w, "Not now") }),
        },
      ],
    },
  ],
};

/**
 * An options stage: the overview is reviewed, then the owner picks one of three directions; the others read Not
 * chosen, and one is archived and unarchived. The Critique, next on the router's list, reads Not run until the router
 * starts it.
 */
const notRun = (): Context => ({ ...fresh(), project: "Project open" });
const CHOOSE: Scenario = {
  name: "choose an option",
  steps: [
    {
      name: "the writer writes Directions with options A, B and C",
      act: async (w, s) => {
        s.set("Directions", await w.startOptionsStage("Directions", ["a", "b", "c"]));
        s.set("Critique", w.notRun("Critique"));
      },
      expect: [
        { stage: "Directions", row: "Being written", context: fresh },
        { stage: "Critique", row: "Not run", context: notRun, surfaces: "strip" },
      ],
      covers: ["How a stage gets its state › 1", "Document states › Being written"],
    },
    ASK_LEE_AND_PRIYA,
    {
      name: "Lee and Priya approve the overview",
      act: async (w, s) => {
        await w.approve(stage(s, "Directions"), w.lee);
        await w.approve(stage(s, "Directions"), w.priya);
        s.set("Directions B", w.option(stage(s, "Directions"), "b"));
        s.set("Directions C", w.option(stage(s, "Directions"), "c"));
      },
      expect: [
        { stage: "Directions", row: "Choosing", context: (w) => ({ ...awaiting(w, [], 2), options: 3 }) },
        { stage: "Directions B", row: "Option, not chosen yet", context: fresh, surfaces: "page" },
        { stage: "Directions C", row: "Option, not chosen yet", context: fresh, surfaces: "page" },
      ],
      covers: [
        "How a stage gets its state › 7",
        "Document states › Option",
        "Document rules › a document is an option of an options stage",
      ],
    },
    {
      name: "the options are under their overview, not cards of their own",
      act: async (w, s) => {
        const b = await underItsSet(w.db, stage(s, "Directions B"), w.owner);
        expect(b).toEqual({ ownCard: false, words: "Option · not chosen yet" });
      },
      expect: [],
      covers: ["Off the board › Option"],
    },
    {
      name: "Dana chooses B",
      act: async (w, s) => {
        await w.choose(stage(s, "Directions"), "b");
        s.set("Directions A", w.option(stage(s, "Directions"), "a"));
        s.set("Directions C", w.option(stage(s, "Directions"), "c"));
      },
      expect: [
        { stage: "Directions", row: "Approved", context: (w) => awaiting(w, [], 2) },
        {
          stage: "Directions A",
          row: "Not chosen",
          context: () => ({ ...fresh(), chosen: "directions-b" }),
          surfaces: "page",
        },
        { stage: "Directions B", row: "Chosen", context: fresh, surfaces: "page" },
        {
          stage: "Directions C",
          row: "Not chosen",
          context: () => ({ ...fresh(), chosen: "directions-b" }),
          surfaces: "page",
        },
      ],
      covers: [
        "Stage-only states › Choosing",
        "Shapes and what counts › options",
        "Document states › Not chosen",
        "Document states › Chosen",
      ],
    },
    {
      name: "the chosen option stays under its overview",
      act: async (w, s) => {
        const b = await underItsSet(w.db, stage(s, "Directions B"), w.owner);
        expect(b).toEqual({ ownCard: false, words: "Chosen" });
      },
      expect: [],
      covers: ["Off the board › Chosen"],
    },
    {
      name: "Dana archives option C",
      act: (w, s) => w.archive(stage(s, "Directions C")),
      expect: [{ stage: "Directions C", row: "Archived", context: fresh, surfaces: "page" }],
      covers: ["Document rules › a document is archived (from any state)", "Document states › Archived"],
    },
    {
      name: "the archived option leaves its set's card; the Archived tab lists it",
      act: async (w, s) => {
        const c = stage(s, "Directions C");
        expect(await underItsSet(w.db, c, w.owner)).toEqual({ ownCard: false, words: null });
        const archived = await listArchived(w.db, w.owner.id, {});
        expect("rows" in archived && archived.rows.find((r) => r.id === c.documentId)).toMatchObject({
          set: { id: c.setId, wholeSetArchived: false },
          canUnarchive: true,
        });
      },
      expect: [],
      covers: ["Off the board › Archived"],
    },
    {
      name: "Dana unarchives option C",
      act: (w, s) => w.archive(stage(s, "Directions C"), false),
      expect: [
        {
          stage: "Directions C",
          row: "Not chosen",
          context: () => ({ ...fresh(), chosen: "directions-b" }),
          surfaces: "page",
        },
      ],
    },
    {
      name: "the router starts",
      act: (w, s) => w.routerStarts(stage(s, "Directions")),
      expect: [
        { stage: "Directions", row: "Approved", context: (w) => awaiting(w, [], 2) },
        { stage: "Critique", row: "Not run", context: notRun, surfaces: "strip" },
      ],
    },
    {
      name: "the router starts the Critique",
      act: async (w, s) => void s.set("Critique", await w.routerStartsNext("Critique")),
      expect: [
        { stage: "Directions", row: "Moved on", context: (w) => ({ ...awaiting(w, [], 2), next: "Critique" }) },
        { stage: "Critique", row: "Being written", context: fresh },
      ],
      covers: ["Stage-only states › Not run", "How a stage gets its state › 4"],
    },
  ],
};

/**
 * After a choice the Critique started; Priya changes her mind on the Directions overview and it is revised: the
 * Critique's Update names the version the options stage counts (its overview's), not the chosen option's.
 */
const OPTIONS_UPDATE: Scenario = {
  name: "update from an options stage",
  steps: [
    ...CHOOSE.steps,
    { name: "the router's run ends", act: (w) => w.routerEnds(), expect: [] },
    { name: "Priya changes her mind", act: (w, s) => w.requestChanges(stage(s, "Directions"), w.priya), expect: [] },
    {
      name: "Dana revises the overview",
      act: (w, s) => w.ownerRevises(stage(s, "Directions")),
      expect: [
        {
          stage: "Critique",
          row: "Being written",
          markers: ["Update incoming"],
          context: () => ({ ...fresh(), update: { from: "Directions", version: 2 } }),
        },
      ],
    },
  ],
};

/** Priya changes her mind while the router is still choosing what comes next: Approved goes back to Changes asked. */
const CHANGE_OF_MIND_WHILE_APPROVED: Scenario = {
  name: "change of mind while approved",
  steps: [
    WRITE_DIRECTIONS,
    ASK_LEE_AND_PRIYA,
    {
      name: "Lee and Priya approve",
      act: async (w, s) => {
        await w.approve(stage(s, "Directions"), w.lee);
        await w.approve(stage(s, "Directions"), w.priya);
      },
      expect: [{ stage: "Directions", row: "Approved", context: (w) => awaiting(w, [], 2) }],
      covers: ["Document states › Approved"],
    },
    {
      name: "Priya changes her mind",
      act: (w, s) => w.requestChanges(stage(s, "Directions"), w.priya),
      expect: [
        {
          stage: "Directions",
          row: "Changes asked",
          context: (w) => ({ ...awaiting(w, [], 1), askers: [w.priya.name], role: "asker" }),
        },
      ],
    },
  ],
};

/** Priya asks for changes while Lee has not answered: it goes back for v2 at once. */
const CHANGES_IN_REVIEW: Scenario = {
  name: "changes asked in review",
  steps: [
    WRITE_DIRECTIONS,
    ASK_LEE_AND_PRIYA,
    {
      name: "Priya asks for changes",
      act: (w, s) => w.requestChanges(stage(s, "Directions"), w.priya),
      expect: [
        {
          stage: "Directions",
          row: "Changes asked",
          context: (w) => ({ ...awaiting(w, [], 0), askers: [w.priya.name], role: "asker" }),
        },
        {
          stage: "Directions",
          row: "Changes asked",
          reviewer: "lee",
          context: (w) => ({ ...awaiting(w, [], 0), askers: [w.priya.name] }),
        },
      ],
      covers: [
        "Document states › Changes asked",
        "When a reviewer asks for changes › The document",
        "When a reviewer asks for changes › A reviewer who had not answered",
      ],
    },
  ],
};

/** Priya comments and asks for changes; the writer revises: who asked and how many comments go with it. */
const revision = (comments: number): Scenario => ({
  name: `revised with ${comments} comment${comments === 1 ? "" : "s"}`,
  steps: [
    WRITE_DIRECTIONS,
    ASK_LEE_AND_PRIYA,
    {
      name: `Priya leaves ${comments} comment${comments === 1 ? "" : "s"} and asks for changes`,
      act: async (w, s) => {
        await w.comment(stage(s, "Directions"), w.priya, comments);
        await w.requestChanges(stage(s, "Directions"), w.priya);
      },
      expect: [
        {
          stage: "Directions",
          row: "Changes asked",
          context: (w) => ({ ...awaiting(w, [], 0), askers: [w.priya.name], role: "asker" }),
        },
      ],
    },
    {
      name: "the router's writer starts v2",
      act: (w, s) => w.startRevision(stage(s, "Directions")),
      expect: [
        {
          stage: "Directions",
          row: "Being revised",
          context: (w) => ({ ...awaiting(w, [], 0), version: 2, askers: [w.priya.name], threads: comments }),
        },
      ],
      covers: ["Document states › Being revised", "When a reviewer asks for changes › That reviewer's comments"],
    },
    {
      name: "the writer publishes v2 and asks Lee and Priya again",
      act: async (w, s) => {
        await w.publishRevision(stage(s, "Directions"));
        await w.submit(stage(s, "Directions"), [w.lee, w.priya]);
      },
      expect: [
        {
          stage: "Directions",
          row: "In review",
          context: (w) => ({ ...awaiting(w, ["lee", "priya"], 0), version: 2 }),
        },
      ],
      covers: ["Document rules › a document is revised"],
    },
  ],
});

/** The writer publishes v2 of its draft before sending it, and its run ends: nobody is writing; the owner has it. */
const REVISION_STOPS: Scenario = {
  name: "revision stops",
  steps: [
    WRITE_DIRECTIONS,
    {
      name: "the writer publishes v2 before sending it, and its run ends",
      act: async (w, s) => {
        await w.publishRevision(stage(s, "Directions"));
        await w.writerStops(stage(s, "Directions"));
      },
      expect: [{ stage: "Directions", row: "Being revised, no live run", context: () => ({ ...fresh(), version: 2 }) }],
    },
  ],
};

/** The writer's run fails while it writes: the Run failed marker; the owner may retry or stop. */
const RUN_FAILED: Scenario = {
  name: "run failed",
  steps: [
    WRITE_DIRECTIONS,
    {
      name: "the writer's run fails",
      act: (w, s) => w.writerFails(stage(s, "Directions")),
      expect: [{ stage: "Directions", row: "Being written, no live run", markers: ["Run failed"], context: fresh }],
      covers: ["Markers › Run failed"],
    },
  ],
};

const APPROVED_WITHOUT_WAITING: Scenario = {
  name: "approved without waiting",
  steps: [
    WRITE_DIRECTIONS,
    {
      name: "the writer asks Lee and Priya, with Dana as final approver",
      act: (w, s) => w.submit(stage(s, "Directions"), [w.lee, w.priya], w.owner),
      expect: [],
    },
    {
      name: "Lee approves, then Dana approves without waiting for Priya",
      act: async (w, s) => {
        await w.approve(stage(s, "Directions"), w.lee);
        await w.forceApprove(stage(s, "Directions"), w.owner, "Ship it.");
      },
      expect: [
        {
          stage: "Directions",
          row: "Approved without waiting",
          // Lee approved: the reviewer whose Change my verdict is checked (a skipped reviewer gave no verdict).
          reviewer: "lee",
          context: (w) => ({ ...awaiting(w, [], 1), forced: { by: w.owner.name, skipped: [w.priya.name] } }),
        },
      ],
    },
  ],
};

const REJECTED: Scenario = {
  name: "rejected",
  steps: [
    WRITE_DIRECTIONS,
    ASK_LEE_AND_PRIYA,
    {
      name: "Dana rejects it",
      act: (w, s) => w.reject(stage(s, "Directions"), w.owner, "Not this direction."),
      expect: [
        {
          stage: "Directions",
          row: "Changes asked",
          context: (w) => ({ ...awaiting(w, ["lee", "priya"], 0), askers: [w.owner.name] }),
        },
      ],
      covers: ["Document rules › a document is rejected"],
    },
    {
      // It goes back for a redo: the router's writer writes v2 into the same document, which goes back to review.
      name: "the router's writer writes v2",
      act: async (w, s) => {
        await w.routerStarts(stage(s, "Directions"));
        await w.revise(stage(s, "Directions"));
      },
      expect: [{ stage: "Directions", row: "In review", context: (w) => awaiting(w, ["lee", "priya"], 0) }],
    },
  ],
};

const WRITER_STOPS: Scenario = {
  name: "writer stops",
  steps: [
    WRITE_DIRECTIONS,
    {
      name: "the writer's run ends without sending it",
      act: (w, s) => w.writerStops(stage(s, "Directions")),
      expect: [{ stage: "Directions", row: "Being written, no live run", context: fresh }],
      covers: ["Document rules › Being written or Being revised, no live run (it ended, or a person is drafting)"],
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
          row: "Ended by a person, stopped",
          context: (w) => ({ ...awaiting(w, [], 0), ...ended(w, "Out of scope") }),
        },
      ],
      covers: ["Document rules › the owner wants to drop the work", "How a stage gets its state › 2"],
      project: { row: "Ended" },
    },
  ],
};

/** Stop is offered on every open stage, Approved included (the router is choosing). */
const STOP_WHILE_APPROVED: Scenario = {
  name: "stop while approved",
  steps: [
    WRITE_DIRECTIONS,
    ASK_LEE_AND_PRIYA,
    {
      name: "Lee and Priya approve",
      act: async (w, s) => {
        await w.approve(stage(s, "Directions"), w.lee);
        await w.approve(stage(s, "Directions"), w.priya);
      },
      expect: [{ stage: "Directions", row: "Approved", context: (w) => awaiting(w, [], 2) }],
    },
    {
      name: "Dana stops it while the router is choosing",
      act: (w, s) => w.stop(stage(s, "Directions"), "Not now"),
      expect: [
        {
          stage: "Directions",
          row: "Ended by a person, stopped",
          context: (w) => ({ ...awaiting(w, [], 2), ...ended(w, "Not now") }),
        },
      ],
      project: { row: "Ended" },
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
          row: "Ended by a person, marked done",
          context: (w) => ({ ...awaiting(w, [], 0), ...ended(w, null) }),
        },
      ],
    },
  ],
};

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
          row: "In review",
          markers: ["Parked"],
          context: (w) => parkedContext(w, ["lee", "priya"]),
        },
      ],
      covers: ["Markers › Parked", "Parked work › Its state", "Parked work › Waiting for me"],
      project: { row: "Parked" },
    },
  ],
};

/** Parked until a date that has now passed: it comes back to the owner, and nothing restarts by itself. */
const PARK_DUE: Scenario = (() => {
  let due = new Date();
  return {
    name: "park, date passed",
    steps: [
      WRITE_DIRECTIONS,
      ASK_LEE_AND_PRIYA,
      { name: "Dana parks the project until Monday", act: (w) => w.park(PARK_UNTIL), expect: [] },
      {
        name: "the date passes",
        act: async (w) => {
          due = await w.parkDatePasses(1);
        },
        expect: [
          {
            stage: "Directions",
            row: "In review",
            markers: ["Parked, date passed"],
            context: (w) => ({ ...parkedContext(w, ["lee", "priya"]), parked: { by: w.owner.name, until: due } }),
          },
        ],
        covers: ["Parked work › On its date", "Parked work › By itself"],
        project: { row: "Parked" },
      },
    ],
  };
})();

/**
 * Starting at a later stage of the router's stage list: nothing exists before the hand-off; the router's first set
 * becomes the Critique stage, whatever it is called.
 */
const START_AT: Scenario = {
  name: "start at a later stage",
  steps: [
    { name: "Dana hands a set to the router to start at the Critique", act: (w) => w.startAt("Critique"), expect: [] },
    {
      name: "the router's writer starts the first set",
      act: async (w, s) => void s.set("Critique", await w.routerWritesFirst("Review of the checkout")),
      expect: [{ stage: "Critique", row: "Being written", context: fresh }],
    },
  ],
};

/**
 * A loop that waits for its tickets: the router's list ends with an optional children stage. Once the Plan is approved
 * and its tickets get projects of their own, the children stage is added; it reads Waiting on children until the
 * router, asked after each child project finishes, moves on.
 */
const children = (done: number, total: number) => (): Context => ({ ...fresh(), children: { done, total } });
const CHILDREN: Scenario = {
  name: "wait for child projects",
  steps: [
    {
      name: "the writer starts the Plan",
      act: async (w, s) => {
        await w.startAt("Plan");
        s.set("Plan", await w.routerWritesFirst("Plan"));
      },
      expect: [{ stage: "Plan", row: "Being written", context: fresh }],
    },
    {
      name: "the writer asks Lee and Priya",
      act: (w, s) => w.submit(stage(s, "Plan"), [w.lee, w.priya]),
      expect: [{ stage: "Plan", row: "In review", context: (w) => awaiting(w, ["lee", "priya"], 0) }],
    },
    {
      name: "Lee and Priya approve the Plan",
      act: async (w, s) => {
        await w.approve(stage(s, "Plan"), w.lee);
        await w.approve(stage(s, "Plan"), w.priya);
      },
      expect: [{ stage: "Plan", row: "Approved", context: (w) => awaiting(w, [], 2) }],
      covers: ["Shapes and what counts › bundle"],
    },
    {
      name: "two tickets the Plan created get projects of their own",
      act: async (w, s) => {
        await w.childProject(stage(s, "Plan"));
        await w.childProject(stage(s, "Plan"));
        s.set("Wait for tickets", await w.childrenStage("Wait for tickets"));
        // The router's run that added the stage ends: it is asked again after each child project.
        await w.routerStarts(stage(s, "Plan"));
        await w.routerEnds({ finishProjects: false });
      },
      expect: [
        { stage: "Plan", row: "Moved on", context: (w) => ({ ...awaiting(w, [], 2), next: "Wait for tickets" }) },
        { stage: "Wait for tickets", row: "Waiting on children", context: children(0, 2), surfaces: "strip" },
      ],
      covers: ["How a stage gets its state › 6"],
      project: { row: "Open" },
    },
    {
      name: "Dana marks the first ticket's project done",
      act: (w) => w.endChild(0, "mark_done"),
      expect: [{ stage: "Wait for tickets", row: "Waiting on children", context: children(1, 2), surfaces: "strip" }],
      told: (w) => `Child project ${w.children[0]} is done: 1 of 2 done.`,
      covers: ["Project rules › a child project changes state", "Shapes and what counts › children"],
    },
    {
      name: "Dana stops the second ticket's project",
      act: async (w, s) => {
        // The router's run the first child started (on the Plan's set, the parent's work) has ended.
        await w.routerStarts(stage(s, "Plan"));
        await w.routerEnds({ finishProjects: false });
        await w.endChild(1, "stop");
      },
      expect: [{ stage: "Wait for tickets", row: "Waiting on children", context: children(2, 2), surfaces: "strip" }],
      told: (w) => `Child project ${w.children[1]} ended: 2 of 2 done.`,
      project: { row: "Open" },
    },
  ],
};

/** Both child projects finished and the router was asked each time (CHILDREN's steps). */
const ALL_CHILDREN_DONE: Step[] = CHILDREN.steps;
/** The router's run the last child started is picked up (on the Plan's set, the parent's work). */
const pickUpParentRouter = (w: World, s: Map<string, Stage>) => w.routerStarts(stage(s, "Plan"));

/** After the children finish, the router starts nothing more: the children stage is the last one done. */
const CHILDREN_LAST: Scenario = {
  name: "children, then nothing more",
  steps: [
    ...ALL_CHILDREN_DONE,
    {
      name: "the router starts nothing more",
      act: async (w, s) => {
        await pickUpParentRouter(w, s);
        await w.routerEnds();
      },
      expect: [
        {
          stage: "Wait for tickets",
          row: "Last stage done",
          context: () => ({ ...children(2, 2)(), ...PROJECT_DONE }),
          surfaces: "strip",
        },
      ],
      covers: ["Stage-only states › Waiting on children"],
      project: { row: "Done" },
    },
  ],
};

/** After the children finish, the router starts the next stage on its list. */
const CHILDREN_NEXT: Scenario = {
  name: "children, then the next stage",
  steps: [
    {
      name: "the router's list has Release after the children stage",
      act: async (w) => {
        await w.startAt("Plan");
        await w.addStageListEntry("Release", "single");
      },
      expect: [],
    },
    ...ALL_CHILDREN_DONE.map((st, i) =>
      i === 0
        ? {
            ...st,
            act: async (w: World, s: Map<string, Stage>) => void s.set("Plan", await w.routerWritesFirst("Plan")),
          }
        : st,
    ),
    {
      name: "the router starts the Release",
      act: async (w, s) => {
        await pickUpParentRouter(w, s);
        s.set("Release", await w.routerStartsNext("Release"));
      },
      expect: [
        {
          stage: "Wait for tickets",
          row: "Moved on",
          context: () => ({ ...children(2, 2)(), next: "Release" }),
          surfaces: "strip",
        },
      ],
    },
  ],
};

const SCENARIOS: Scenario[] = [
  SMOOTH,
  CHANGE_OF_MIND,
  UPDATE_AFTER_TWO_ROUNDS,
  UPDATE_IN_REVIEW,
  SHARED_WRITER,
  UPDATE_NOT_WRITTEN,
  UPDATE_TOLD_ONCE,
  UPDATE_NOT_READY,
  OPTIONS_UPDATE,
  ISSUE_TO_CONFIRM,
  REOPEN_EARLIER,
  LAST_STAGE,
  EXPLICIT_WAIT,
  EXPLICIT_DONE,
  CHOOSE,
  CHANGE_OF_MIND_WHILE_APPROVED,
  CHANGES_IN_REVIEW,
  RUN_FAILED,
  WRITER_STOPS,
  REJECTED,
  APPROVED_WITHOUT_WAITING,
  revision(3),
  revision(1),
  revision(0),
  REVISION_STOPS,
  STOP,
  STOP_WHILE_APPROVED,
  MARK_DONE,
  PARK,
  PARK_DUE,
  START_AT,
  CHILDREN,
  CHILDREN_LAST,
  CHILDREN_NEXT,
  LONE_APPROVED,
  LOOSE_APPROVED,
  CONTENT,
  OWN_FORCED,
  LONE_PARKED,
  LONE_STOPPED,
];

/** Each check compares one observed value with the doc's; undefined in the doc ("—") is not checked. */
const CHECKS: { name: string; pick: (o: Observed) => unknown; want: (e: Expected) => unknown }[] = [
  { name: "page.label", pick: (o) => o.page.label, want: (e) => e.label },
  { name: "page.detail", pick: (o) => o.page.detail, want: (e) => e.detail },
  { name: "page.done", pick: (o) => o.page.facts.done, want: (e) => e.facts.done },
  { name: "page.holder", pick: (o) => o.page.facts.holder, want: (e) => e.facts.holder },
  { name: "page.working", pick: (o) => o.page.facts.working, want: (e) => e.facts.working },
  { name: "actions.owner", pick: (o) => o.actions.owner, want: (e) => e.actions.owner },
  { name: "actions.reviewer", pick: (o) => o.actions.reviewer, want: (e) => e.actions.reviewer },
  {
    name: "actions.never",
    pick: (o) => [...o.actions.owner, ...o.actions.reviewer],
    want: (e) => e.actions.never,
  },
  { name: "work.label", pick: (o) => o.work.label, want: (e) => e.label },
  { name: "work.done", pick: (o) => o.work.facts.done, want: (e) => e.facts.done },
  { name: "work.holder", pick: (o) => o.work.facts.holder, want: (e) => e.facts.holder },
  { name: "work.working", pick: (o) => o.work.facts.working, want: (e) => e.facts.working },
  { name: "projects.strip", pick: (o) => o.projects.strip, want: (e) => e.strip },
  // The Active pill, as the owner sees it on the strip; none checked where the stage is not on the strip.
  {
    name: "projects.active",
    pick: (o) => o.projects.active,
    want: (e) => (e.strip === null ? undefined : e.active.pill),
  },
  // Not on the Projects strip (its cell is "—"): no row there, so no facts.
  { name: "projects.done", pick: (o) => o.projects.facts.done, want: (e) => (e.strip === null ? null : e.facts.done) },
  {
    name: "projects.holder",
    pick: (o) => o.projects.facts.holder,
    want: (e) => (e.strip === null ? null : e.facts.holder),
  },
  {
    name: "projects.working",
    pick: (o) => o.projects.facts.working,
    want: (e) => (e.strip === null ? null : e.facts.working),
  },
  { name: "mcp.code", pick: (o) => o.mcp.code, want: (e) => e.code },
  { name: "mcp.done", pick: (o) => o.mcp.facts.done, want: (e) => e.facts.done },
  { name: "mcp.holder", pick: (o) => o.mcp.facts.holder, want: (e) => e.facts.holder },
  { name: "mcp.working", pick: (o) => o.mcp.facts.working, want: (e) => e.facts.working },
];

/** The checks a stage with no set has: its strip chip and get_project's code, each with the three facts. */
const STRIP_CHECKS = new Set(CHECKS.filter((c) => /^(projects|mcp)\./.test(c.name)).map((c) => c.name));
/** The checks a document the stage does not count has: its own page, its code and the actions it offers. */
const PAGE_CHECKS = new Set([
  ...CHECKS.filter((c) => /^(page|actions)\./.test(c.name)).map((c) => c.name),
  "page.code",
]);
CHECKS.push({ name: "page.code", pick: (o) => o.page.code, want: (e) => e.code });

/** What the scenarios reached, for the coverage checks: "<table> › <row>" and "<diagram>: <from> → <to>". */
const reached = new Set<string>();
/** Per scenario, per stage: the codes observed, in order (for the arrows). */
const paths: { scenario: string; stage: string; codes: string[] }[] = [];
/**
 * Document-diagram arrows that go from one document to another in one step: Approved → Being written (the stage moves
 * on and the next stage's new document is first seen being written) and Choosing → Not chosen (the stage leaves
 * Choosing and an option is first seen not chosen).
 */
const crossArrows = new Set<string>();

function arrowsIn(codes: string[]): string[] {
  const out: string[] = [];
  const steps = codes.filter((c, i) => i === 0 || c !== codes[i - 1]);
  if (steps.length > 0) out.push(`start → ${steps[0]}`);
  for (let i = 1; i < steps.length; i++) out.push(`${steps[i - 1]} → ${steps[i]}`);
  return out;
}

describe.skipIf(!process.env.DATABASE_URL)("state scenarios (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();

  for (const scenario of SCENARIOS) {
    describe(scenario.name, () => {
      const world = new World(db);
      const stages = new Map<string, Stage>();
      /** Per step, per expected stage: what the surfaces showed and what the doc says. */
      const seen: { observed: Observed; want: Expected }[][] = [];
      const projects: (ObservedProject | null)[] = [];
      /** Per step: the error its event raised, when the app refused it. Later steps still run and are read. */
      const refused: (string | undefined)[] = [];
      /** Per step: the router tasks its events started. */
      const tasks: string[][] = [];

      beforeAll(async () => {
        await world.setUp({ routing: true });
        const codes = new Map<string, string[]>();
        for (const step of scenario.steps) {
          const before = world.routerTasks.length;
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
              role: "reviewer",
              project: "Project open",
              ...e.context(world),
            };
            const want = expectFromDoc(e.row, context, e.markers);
            const observed = await observe(db, stage(stages, e.stage), world.owner, world[e.reviewer ?? "priya"]);
            row.push({ observed, want });
            reached.add(`Words per state › ${e.row}`);
            if (want.strip !== null && e.surfaces !== "page") reached.add(`${ACTIVE_TABLE.name} › ${want.active.row}`);
            for (const m of e.markers ?? []) reached.add(`Markers › ${m}`);
            const ar = e.surfaces === "strip" ? undefined : actionRowFor(e.row);
            if (ar) reached.add(`Actions per state › ${ar.name}`);
            for (const m of e.markers ?? []) {
              const mr = actionRowFor(`+ ${m}`);
              if (mr) reached.add(`Actions per state › ${mr.name}`);
            }
            if (context.project && context.project !== "none") reached.add(`Actions per state › ${context.project}`);
            // The Being revised label table's row this step shows: by how many asked and the open threads counted.
            if (e.row === "Being revised" && context.askers) {
              const threads = String(context.threads ?? 0);
              const r = DOC.revisedRows.find(
                (x) =>
                  x.name.split(" and ").length === context.askers?.length &&
                  x.cells["Open comment threads"] === threads,
              );
              if (r) reached.add(`Being revised label › ${revisedKey(r)}`);
            }
            const list = codes.get(e.stage) ?? [];
            list.push(e.surfaces === "page" ? observed.page.code : observed.mcp.code);
            codes.set(e.stage, list);
          }
          seen.push(row);
          tasks.push(world.routerTasks.slice(before));
          const firstSeen = step.expect.filter((e) => !codes.has(e.stage) || codes.get(e.stage)?.length === 1);
          const left = (from: string, to: string) =>
            step.expect.some((e) => {
              const list = codes.get(e.stage) ?? [];
              return list.length > 1 && list[list.length - 2] === from && list[list.length - 1] === to;
            });
          const firstAs = (code: string) =>
            firstSeen.some((e) => {
              const list = codes.get(e.stage) ?? [];
              return list.length === 1 && list[0] === code;
            });
          if (left("approved", "moved_on") && firstAs("being_written")) crossArrows.add("approved → being_written");
          if (left("choosing", "approved") && firstAs("not_chosen")) crossArrows.add("choosing → not_chosen");
          projects.push(step.project ? await observeProject(db, world.projectId, world.owner) : null);
          if (step.project) reached.add(`Project states › ${step.project.row}`);
          for (const c of step.covers ?? []) reached.add(c);
        }
        for (const [label, list] of codes) paths.push({ scenario: scenario.name, stage: label, codes: list });
      }, 120_000);

      afterAll(async () => {
        await world.tearDown();
      }, 60_000);

      scenario.steps.forEach((step, i) => {
        const actKey = step.refused
          ? `${scenario.name} › ${step.name} › the app refuses it (${step.refused})`
          : `${scenario.name} › ${step.name} › the app allows it`;
        (knownGap(actKey) ? it.fails : it)(actKey, () => {
          expect(refused[i]).toBe(step.refused);
        });
        if (step.notTold) {
          const line = step.notTold;
          it(`${scenario.name} › ${step.name} › the router is not told "${line}"`, () => {
            expect(tasks[i].filter((t) => t.includes(line))).toEqual([]);
          });
        }
        if (step.told) {
          const said = step.told;
          const key = `${scenario.name} › ${step.name} › the router is told${typeof said === "string" ? ` "${said}"` : ""}`;
          (knownGap(key) ? it.fails : it)(key, () => {
            const told = typeof said === "string" ? said : said(world);
            expect(tasks[i].some((t) => t.includes(told))).toBe(true);
            const elsewhere = tasks.flatMap((ts, j) => (j === i ? [] : ts)).filter((t) => t.includes(told));
            expect(elsewhere).toEqual([]);
          });
        }
        step.expect.forEach((e, j) => {
          for (const check of CHECKS) {
            if (e.surfaces === "strip" && !STRIP_CHECKS.has(check.name)) continue;
            if (e.surfaces === "page" && !PAGE_CHECKS.has(check.name)) continue;
            if (e.surfaces !== "page" && check.name === "page.code") continue;
            const who = e.reviewer ? ` (as ${e.reviewer})` : "";
            const key = `${scenario.name} › ${step.name} › ${e.stage}${who} › ${check.name}`;
            (knownGap(key) ? it.fails : it)(key, () => {
              const { observed, want } = seen[i][j];
              const expected = check.want(want);
              if (expected === undefined) return;
              if (check.name === "actions.never") {
                const offered = check.pick(observed) as string[];
                expect(offered.filter((a) => (expected as string[]).includes(a))).toEqual([]);
                return;
              }
              expect(check.pick(observed)).toEqual(expected);
            });
          }
        });
        if (step.project) {
          const key = `${scenario.name} › ${step.name} › the project`;
          (knownGap(key) ? it.fails : it)(key, () => {
            const docRow = DOC.projectRows.find((r) => r.name === step.project?.row);
            const observed = projects[i];
            expect(observed?.code).toBe(docRow?.cells.Code.replace(/`/g, ""));
          });
        }
      });
    });
  }

  describe("coverage: every row and arrow of docs/states.md is reached", () => {
    const tables: [string, { name: string }[]][] = [
      ["Words per state", DOC.stateRows],
      ["Markers", DOC.markerRows],
      ["Actions per state", DOC.actionRows],
      ["Project states", DOC.projectRows],
    ];
    for (const [table, rows] of tables) {
      for (const r of rows) {
        const key = `coverage › ${table} › ${r.name}`;
        (knownGap(key) ? it.fails : it)(key, () => {
          expect(reached.has(`${table} › ${r.name}`), `no scenario reaches "${r.name}"`).toBe(true);
        });
      }
    }
    for (const r of DOC.revisedRows) {
      const key = `coverage › Being revised label › ${revisedKey(r)}`;
      (knownGap(key) ? it.fails : it)(key, () => {
        expect(reached.has(`Being revised label › ${revisedKey(r)}`), `no scenario shows "${r.cells.Label}"`).toBe(
          true,
        );
      });
    }
    for (const t of DOC.ruleTables) {
      for (const r of t.rows) {
        const key = `coverage › ${t.name} › ${r.name}`;
        (knownGap(key) ? it.fails : it)(key, () => {
          expect(reached.has(`${t.name} › ${r.name}`), `no scenario covers "${t.name} › ${r.name}"`).toBe(true);
        });
      }
    }
    for (const a of DOC.arrows) {
      const key = `coverage › ${a.diagram} diagram › ${a.from} → ${a.to}`;
      (knownGap(key) ? it.fails : it)(key, () => {
        const all = new Set([
          ...paths.flatMap((p) => arrowsIn(p.codes)),
          ...(a.diagram === "document" ? crossArrows : []),
        ]);
        expect(all.has(`${a.from} → ${a.to}`), `no scenario goes ${a.from} → ${a.to}`).toBe(true);
      });
    }
  });

  afterAll(async () => {
    await db.$disconnect();
  });
});
