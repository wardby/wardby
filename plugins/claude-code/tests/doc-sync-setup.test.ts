import { expect, test } from "claude-code/testing";

import { errorCode } from "../hooks/doc-sync/remote.ts";
import { createSetup, type SetupDeps } from "../hooks/doc-sync/setup.ts";

// The settings question (hooks/doc-sync/setup.ts) with its dependencies handed in: a fake `ask` that plays the
// person, a fake sync that lists the sets, and a store held in a Map. No engine runs.

/** A system prompt a writer agent carries in list_agents' full rows: it must reach nothing the setup shows or stores. */
const PROMPT = "fake_live_FAKE0system0prompt0never0shown";

type Held = { value: unknown; version: number };
function store() {
  const held = new Map<string, Held>();
  return {
    held,
    get: async (key: string) => ({ value: held.get(key)?.value, version: held.get(key)?.version ?? 0 }),
    set: async (key: string, value: unknown, options: { ifVersion: number }) => {
      const version = held.get(key)?.version ?? 0;
      if (options.ifVersion !== version) return { isSet: false, version };
      held.set(key, { value: JSON.parse(JSON.stringify(value)), version: version + 1 });
      return { isSet: true, version: version + 1 };
    },
  };
}

/** A person who answers the questions in order; a question past the list is dismissed (ask rejects). */
function person(...answers: string[]) {
  const asked: { question: string; options: readonly string[]; header?: string }[] = [];
  const queue = [...answers];
  return {
    asked,
    ask: async (question: string, options: { options: readonly string[]; header?: string }) => {
      asked.push({ question, options: options.options, header: options.header });
      const answer = queue.shift();
      if (answer === undefined) throw new Error("The dialog was dismissed");
      return answer;
    },
  };
}

type Folder = {
  folder: string;
  relpath: string;
  set: string;
  issue: string | null;
  owner: string;
  ownerId: string | null;
  writerAgent: string | null;
  changedAt: number;
  session?: string;
};
const TASK: Folder = {
  folder: "/w/.agents/artifacts/feature-x",
  relpath: ".agents/artifacts/feature-x",
  set: "feature-x",
  issue: null,
  owner: "you",
  ownerId: null,
  writerAgent: null,
  changedAt: 0,
};
/** A task folder with a set, by its name; `changedAt` is when its files last changed. */
const named = (name: string, changedAt = 0, over: Partial<Folder> = {}): Folder => ({
  folder: `/w/.agents/artifacts/${name}`,
  relpath: `.agents/artifacts/${name}`,
  set: name,
  issue: null,
  owner: "you",
  ownerId: null,
  writerAgent: null,
  changedAt,
  ...over,
});

/** The writer agents the fake Wardby lists: the person's own, and the PAY team's two. */
const AGENTS = [
  { id: "agent-mine", name: "my-writer", ownerId: "user-me" },
  { id: "agent-pay", name: "pay-doc-writer", ownerId: "prin-pay" },
  { id: "agent-pay-2", name: "pay-notes", ownerId: "prin-pay" },
];

function setup(
  answers: string[],
  over: {
    held?: ReturnType<typeof store>;
    folders?: Folder[];
    /** What the sync says of the set's locked documents: none by default. */
    locked?: { count: number; states: string[] };
    /** What the small model suggests for the set now: nothing by default. */
    suggestion?: { name: string | null; issue: { ref: string } | null };
    /** What the sync says of the set's writer agent: none, and no mix, by default. */
    writer?: { set: { id: string; name: string } | null; isMixed: boolean };
    /** The writer agents Wardby lists for the person. */
    agents?: { id: string; name: string; ownerId: string }[];
    /** Whether the plugin's options take a change (a hook may refuse it): true by default. */
    isConfigSettable?: boolean;
    /** Wardby doesn't answer when the lists are asked: the error code it fails with. */
    listError?: string;
    /** The sync itself fails (the store, Wardby): folders() throws this, or applyChoice() does. */
    syncFails?: { at: "folders" | "applyChoice"; error: Error };
  } = {},
) {
  const who = person(...answers);
  const kept = over.held ?? store();
  const applied: string[] = [];
  const appliedSessions: (string | undefined)[] = [];
  const asked: [string, string | undefined][] = [];
  const suggested: [string, string | undefined][] = [];
  const configured: [string, string][] = [];
  const deps: SetupDeps = {
    ask: who.ask,
    store: kept,
    config: {
      set: async (key, value) => {
        configured.push([key, value]);
        return over.isConfigSettable ?? true;
      },
    },
    remote: {
      whoami: async () => {
        if (over.listError !== undefined) throw Object.assign(new Error(over.listError), { code: over.listError });
        return { id: "user-me", name: "you", teamIds: ["team-pay"] };
      },
      listTeams: async () => [
        { id: "team-pay", principalId: "prin-pay", name: "PAY team", personal: false },
        { id: "team-me", principalId: "user-me", name: "personal:me", personal: true },
      ],
      listWriterAgents: async () => over.agents ?? AGENTS,
    },
    sync: {
      writerAgents: async () => over.writer ?? { set: null, isMixed: false },
      folders: async () => {
        if (over.syncFails?.at === "folders") throw over.syncFails.error;
        return over.folders ?? [];
      },
      locked: async (folder, session) => {
        asked.push([folder, session]);
        return over.locked ?? { count: 0, states: [] };
      },
      applyChoice: async (folder, session) => {
        if (over.syncFails?.at === "applyChoice") throw over.syncFails.error;
        applied.push(folder);
        appliedSessions.push(session);
        return ["applied"];
      },
      suggest: async (folder, session) => {
        suggested.push([folder, session]);
        return over.suggestion ?? { name: null, issue: null };
      },
    },
  };
  return {
    setup: createSetup(deps),
    asked: who.asked,
    store: kept,
    applied,
    appliedSessions,
    lockAsked: asked,
    suggested,
    configured,
  };
}

// /wardby-sync settings

const CHOICE = `docsync/v1/choice:${TASK.folder}`;

const ASK_WHAT = (set: string, issue = "no issue", owner = "you", writer = "no writer agent") =>
  `Set "${set}" is on ${issue}, owned by ${owner}, ${writer}. Change what?`;

test("settings: one set asks no set question; the first question names it, its issue and its owner", async () => {
  const run = setup([], { folders: [TASK] });

  expect(await run.setup.settings()).toEqual({ kind: "dismissed" });

  expect(run.asked.map((q) => q.question)).toEqual([ASK_WHAT("feature-x")]);
  expect(run.asked[0]?.options).toEqual(["Name", "Issue", "Owner", "Writer agent"]);
  expect(run.asked[0]?.header).toBe("Wardby sync");
  const onIssue = setup([], { folders: [{ ...TASK, issue: "jira:DEVXP-9", owner: "PAY team" }] });
  await onIssue.setup.settings();
  expect(onIssue.asked[0]?.question).toBe(ASK_WHAT("feature-x", "DEVXP-9", "PAY team"));
});

test("settings: Esc anywhere keeps everything", async () => {
  for (const answers of [[], ["Name"], ["Issue"]]) {
    const run = setup(answers, { folders: [TASK] });
    expect(await run.setup.settings()).toEqual({ kind: "dismissed" });
    expect(run.store.held.size).toBe(0);
    expect(run.applied).toEqual([]);
  }
});

test("settings: a failure of the sync or the store is reported as failed, not as a dismissed question", async () => {
  // The error's text is never shown: it could carry anything, so only a fixed word comes out.
  const leaky = new Error(`down: ${PROMPT}`);
  const folders = setup([], { folders: [TASK], syncFails: { at: "folders", error: leaky } });
  expect(await folders.setup.settings()).toEqual({ kind: "failed", code: "error" });
  expect(await folders.setup.settings({ set: "Retry budget" })).toEqual({ kind: "failed", code: "error" });

  const coded = new Error("x");
  const applying = setup(["Name", "Renamed", "Yes"], {
    folders: [TASK],
    syncFails: { at: "applyChoice", error: Object.assign(coded, { code: "document_locked" }) },
  });
  expect(await applying.setup.settings()).toEqual({ kind: "failed", code: "document_locked" });
  expect(JSON.stringify(await folders.setup.settings())).not.toContain(PROMPT);
});

test("settings: with no set yet there is nothing to change", async () => {
  const run = setup([]);

  expect(await run.setup.settings()).toEqual({ kind: "nothing" });
  expect(run.asked).toEqual([]);
});

test("settings: a choice that is none of the settings is asked again with a note", async () => {
  const run = setup(["Nonsense", "Name", "Renamed"], { folders: [TASK] });

  await run.setup.settings();

  expect(run.asked[1]?.question).toBe(`Couldn't read "Nonsense": pick one of the choices.\n\n${ASK_WHAT("feature-x")}`);
});

test("settings: a set name is typed, stored as the folder's choice and applied", async () => {
  const run = setup(["Name", "Ship the retry budget"], { folders: [TASK] });

  const result = await run.setup.settings();

  expect(run.asked.map((q) => q.question).slice(1)).toEqual([
    'New name for set "feature-x"? Type the name under Other.',
  ]);
  // The model had nothing to suggest: nothing to offer, so the question keeps to its 2 to 4 choices.
  expect(run.asked[1]?.options).toEqual(["Keep as is", "Cancel"]);
  expect(result).toEqual({
    kind: "changed",
    what: 'The set of .agents/artifacts/feature-x is now named "Ship the retry budget".',
    lines: ["applied"],
  });
  expect(run.store.held.get(CHOICE)?.value).toEqual({ set: "Ship the retry budget" });
  expect(run.applied).toEqual([TASK.folder]);
  // One model call, over the set's files now.
  expect(run.suggested).toEqual([[TASK.folder, undefined]]);
});

test("settings: the name the files suggest is offered when it differs; the person's pick makes the name theirs", async () => {
  const held = store();
  await held.set(CHOICE, { set: "Old", issue: "none", isSuggested: true }, { ifVersion: 0 });
  const picked = setup(["Name", "Retry budget"], {
    folders: [{ ...TASK, set: "Old" }],
    held,
    suggestion: { name: "Retry budget", issue: null },
  });

  expect(await picked.setup.settings()).toMatchObject({
    kind: "changed",
    what: 'The set of .agents/artifacts/feature-x is now named "Retry budget".',
  });
  expect(picked.asked[1]?.question).toBe(
    'New name for set "Old"? Pick the name the files suggest, or type the name under Other.',
  );
  expect(picked.asked[1]?.options).toEqual(["Retry budget", "Keep as is"]);
  // A chosen name is no longer the suggestion; the issue stays.
  expect(held.held.get(CHOICE)?.value).toEqual({ set: "Retry budget", issue: "none" });

  // The suggestion equal to the current name is not offered again.
  const same = setup(["Name"], { folders: [TASK], suggestion: { name: "feature-x", issue: null } });
  await same.setup.settings();
  expect(same.asked[1]?.options).toEqual(["Keep as is", "Cancel"]);
});

test("settings: a name of 101 characters is asked again; Keep as is, Cancel and the same name store nothing", async () => {
  const long = setup(["Name", "x".repeat(101), "Keep as is"], { folders: [TASK] });
  expect(await long.setup.settings()).toEqual({ kind: "kept" });
  expect(long.asked[2]?.question).toBe(
    `Couldn't use "${"x".repeat(60)}…" as a set name: it must be 1 to 100 characters.\n\nNew name for set "feature-x"? Type the name under Other.`,
  );
  for (const answer of ["Keep as is", "Cancel", "feature-x"]) {
    const run = setup(["Name", answer], { folders: [TASK] });
    expect(await run.setup.settings()).toEqual({ kind: "kept" });
    expect(run.store.held.get(CHOICE)).toBeUndefined();
    expect(run.applied).toEqual([]);
  }
});

test("settings: an issue is a typed Jira key or GitHub ref, or no issue", async () => {
  const jira = setup(["Issue", "devxp-9"], { folders: [TASK] });
  expect(await jira.setup.settings()).toMatchObject({
    kind: "changed",
    what: "The set of .agents/artifacts/feature-x goes on jira:DEVXP-9.",
  });
  expect(jira.asked[1]?.question).toBe(
    'Set "feature-x" is on no issue. Which issue should it go on? Type a Jira key or GitHub issue under Other.',
  );
  // Nothing else to offer beside "No issue": padded to two.
  expect(jira.asked[1]?.options).toEqual(["No issue", "Keep as is"]);
  expect(jira.store.held.get(CHOICE)?.value).toEqual({ issue: { ref: "jira:DEVXP-9" } });

  const gh = setup(["Issue", "Acme/App#12"], { folders: [TASK] });
  await gh.setup.settings();
  expect(gh.store.held.get(CHOICE)?.value).toEqual({ issue: { ref: "github:acme/app#12" } });

  const none = setup(["Issue", "No issue"], { folders: [{ ...TASK, issue: "jira:ABC-1" }] });
  await none.setup.settings();
  expect(none.store.held.get(CHOICE)?.value).toEqual({ issue: "none" });

  const unread = setup(["Issue", "my ticket", "No issue"], { folders: [{ ...TASK, issue: "jira:ABC-1" }] });
  await unread.setup.settings();
  expect(unread.asked[2]?.question).toContain(
    `Couldn't read "my ticket" as an issue: type a Jira key like PROJ-1, github:owner/repo#1 or none.`,
  );
});

test("settings: the issue the files name as the goal is offered when it is not the current one", async () => {
  const held = store();
  await held.set(CHOICE, { set: "Keep me", issue: { ref: "jira:DEVXP-9" }, isSuggested: true }, { ifVersion: 0 });
  const suggestion = { name: null, issue: { ref: "jira:ABC-1" } };
  const back = setup(["Issue", "ABC-1"], {
    folders: [{ ...TASK, issue: "jira:DEVXP-9" }],
    held,
    suggestion,
  });

  expect(await back.setup.settings()).toMatchObject({
    kind: "changed",
    what: "The set of .agents/artifacts/feature-x goes on jira:ABC-1.",
  });
  expect(back.asked[1]?.question).toBe(
    'Set "feature-x" is on DEVXP-9. Which issue should it go on? The files name ABC-1 as the goal. Type a Jira key or GitHub issue under Other.',
  );
  expect(back.asked[1]?.options).toEqual(["No issue", "ABC-1"]);
  // Only the issue changed: the name is still the suggestion's.
  expect(held.held.get(CHOICE)?.value).toEqual({ set: "Keep me", issue: { ref: "jira:ABC-1" }, isSuggested: true });

  // Already on that issue: it is not offered again.
  const asked = setup(["Issue"], { folders: [{ ...TASK, issue: "jira:ABC-1" }], suggestion });
  await asked.setup.settings();
  expect(asked.asked[1]?.options).toEqual(["No issue", "Keep as is"]);
});

test("settings: sets come in last-change order, by set name, and a set then asks what to change", async () => {
  const sets = [named("alpha", 100), named("beta", 300), named("gamma", 200)];
  const run = setup(["gamma", "Name", "Gamma two"], { folders: sets });

  const result = await run.setup.settings();

  expect(run.asked[0]?.question).toBe("Which set? Pick one, or type a set name or folder path.");
  expect(run.asked[0]?.options).toEqual(["beta", "gamma", "alpha"]);
  expect(run.asked[1]?.question).toBe(ASK_WHAT("gamma"));
  expect(run.asked[1]?.options).toEqual(["Name", "Issue", "Owner", "Writer agent"]);
  expect(result).toMatchObject({
    kind: "changed",
    what: 'The set of .agents/artifacts/gamma is now named "Gamma two".',
  });
  expect(run.applied).toEqual(["/w/.agents/artifacts/gamma"]);
});

test("settings: sets with no known change come last, by path; more than four offers the four most recent and finds a typed fifth", async () => {
  const sets = [
    named("one", 50),
    named("two", 60),
    named("three", 70),
    named("four", 80),
    named("five", 10),
    named("never-synced", 0),
  ];
  const run = setup(["nowhere", "Five", "Name", "Fifth"], { folders: sets });

  await run.setup.settings();

  expect(run.asked[0]?.options).toEqual(["four", "three", "two", "one"]);
  expect(run.asked[1]?.question).toBe(
    `Couldn't find "nowhere" among the sets: pick one, or type a set name or folder path.\n\nWhich set? Pick one, or type a set name or folder path.`,
  );
  // A typed name matches without regard to case.
  expect(run.asked[2]?.question).toBe(ASK_WHAT("five"));
  expect(run.applied).toEqual(["/w/.agents/artifacts/five"]);

  const byPath = setup(["artifacts/never-synced", "Issue", "No issue"], {
    folders: sets.map((s) => ({ ...s, issue: "jira:A-1" })),
  });
  await byPath.setup.settings();
  expect(byPath.applied).toEqual(["/w/.agents/artifacts/never-synced"]);
});

test("settings: two shown sets with one name are told apart by their folder", async () => {
  const sets = [named("same", 20), named("same", 10, { folder: "/w/.scratch/same", relpath: ".scratch/same" })];
  const run = setup([], { folders: sets });

  await run.setup.settings();

  expect(run.asked[0]?.options).toEqual(["same (.agents/artifacts/same)", "same (.scratch/same)"]);
});

test("settings: nothing a listing or the system prompt held is asked or stored", async () => {
  const run = setup(["Name", "Renamed"], { folders: [TASK] });
  await run.setup.settings();
  expect(JSON.stringify([run.asked, [...run.store.held.entries()]])).not.toContain(PROMPT);
});

// Phase 5: this session's by-session set is offered beside the task folders, and its choice is kept in the session's
// record of the root.
const SESSION_SET: Folder = {
  folder: "/w/docs/superpowers",
  relpath: "docs/superpowers (this session)",
  set: "feature/export",
  issue: "jira:DEVXP-4501",
  owner: "you",
  ownerId: null,
  writerAgent: null,
  changedAt: 500,
  session: "s-me",
};
const ROOT_KEY = "docsync/v1/session-root:/w/docs/superpowers";
const sessionRoot = () => ({
  sessions: {
    "s-me": { label: "feature/export", issue: "jira:DEVXP-4501", setId: "set1", name: "feature/export", lastAt: 1 },
    "s-other": { label: "other", issue: null, setId: "set2", name: "other", lastAt: 1 },
  },
  claims: {},
  files: {},
  suffixes: {},
});
const seeded = () => {
  const held = store();
  held.held.set(ROOT_KEY, { value: sessionRoot(), version: 1 });
  return held;
};

test("settings: with a task folder and this session's set it asks which, listing both by set name", async () => {
  const run = setup(["feature/export", "Name", "Export work"], {
    folders: [TASK, SESSION_SET],
    held: seeded(),
  });

  const result = await run.setup.settings();

  expect(run.asked[0]?.options).toEqual(["feature/export", "feature-x"]);
  expect(run.asked[1]?.question).toBe(ASK_WHAT("feature/export", "DEVXP-4501"));
  expect(run.asked[2]?.options).toEqual(["Keep as is", "Cancel"]);
  // The model is asked about this session's files.
  expect(run.suggested).toEqual([["/w/docs/superpowers", "s-me"]]);
  expect(result).toEqual({
    kind: "changed",
    what: 'The set of docs/superpowers (this session) is now named "Export work".',
    lines: ["applied"],
  });
  // The choice goes in this session's record, not in a choice:<folder> key; another session's record is untouched.
  const stored = run.store.held.get(ROOT_KEY)?.value as ReturnType<typeof sessionRoot> & {
    sessions: Record<string, { choice?: unknown }>;
  };
  expect(stored.sessions["s-me"]?.choice).toEqual({ set: "Export work" });
  expect(stored.sessions["s-other"]).toEqual(sessionRoot().sessions["s-other"]);
  expect([...run.store.held.keys()]).toEqual([ROOT_KEY]);
  expect(run.applied).toEqual(["/w/docs/superpowers"]);
  expect(run.appliedSessions).toEqual(["s-me"]);
});

test("settings: the only set being this session's, its issue is stored", async () => {
  const run = setup(["Issue", "DEVXP-9"], {
    folders: [SESSION_SET],
    held: seeded(),
  });

  const result = await run.setup.settings();

  expect(run.asked.map((q) => q.question)).toEqual([
    ASK_WHAT("feature/export", "DEVXP-4501"),
    'Set "feature/export" is on DEVXP-4501. Which issue should it go on? Type a Jira key or GitHub issue under Other.',
  ]);
  expect(result).toMatchObject({
    kind: "changed",
    what: "The set of docs/superpowers (this session) goes on jira:DEVXP-9.",
  });
  const choice = () =>
    (run.store.held.get(ROOT_KEY)?.value as { sessions: Record<string, { choice?: unknown }> }).sessions["s-me"]
      ?.choice;
  expect(choice()).toEqual({ issue: { ref: "jira:DEVXP-9" } });
});

test("settings: a session set whose record is gone from the store fails with a code instead of storing", async () => {
  const run = setup(["Name", "Export work"], { folders: [SESSION_SET] });

  const result = await run.setup.settings();

  expect(result).toEqual({ kind: "failed", code: "error" });
  expect(run.applied).toEqual([]);
  expect(run.store.held.size).toBe(0);
});

// Phase 6: a set with a locked document keeps its name.
test("settings: a set with locked documents is refused when Name is chosen; its issue still changes", async () => {
  const run = setup(["Name"], {
    folders: [TASK],
    locked: { count: 2, states: ["archived", "approved"] },
  });

  const result = await run.setup.settings();

  expect(result).toEqual({
    kind: "refused",
    what: 'Set "feature-x" keeps its name: 2 of its documents are approved or archived.',
  });
  expect(run.asked.map((q) => q.question)).toEqual([ASK_WHAT("feature-x")]);
  expect(run.lockAsked).toEqual([[TASK.folder, undefined]]);
  expect(run.store.held.size).toBe(0);
  expect(run.applied).toEqual([]);

  const issue = setup(["Issue", "DEVXP-9"], {
    folders: [TASK],
    locked: { count: 2, states: ["approved"] },
  });
  expect(await issue.setup.settings()).toMatchObject({ kind: "changed" });
  expect(issue.lockAsked).toEqual([]);
});

test("settings: this session's by-session set asks about its own documents, and one document is worded in the singular", async () => {
  const run = setup(["Name"], {
    folders: [SESSION_SET],
    held: seeded(),
    locked: { count: 1, states: ["rejected"] },
  });

  expect(await run.setup.settings()).toEqual({
    kind: "refused",
    what: 'Set "feature/export" keeps its name: 1 of its documents is rejected.',
  });
  expect(run.lockAsked).toEqual([["/w/docs/superpowers", "s-me"]]);
});

// Phase 13: a set's writer agent, for all its documents.

const MINE = { id: "agent-mine", name: "my-writer" };
const PAY = { id: "agent-pay", name: "pay-doc-writer" };

test("settings: Writer agent offers the person's agents and No writer agent; the choice is stored for the leader", async () => {
  const run = setup(["Writer agent", "my-writer"], { folders: [TASK] });

  const result = await run.setup.settings();

  expect(run.asked[1]?.question).toBe(
    'Set "feature-x" has no writer agent. Which writer agent should all its documents have? Pick one, or type a name under Other.',
  );
  // The person's own first (the set is theirs), then the PAY team's, three in all, and the way to none.
  expect(run.asked[1]?.options).toEqual(["my-writer", "pay-doc-writer", "pay-notes", "No writer agent"]);
  expect(result).toEqual({
    kind: "changed",
    what: "The writer agent of the set of .agents/artifacts/feature-x is now my-writer.",
    lines: ["applied"],
  });
  expect(run.store.held.get(CHOICE)?.value).toEqual({ writerAgent: MINE });
  expect(run.applied).toEqual([TASK.folder]);
});

test("settings: a team's set offers that team's agents first, and at most three", async () => {
  const agents = [...AGENTS, { id: "agent-pay-3", name: "pay-extra", ownerId: "prin-pay" }];
  const run = setup(["Writer agent"], { folders: [{ ...TASK, owner: "PAY team", ownerId: "prin-pay" }], agents });

  await run.setup.settings();

  expect(run.asked[1]?.options).toEqual(["pay-doc-writer", "pay-notes", "pay-extra", "No writer agent"]);
});

test("settings: No writer agent stores none; a typed name is read against the listed agents", async () => {
  const none = setup(["Writer agent", "No writer agent"], {
    folders: [{ ...TASK, writerAgent: "my-writer" }],
    writer: { set: MINE, isMixed: false },
  });
  expect(await none.setup.settings()).toMatchObject({
    kind: "changed",
    what: expect.stringContaining("no writer agent"),
  });
  expect(none.asked[0]?.question).toBe(ASK_WHAT("feature-x", "no issue", "you", "writer agent my-writer"));
  expect(none.store.held.get(CHOICE)?.value).toEqual({ writerAgent: null });

  const typed = setup(["Writer agent", "Pay-Doc-Writer"], { folders: [TASK] });
  await typed.setup.settings();
  expect(typed.store.held.get(CHOICE)?.value).toEqual({ writerAgent: PAY });

  // A name nobody lists is asked again, and what was typed is not stored.
  const unknown = setup(["Writer agent", "no-such-agent", "pay-doc-writer"], { folders: [TASK] });
  await unknown.setup.settings();
  expect(unknown.asked[2]?.question).toContain('Couldn\'t find a writer agent named "no-such-agent"');
  expect(unknown.store.held.get(CHOICE)?.value).toEqual({ writerAgent: PAY });
});

test("settings: the set's own writer agent again changes nothing; when its documents differ (mixed), it links them all", async () => {
  const same = setup(["Writer agent", "my-writer"], {
    folders: [{ ...TASK, writerAgent: "my-writer" }],
    writer: { set: MINE, isMixed: false },
  });
  expect(await same.setup.settings()).toEqual({ kind: "kept" });
  expect(same.store.held.has(CHOICE)).toBe(false);
  expect(same.applied).toEqual([]);

  const mixed = setup(["Writer agent", "my-writer"], {
    folders: [{ ...TASK, writerAgent: "my-writer" }],
    writer: { set: MINE, isMixed: true },
  });
  const result = await mixed.setup.settings();
  expect(mixed.asked[0]?.question).toBe(ASK_WHAT("feature-x", "no issue", "you", "writer agent mixed"));
  expect(result).toMatchObject({ kind: "changed" });
  expect(mixed.store.held.get(CHOICE)?.value).toEqual({ writerAgent: MINE });
});

test("settings: Esc at the writer agent question changes nothing; a failed listing says so", async () => {
  const esc = setup(["Writer agent"], { folders: [TASK] });
  expect(await esc.setup.settings()).toEqual({ kind: "dismissed" });
  expect(esc.store.held.has(CHOICE)).toBe(false);

  const down = setup(["Writer agent"], { folders: [TASK], listError: "unreachable" });
  expect(await down.setup.settings()).toEqual({ kind: "failed", code: "unreachable" });
  expect(down.store.held.has(CHOICE)).toBe(false);
});

// Phase 14: a set's owner.

const PAY_OWNER = { id: "prin-pay", name: "PAY team" };
const ME_OWNER = { id: "user-me", name: "you" };

test("settings: Owner offers you and your teams, asks to confirm, and stores the owner for the leader", async () => {
  const run = setup(["Owner", "PAY team", "Yes"], { folders: [TASK] });

  const result = await run.setup.settings();

  expect(run.asked[1]?.question).toBe(
    'Set "feature-x" is owned by you. Who should own it? Pick one, or type a team\'s name under Other.',
  );
  expect(run.asked[1]?.options).toEqual(["you", "PAY team"]);
  expect(run.asked[2]?.question).toBe(
    'Move set "feature-x" to PAY team? All its documents move with it, and everyone in PAY team can manage them.',
  );
  expect(run.asked[2]?.options).toEqual(["Yes", "No"]);
  expect(result).toEqual({
    kind: "changed",
    what: "The set of .agents/artifacts/feature-x moves to PAY team.",
    lines: ["applied"],
  });
  expect(run.store.held.get(CHOICE)?.value).toEqual({ owner: PAY_OWNER });
  expect(run.applied).toEqual([TASK.folder]);
});

test("settings: Owner's confirm No or Esc, and the owner it already has, change nothing", async () => {
  const no = setup(["Owner", "PAY team", "No"], { folders: [TASK] });
  expect(await no.setup.settings()).toEqual({ kind: "kept" });
  expect(no.store.held.has(CHOICE)).toBe(false);

  const esc = setup(["Owner", "PAY team"], { folders: [TASK] });
  expect(await esc.setup.settings()).toEqual({ kind: "dismissed" });
  expect(esc.store.held.has(CHOICE)).toBe(false);

  const same = setup(["Owner", "you"], { folders: [TASK] });
  expect(await same.setup.settings()).toEqual({ kind: "kept" });
  expect(same.asked).toHaveLength(2);

  const theirs = setup(["Owner", "pay team"], { folders: [{ ...TASK, owner: "PAY team", ownerId: "prin-pay" }] });
  expect(await theirs.setup.settings()).toEqual({ kind: "kept" });
});

test("settings: a name nobody lists is asked again; moving to yourself is said plainly", async () => {
  const run = setup(["Owner", "no such team", "you", "Yes"], {
    folders: [{ ...TASK, owner: "PAY team", ownerId: "prin-pay" }],
  });

  const result = await run.setup.settings();

  expect(run.asked[2]?.question).toContain('Couldn\'t find "no such team" among you and your teams');
  expect(run.asked[3]?.question).toBe('Move set "feature-x" to you? All its documents move with it.');
  expect(result).toMatchObject({ kind: "changed", what: "The set of .agents/artifacts/feature-x moves to you." });
  expect(run.store.held.get(CHOICE)?.value).toEqual({ owner: ME_OWNER });
});

test("settings: a writer agent the new owner doesn't own is asked about right away, and stored with the owner", async () => {
  const mine = { id: "agent-mine", name: "my-writer" };
  const run = setup(["Owner", "PAY team", "Yes", "pay-doc-writer"], {
    folders: [{ ...TASK, writerAgent: "my-writer" }],
    writer: { set: mine, isMixed: false },
  });

  const result = await run.setup.settings();

  expect(run.asked[3]?.question).toContain("Writer agent my-writer isn't PAY team's.");
  expect(run.asked[3]?.options).toEqual(["pay-doc-writer", "pay-notes", "No writer agent", "Keep as is"]);
  expect(result).toMatchObject({
    kind: "changed",
    what: "The set of .agents/artifacts/feature-x moves to PAY team. Its writer agent is now pay-doc-writer.",
  });
  expect(run.store.held.get(CHOICE)?.value).toEqual({ owner: PAY_OWNER, writerAgent: PAY });

  // Keep as is stores only the owner: the leader tries the writer agent, and removes it if the team can't run it.
  const keep = setup(["Owner", "PAY team", "Yes", "Keep as is"], {
    folders: [{ ...TASK, writerAgent: "my-writer" }],
    writer: { set: mine, isMixed: false },
  });
  await keep.setup.settings();
  expect(keep.store.held.get(CHOICE)?.value).toEqual({ owner: PAY_OWNER });

  // No writer agent stores none; a writer agent the new owner owns is not asked about.
  const none = setup(["Owner", "PAY team", "Yes", "No writer agent"], {
    folders: [{ ...TASK, writerAgent: "my-writer" }],
    writer: { set: mine, isMixed: false },
  });
  await none.setup.settings();
  expect(none.store.held.get(CHOICE)?.value).toEqual({ owner: PAY_OWNER, writerAgent: null });
  const owned = setup(["Owner", "PAY team", "Yes"], {
    folders: [{ ...TASK, writerAgent: "pay-doc-writer" }],
    writer: { set: PAY, isMixed: false },
  });
  await owned.setup.settings();
  expect(owned.asked).toHaveLength(3);
  expect(owned.store.held.get(CHOICE)?.value).toEqual({ owner: PAY_OWNER });
});

// Phase 15: Claude proposes an owner, a writer agent, or the defaults new sets get.

test("a proposed owner and writer agent for a set are one question; Yes stores both for the leader", async () => {
  const run = setup(["Yes"], { folders: [TASK] });

  const result = await run.setup.settings({ owner: "PAY team", writerAgent: "pay-doc-writer" });

  expect(run.asked.map((q) => q.question)).toEqual([
    "Claude proposes to move the set of .agents/artifacts/feature-x to PAY team and put the set of .agents/artifacts/feature-x on writer agent pay-doc-writer. Its documents move with it. Go ahead?",
  ]);
  expect(result).toEqual({
    kind: "changed",
    what: "The set of .agents/artifacts/feature-x moves to PAY team. The writer agent of the set of .agents/artifacts/feature-x is now pay-doc-writer.",
    lines: ["applied"],
  });
  expect(run.store.held.get(CHOICE)?.value).toEqual({ owner: PAY_OWNER, writerAgent: PAY });
});

test("a proposal's owner or writer agent that Wardby doesn't list is refused before any question", async () => {
  const run = setup(["Yes"], { folders: [TASK] });

  const owner = await run.setup.settings({ owner: "Nobody team" });
  const agent = await run.setup.settings({ writerAgent: "ghost-writer" });

  expect(owner).toEqual({ kind: "refused", what: '"Nobody team" is not you or one of your teams.' });
  expect(agent).toEqual({ kind: "refused", what: '"ghost-writer" is not a writer agent you can run.' });
  expect(run.asked).toEqual([]);
  expect(run.store.held.has(CHOICE)).toBe(false);
});

test("a proposed writer agent of none, No, and what the person types under Other", async () => {
  const none = setup(["Yes"], { folders: [TASK] });
  expect(await none.setup.settings({ writerAgent: "none" })).toMatchObject({
    kind: "changed",
    what: "The set of .agents/artifacts/feature-x has no writer agent now.",
  });
  expect(none.store.held.get(CHOICE)?.value).toEqual({ writerAgent: null });

  const no = setup(["No"], { folders: [TASK] });
  expect(await no.setup.settings({ owner: "PAY team" })).toEqual({ kind: "kept" });
  expect(no.store.held.has(CHOICE)).toBe(false);

  const typed = setup(["my-writer"], { folders: [TASK] });
  await typed.setup.settings({ writerAgent: "pay-doc-writer" });
  expect(typed.store.held.get(CHOICE)?.value).toEqual({ writerAgent: MINE });
  const unread = setup(["nonsense"], { folders: [TASK] });
  expect(await unread.setup.settings({ owner: "PAY team" })).toEqual({ kind: "unread", answer: "nonsense" });
});

test("defaults: true writes the options only after Yes, as names; No and Esc write nothing", async () => {
  const yes = setup(["Yes"], { folders: [TASK] });
  const result = await yes.setup.settings({ defaults: true, owner: "PAY team", writerAgent: "pay-doc-writer" });
  expect(yes.asked.map((q) => q.question)).toEqual([
    "Claude proposes to make PAY team the default owner and pay-doc-writer the default writer agent for new sets. Go ahead?",
  ]);
  expect(yes.configured).toEqual([
    ["defaultOwner", "PAY team"],
    ["defaultWriterAgent", "pay-doc-writer"],
  ]);
  expect(result).toEqual({
    kind: "changed",
    what: "New sets now get owner PAY team and writer agent pay-doc-writer.",
    lines: [],
  });
  // No set, no choice: the defaults touch no set.
  expect(yes.store.held.size).toBe(0);
  expect(yes.applied).toEqual([]);

  const no = setup(["No"], { folders: [TASK] });
  expect(await no.setup.settings({ defaults: true, owner: "PAY team" })).toEqual({ kind: "kept" });
  const esc = setup([], { folders: [TASK] });
  expect(await esc.setup.settings({ defaults: true, owner: "PAY team" })).toEqual({ kind: "dismissed" });
  expect([...no.configured, ...esc.configured]).toEqual([]);
});

test("defaults: me and none clear the options; they work with no set yet", async () => {
  const run = setup(["Yes"]);

  const result = await run.setup.settings({ defaults: true, owner: "me", writerAgent: "none" });

  expect(run.configured).toEqual([
    ["defaultOwner", ""],
    ["defaultWriterAgent", ""],
  ]);
  expect(result).toMatchObject({ kind: "changed", what: "New sets now get owner you and no writer agent." });
});

test("defaults: a refused option write is a failure; a mixed-up proposal is refused with its reason", async () => {
  const refusedWrite = setup(["Yes"], { isConfigSettable: false });
  expect(await refusedWrite.setup.settings({ defaults: true, owner: "PAY team" })).toEqual({
    kind: "failed",
    code: "config_refused",
  });
  const run = setup(["Yes"], { folders: [TASK] });
  expect(await run.setup.settings({ defaults: true, owner: "PAY team", set: "X" })).toMatchObject({ kind: "refused" });
  expect(await run.setup.settings({ defaults: true })).toMatchObject({ kind: "refused" });
  expect(await run.setup.settings({ defaults: true, owner: "Nobody team" })).toEqual({
    kind: "refused",
    what: '"Nobody team" is not you or one of your teams.',
  });
  expect(run.asked).toEqual([]);
  expect(run.configured).toEqual([]);
});

test("a writer agent the server can't find, or the person can't use, reads as agent_unavailable; its id is not kept", () => {
  const gone = new Error('create_document: Agent "agt_fake_ID_1" not found.');
  const noAccess = new Error(
    'create_document: Agent "agt_fake_ID_1": you have no access to this agent (access: none).',
  );
  expect(errorCode("create_document", gone)).toBe("agent_unavailable");
  expect(errorCode("create_document", noAccess)).toBe("agent_unavailable");
  // Another failure with the same start is not it: a level of access, or a document.
  expect(
    errorCode(
      "create_document",
      new Error('create_document: Agent "x": this needs write access; you have read access.'),
    ),
  ).toBe("error");
  expect(errorCode("create_document", new Error("create_document: Something else"))).toBe("error");
});
