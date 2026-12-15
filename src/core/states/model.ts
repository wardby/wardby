/**
 * The clean state model's one state function and one action function. Every surface (document page, Work card,
 * Projects, MCP) reads a stage's state, its three facts (done, who has it, is someone working), its markers and the
 * actions it offers from here, so no two surfaces can disagree. Pure: facts in, a view out; loading the facts from the
 * database is the caller's job.
 *
 * Levels: a project holds stages; a stage holds a set of documents; state lives on the project (stored), the stage
 * (computed here from its counted documents and stored facts) and the document (its own review lifecycle).
 */

/** A document's own review lifecycle. How its stage or project ended is not a document fact. */
export type DocumentState =
  | "being_written"
  | "being_revised"
  | "in_review"
  | "changes_asked"
  | "approved"
  | "not_chosen"
  | "archived"
  // An option of an options stage before its stage chooses, and the option it chose (never reviewed).
  | "option"
  | "chosen"
  // In a set whose stage does not count it: an older document, a note, a side draft. Never reviewed.
  | "content";

export type StageState =
  | "not_run"
  | "being_written"
  | "being_revised"
  | "changes_asked"
  | "in_review"
  | "choosing"
  | "waiting_on_children"
  | "approved"
  | "moved_on"
  | "last_stage_done"
  | "ended";

export type ProjectState = "open" | "parked" | "done" | "ended";
export type StageShape = "single" | "options" | "bundle" | "children";
export type StageOutcome = "moved_on" | "last_done" | "ended";
export type Verdict = "approved" | "changes_requested";

export interface DocumentFacts {
  id: string;
  /** As stored: draft | in_review | changes_requested | approved | archived. */
  reviewState: string;
  version: number;
  /** The newest run writing this document, if any. */
  run: { agent: string; status: "pending" | "running" | "succeeded" | "failed"; startedAt?: Date } | null;
  /** The reviewers asked on the current version and their verdict on it, in the order they were asked. */
  reviewers: { id: string; name: string; verdict: Verdict | null }[];
  /**
   * An option of a set, or a plan document: rejecting one takes it out of its set (it lost a choice, or left the
   * plan). Any other rejected document goes back for a redo.
   */
  option?: boolean;
  /** The current version was approved without waiting: by whom, and the reviewers it skipped. */
  forced?: { by: string; skipped: string[] };
  /** The current version was rejected (it goes back for a redo): by whom. */
  rejectedBy?: string;
  /** Open comment threads on the current version (absent: none). */
  openThreads?: number;
}

export interface StageMarkerFacts {
  /**
   * An earlier stage changed after this one started: which, and its counted document's version (null when it has
   * none). `approvedAt`: when that stage's new version was approved, if it has been since. `applying` (set by
   * stageView): a live run on this stage started after that approval, bringing it up to date (Being updated).
   */
  update: { from: string; version: number | null; approvedAt?: Date | null; applying?: boolean } | null;
  /** The project is parked. */
  parked: { until: Date | null; by: string } | null;
  /** The stage's set joined the project with a different issue, and its owner has not confirmed which applies. */
  issueToConfirm: { set: string; project: string | null } | null;
}

export interface StageFacts {
  shape: StageShape;
  /** False before the project's start stage or when skipped: Not run. */
  started: boolean;
  outcome: StageOutcome | null;
  nextStageLabel: string | null;
  chosenDocumentId: string | null;
  /** The counted documents (section 4): the current one, an options stage's overview, a bundle's plan documents. */
  counted: DocumentFacts[];
  /** An options stage's options (read and compared, never counted). */
  options: DocumentFacts[];
  /** A children stage's child projects. */
  children: ProjectState[];
  owner: { id: string; name: string };
  /** The project's router, by name. */
  router: string | null;
  markers: StageMarkerFacts;
  /** A set in no project (made before projects, or never handed to a router): approved is the end of it. */
  loose?: boolean;
  /**
   * An explicit router's run after the approval started nothing and did not say the work is done (docs/states.md "How
   * a router finishes"): the stage waits, on the reason the router gave (stored redacted), or none. Absent or null:
   * not waiting. Read only while the stage is approved.
   */
  waiting?: { reason: string | null } | null;
  /** Who ended the stage and how, when its outcome is `ended` (stored on the project). */
  ended?: { by: string; kind: "stopped" | "marked_done"; reason: string | null } | null;
  /**
   * The stage's project's state (absent: open, or no project). A done or ended project is closed: its stages keep
   * their stored outcomes and offer nothing; the project's own Reopen comes first.
   */
  projectState?: ProjectState;
}

export interface Facts {
  done: boolean;
  /** Who has the work, by name; empty for nobody. */
  holder: string[];
  /**
   * The same holders in the same order, by id: a reviewer's or the owner's principal (or guest) id; an agent or router,
   * which has no id here, by its name. For matching a viewer exactly ("waiting on me"); never shown.
   */
  holderIds: string[];
  working: boolean;
}

/**
 * Whether the work waits on this viewer: the one rule for "waiting for me" (docs/states.md "Has it"), for Waiting for
 * me, the Review tab's next step and its notification. True when the viewer is one of who has it (a reviewer who
 * still owes a verdict, the agent or router by name never matches a person), or acts for the owner while the owner
 * has it. A reviewer whose verdict on the current version is given is not waited on: in review, only the reviewers
 * without one have it.
 */
export function waitsOn(
  facts: Pick<Facts, "holderIds">,
  ownerId: string,
  viewer: { id: string | null; actsForOwner: boolean },
): boolean {
  if (viewer.id !== null && facts.holderIds.includes(viewer.id)) return true;
  return viewer.actsForOwner && ownerId !== "" && facts.holderIds.includes(ownerId);
}

/** The facts as they leave the server: holder ids are for matching on the server only, never sent. */
export type ShownFacts = Omit<Facts, "holderIds">;

export const shownFacts = (f: Facts): ShownFacts => ({ done: f.done, holder: f.holder, working: f.working });

export interface StageView {
  state: StageState;
  facts: Facts;
  markers: { runFailed: boolean } & StageMarkerFacts;
  nextStageLabel: string | null;
  optionCount: number;
  /** The document the state is about (the first counted one in that state): its version and its reviews. */
  version: number;
  review: { approved: number; total: number };
  /** Reviewers who asked for changes on that document's current version. */
  askedBy: string[];
  /** Reviewers who still owe a verdict on it. */
  waitingFor: string[];
  /** The agent writing it, when one is. */
  writer: string | null;
  /** Open comment threads on the version being revised: they go to the writer with the changes asked. */
  openThreads: number;
  /** An approved stage's document was approved without waiting: by whom, and who was skipped. */
  forced: { by: string; skipped: string[] } | null;
  owner: string;
  router: string | null;
  ended: StageFacts["ended"];
  children: { done: number; total: number };
  /** The stage's project is done or ended: no review or stage action is offered until the project is reopened. */
  projectClosed: boolean;
  /** An approved stage whose explicit router is waiting: on its reason, or none given (docs/states.md). */
  waiting: { reason: string | null } | null;
}

const LIVE = new Set(["pending", "running"]);

/** Whether a parked stage's date has come: then its owner has it again. No date: never. */
export const parkDue = (parked: { until: Date | null }, now: Date): boolean =>
  parked.until !== null && parked.until.getTime() <= now.getTime();

/** A document's state. `stage.chosenDocumentId` is passed for an options stage's options only. */
export function documentState(d: DocumentFacts, stage?: { chosenDocumentId: string | null }): DocumentState {
  if (d.reviewState === "archived") return "archived";
  // An option that lost a choice is stored rejected: it reads as not chosen. Any other rejected document goes back
  // for a redo (docs/states.md "a document is rejected"): there is no rejected state.
  if (d.reviewState === "rejected") return stage || d.option ? "not_chosen" : "changes_asked";
  // An option of an options stage is never reviewed: Option until its stage chooses, then Chosen or Not chosen.
  if (stage) return !stage.chosenDocumentId ? "option" : stage.chosenDocumentId === d.id ? "chosen" : "not_chosen";
  switch (d.reviewState) {
    case "approved":
      return "approved";
    case "in_review":
      return "in_review";
    case "changes_requested":
      return d.run && LIVE.has(d.run.status) ? "being_revised" : "changes_asked";
    default:
      return d.version > 1 ? "being_revised" : "being_written";
  }
}

/** The combine rule's order, worst first. */
const WORST_FIRST: DocumentState[] = ["being_written", "being_revised", "changes_asked", "in_review", "approved"];

const CLOSED = new Set<StageState>(["moved_on", "last_stage_done", "ended"]);
const NO_MARKERS: StageMarkerFacts = { update: null, parked: null, issueToConfirm: null };

/**
 * The stage's state, facts and markers. `now` decides only whether a parked stage's date has come (spec section 5):
 * then it is back with its owner.
 */
export function stageView(s: StageFacts, now: Date = new Date()): StageView {
  const counted = s.counted
    .map((d) => ({ d, state: documentState(d) }))
    .filter((c) => c.state !== "archived" && c.state !== "not_chosen");
  const projectClosed = s.projectState === "done" || s.projectState === "ended";
  const state = combine(s, counted, projectClosed);
  const open = !CLOSED.has(state) && !projectClosed;
  const writing = counted.find((c) => c.state === state && (state === "being_written" || state === "being_revised"));
  const runFailed = open && writing?.d.run?.status === "failed";
  const markers = { runFailed, ...(open ? s.markers : NO_MARKERS) };
  if (markers.update) {
    const approvedAt = markers.update.approvedAt;
    const run = counted.find((c) => c.d.run && LIVE.has(c.d.run.status))?.d.run;
    markers.update = { ...markers.update, applying: !!(approvedAt && run?.startedAt && run.startedAt > approvedAt) };
  }
  const focus = (counted.find((c) => c.state === state) ?? counted[0])?.d ?? null;
  const reviewers = focus?.reviewers ?? [];
  return {
    state,
    facts: projectClosed
      ? { done: true, ...NOBODY, working: false }
      : facts(s, state, counted, writing?.d ?? null, markers, now),
    markers,
    nextStageLabel: s.nextStageLabel,
    optionCount: s.options.length,
    // While revising, the version being written: the next one until the run publishes it.
    version:
      state === "being_revised" && focus?.reviewState === "changes_requested"
        ? focus.version + 1
        : (focus?.version ?? 1),
    review: { approved: reviewers.filter((r) => r.verdict === "approved").length, total: reviewers.length },
    askedBy: [
      ...reviewers.filter((r) => r.verdict === "changes_requested").map((r) => r.name),
      ...(state === "changes_asked" && focus?.rejectedBy ? [focus.rejectedBy] : []),
    ],
    waitingFor: reviewers.filter((r) => r.verdict === null).map((r) => r.name),
    // A writer only while its run is live: a run that ended (or a person drafting) leaves nobody writing.
    writer: writing?.d.run && LIVE.has(writing.d.run.status) ? writing.d.run.agent : null,
    forced: state === "approved" ? (focus?.forced ?? null) : null,
    openThreads: focus?.openThreads ?? 0,
    owner: s.owner.name,
    router: s.router,
    ended: s.ended ?? null,
    children: { done: s.children.filter((c) => c === "done" || c === "ended").length, total: s.children.length },
    projectClosed,
    waiting: routerWaiting(s, state, projectClosed),
  };
}

/** The router's wait, while it holds: an approved stage of an open project (never a set in no project). */
function routerWaiting(s: StageFacts, state: StageState, projectClosed: boolean): StageView["waiting"] {
  return state === "approved" && !projectClosed && !s.loose && s.waiting ? { reason: s.waiting.reason } : null;
}

function combine(
  s: StageFacts,
  counted: { d: DocumentFacts; state: DocumentState }[],
  projectClosed: boolean,
): StageState {
  if (!s.started) return "not_run";
  if (s.outcome === "ended") return "ended";
  // A closed project's stages keep their stored outcomes: nothing in them reopens while the project is done or ended
  // (review actions are refused, project_closed), so no stage reads open under a closed project.
  if (projectClosed && s.outcome === "moved_on") return "moved_on";
  if (projectClosed && s.outcome === "last_done") return "last_stage_done";
  let worst: StageState;
  if (s.shape === "children") {
    // Check 6: never done by its children; the router, asked after each child project finishes, moves it on (the
    // stored moved-on outcome, check 4) or starts nothing more (last done, check 5).
    if (s.outcome === "moved_on") return "moved_on";
    if (s.outcome === "last_done") return "last_stage_done";
    return "waiting_on_children";
  } else if (counted.length === 0) {
    // Nothing counted (its current document archived, say): a stored moved-on or last-done outcome still stands.
    if (s.outcome === "moved_on") return "moved_on";
    if (s.outcome === "last_done") return "last_stage_done";
    worst = "being_written";
  } else {
    worst = (WORST_FIRST.find((w) => counted.some((c) => c.state === w)) ?? "being_written") as StageState;
  }
  // A stored moved-on or last-done outcome holds while the stage is still approved. A late change of mind or a
  // reopen brings its document back into review, and the stage reads that open state again (spec section 3).
  if (worst === "approved" && s.outcome === "moved_on") return "moved_on";
  if (worst === "approved" && s.outcome === "last_done") return "last_stage_done";
  if (worst === "approved" && s.shape === "options" && s.chosenDocumentId === null) return "choosing";
  return worst;
}

function owing(counted: { d: DocumentFacts; state: DocumentState }[], state: DocumentState): Holders {
  const seen = new Map<string, string>();
  for (const c of counted) {
    if (c.state !== state) continue;
    for (const r of c.d.reviewers) if (r.verdict === null && !seen.has(r.id)) seen.set(r.id, r.name);
  }
  // Every id counts (two reviewers may share a name); names are listed once each.
  const holder: string[] = [];
  const holderIds: string[] = [];
  for (const [id, name] of seen) {
    holderIds.push(id);
    if (holder.includes(name)) continue;
    holder.push(name);
  }
  return { holder, holderIds };
}

interface Holders {
  holder: string[];
  holderIds: string[];
}

const NOBODY: Holders = { holder: [], holderIds: [] };

function facts(
  s: StageFacts,
  state: StageState,
  counted: { d: DocumentFacts; state: DocumentState }[],
  writing: DocumentFacts | null,
  markers: StageView["markers"],
  now: Date,
): Facts {
  if (CLOSED.has(state) || (s.loose && state === "approved")) return { done: true, ...NOBODY, working: false };
  const owner: Holders = { holder: [s.owner.name], holderIds: [s.owner.id] };
  // Parked work leaves everyone's Waiting for me; on or after its date it comes back to the owner ("pick it up or
  // extend"). It never restarts by itself.
  if (markers.parked) return { done: false, ...(parkDue(markers.parked, now) ? owner : NOBODY), working: false };
  if (markers.runFailed) return { done: false, ...owner, working: false };
  // The owner settles which issue applies; whether someone is working stays the state's own.
  if (markers.issueToConfirm) {
    return { ...facts(s, state, counted, writing, { ...markers, issueToConfirm: null }, now), ...owner };
  }
  // Being updated: the agent bringing it up to date has it and is working, whatever the state (docs/states.md markers).
  if (markers.update?.applying) {
    const agent = counted.find((c) => c.d.run && LIVE.has(c.d.run.status))?.d.run?.agent;
    if (agent) return { done: false, holder: [agent], holderIds: [agent], working: true };
  }
  const router: Holders = s.router ? { holder: [s.router], holderIds: [s.router] } : NOBODY;
  switch (state) {
    case "being_written":
    case "being_revised": {
      // No live run (it ended, or a person is drafting): the owner has it and nobody is working.
      const agent = writing?.run && LIVE.has(writing.run.status) ? writing.run.agent : null;
      return agent
        ? { done: false, holder: [agent], holderIds: [agent], working: true }
        : { done: false, ...owner, working: false };
    }
    case "in_review":
      return { done: false, ...owing(counted, "in_review"), working: false };
    case "changes_asked":
      // It goes back for the next version at once, without waiting for the reviewers left (docs/states.md "When a
      // reviewer asks for changes"): the router has it.
      return { done: false, ...router, working: false };
    case "choosing":
      return { done: false, ...owner, working: false };
    case "approved":
      // An explicit router is waiting on a requirement after the approval: the owner has it, and nobody is working.
      if (routerWaiting(s, state, false)) return { done: false, ...owner, working: false };
      return { done: false, ...router, working: router.holder.length > 0 };
    default:
      return { done: false, ...NOBODY, working: false };
  }
}

export type Action =
  | "run_now"
  /** The project's Stop (projects/actions.ts updateProject), offered on every open stage. */
  | "stop"
  | "change_reviewers"
  | "approve"
  | "request_changes"
  | "approve_without_waiting"
  | "change_my_verdict"
  | "choose_option"
  | "ask_for_new_options"
  | "reopen"
  | "choose_this_instead"
  /** An option's own page, while its options stage is Choosing (docs/states.md "Option, not chosen yet"). */
  | "choose_this_option"
  | "unarchive"
  | "retry"
  | "not_needed"
  | "unpark"
  | "change_park_date"
  | "use_project_issue"
  | "switch_project_issue";

export interface Viewer {
  isOwner: boolean;
  /** Set when the viewer was asked to review the stage's counted document: their verdict on the current version. */
  reviewer?: { verdict: Verdict | null; finalApprover: boolean } | null;
}

const OWNER_ACTIONS: Record<StageState, Action[]> = {
  not_run: ["run_now"],
  being_written: ["stop"],
  being_revised: ["stop"],
  in_review: ["change_reviewers", "stop"],
  changes_asked: ["stop"],
  choosing: ["choose_option", "ask_for_new_options", "stop"],
  waiting_on_children: ["stop"],
  // The router is choosing: the owner may still stop the project.
  approved: ["stop"],
  moved_on: ["reopen"],
  last_stage_done: ["reopen"],
  ended: ["reopen"],
};

function reviewerActions(state: StageState, r: NonNullable<Viewer["reviewer"]>): Action[] {
  switch (state) {
    case "in_review": {
      // The final approver may approve without waiting while others still owe, whatever their own verdict.
      const own: Action[] = r.verdict !== null ? ["change_my_verdict"] : ["approve", "request_changes"];
      return r.finalApprover ? [...own, "approve_without_waiting"] : own;
    }
    case "changes_asked":
      // Only the asker, until the next version starts; a reviewer who had not answered reviews the next version.
      return r.verdict === "changes_requested" ? ["change_my_verdict"] : [];
    case "approved":
    case "moved_on":
      return r.verdict !== null ? ["change_my_verdict"] : [];
    default:
      return [];
  }
}

/**
 * What the viewer is offered (section 13): for a stage, from its view; for a document read on its own (a not-chosen
 * or archived option), from the document's state. Comments, history and archiving a non-critical document are always
 * available where allowed, and are not listed.
 */
export function actionsFor(
  target: StageView | { document: DocumentState; stage?: StageState },
  viewer: Viewer,
): Action[] {
  if ("document" in target) {
    if (!viewer.isOwner) return [];
    if (target.document === "not_chosen") return ["choose_this_instead"];
    // An option is chosen while its stage is Choosing (its overview approved), never before.
    if (target.document === "option") return target.stage === "choosing" ? ["choose_this_option"] : [];
    if (target.document === "archived") return ["unarchive"];
    return [];
  }
  const out: Action[] = [];
  // A done or ended project offers nothing on its stages: no Reopen for review, no verdict. Its own Reopen (a project
  // action, projectActions) comes first.
  if (target.projectClosed) return out;
  if (viewer.isOwner) {
    // A set in no project ends at Approved (no router comes next): its owner is offered nothing, never Stop
    // (docs/states.md "Approved, not in a project").
    out.push(...(target.state === "approved" && target.facts.done ? [] : OWNER_ACTIONS[target.state]));
    if (target.markers.runFailed) out.push("retry");
    // Not needed is offered only until an agent starts on the update (docs/states.md, step 3).
    if (target.markers.update && !target.markers.update.applying) out.push("not_needed");
    if (target.markers.issueToConfirm) out.push("use_project_issue", "switch_project_issue");
    if (target.markers.parked) {
      for (const a of ["run_now", "retry"] as const) {
        const i = out.indexOf(a);
        if (i >= 0) out.splice(i, 1);
      }
      out.push("unpark", "change_park_date");
    }
  }
  if (viewer.reviewer) out.push(...reviewerActions(target.state, viewer.reviewer));
  return out;
}

export type ProjectAction = "park" | "unpark" | "stop" | "mark_done" | "attach_issue" | "reopen";

/** What the owner is offered on the project itself. */
export function projectActions(state: ProjectState): ProjectAction[] {
  switch (state) {
    case "open":
      return ["park", "stop", "mark_done", "attach_issue"];
    case "parked":
      return ["unpark", "stop", "mark_done"];
    default:
      return ["reopen"];
  }
}
