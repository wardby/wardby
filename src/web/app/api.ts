/**
 * The page's client for /d/api/ and guest registration. Every request is
 * same-origin with cookies; writes carry the CSRF value from the bootstrap
 * (or the one guest registration returns); on /s/<token> pages every request
 * carries the share token, so a member gets the link's access per request.
 * Errors surface as fixed codes only (the server never sends other text).
 */
import type { ElementAnchor } from "../../core/documents/element-anchors.js";
import type { VersionWarning } from "../../core/documents/warnings.js";
import type { PlanLinksPayload, PlanSetPayload } from "../../core/plans/page-payload.js";
import type { TextAnchor } from "./anchors.js";
import type { VersionItem } from "./version-rows.js";
import type { InputChangesView } from "../../core/work/input-changes-view.js";
import { DOCUMENT_ON_HOLD_TEXT, type HoldFacts } from "../../core/work/state.js";

export type { ElementAnchor, TextAnchor };
/** A thread's anchor: words in a document's text, or an element on a design board. */
export type Anchor = TextAnchor | ElementAnchor;

export interface Viewer {
  kind: "member" | "guest" | "anonymous";
  name: string | null;
  access: string;
}

export interface Bootstrap {
  documentId: string;
  csrf: string;
  viewer: Viewer;
  shareToken?: string;
  loginUrl: string;
  logoutUrl: string;
  /** The document as load() would answer it, written into the page: the first frame is drawn without a request. */
  initial?: DocumentPayload;
  /**
   * The newest version that existed when the viewer last opened this page, when a newer one is current now (#721 D4):
   * the page offers "v<n> is new: show what changed". Members only; absent otherwise.
   */
  seenVersion?: number;
}

export interface CommentView {
  id: string;
  author: { kind: "member" | "guest" | "agent"; name: string; viaName?: string };
  body: string;
  createdAt: string;
  editedAt: string | null;
  mine: boolean;
  deleted?: false;
}

/** A deleted comment with a live comment after it: shown as "Comment deleted", with no text or author. */
export interface DeletedCommentView {
  id: string;
  deleted: true;
  createdAt: string;
}

export type ThreadCommentView = CommentView | DeletedCommentView;

export interface ThreadView {
  id: string;
  number: number;
  status: string;
  anchor: Anchor;
  sentAt: string | null;
  /** Whether the viewer wrote the thread's first comment, deleted or not. */
  startedByMe: boolean;
  comments: ThreadCommentView[];
  /** Where it was sent on as a comment on an input: documents the viewer can read only (server side). */
  broughtInto?: { documentId: string; title: string; number: number; agentName: string | null; sendText?: string }[];
  /** A resolved thread's who and where (#721 R16 4.4); absent while open or from an older server. */
  resolution?: { by: string | null; usedIn: number | null };
}

/** A thread's live comments (no placeholders). */
export function liveComments(t: Pick<ThreadView, "comments">): CommentView[] {
  return t.comments.filter((c): c is CommentView => !c.deleted);
}

/** An open thread on one of the document's inputs (the Comments panel's "Comments on inputs" section). */
export interface InputThreadView {
  id: string;
  number: number;
  createdAt: string;
  input: { id: string; title: string; kind: "document" | "design" };
  /** Where on the input (the server's anchor label). */
  place: string;
  comments: ThreadCommentView[];
}

/** A late verdict note on one of the document's inputs (#721 change 2), under "Comments on inputs". */
export interface InputNoteView {
  /** The input's reviewer id: what a send takes (with inputThreadIds). */
  id: string;
  input: { id: string; title: string; kind: "document" | "design" };
  reviewer: string;
  verdict: "approved" | "changes_requested";
  /** Null for a late verdict change with no note. */
  note: string | null;
  noteAt: string;
  /** A late verdict change (#721 recovery 2): the verdict it was changed to. Older servers leave it out. */
  changedTo?: "approved" | "changes_requested" | null;
}

/** A reviewer of an input whose late note the page's top notice names (#721 change 2). */
export interface LateNoteNotice {
  id: string;
  inputDocumentId: string;
  reviewer: string;
  /** The thread here it was sent in as, while no version written since exists; null until it is sent. */
  sentAs: number | null;
  /** A late verdict change (#721 recovery 2): the verdict it was changed to. Older servers leave it out. */
  changedTo?: "approved" | "changes_requested" | null;
}

export interface DocumentPayload {
  document: {
    id: string;
    title: string;
    updatedAt: string;
    repository?: string | null;
    path?: string | null;
    canSend: boolean;
    /** The linked agent's name (members only, on a document Send to agent could reach): the lock banner names it. */
    agentName?: string;
    /** Whether PNG and PDF export is available on this server (a renderer is set up). */
    canRender?: boolean;
  };
  version: PayloadVersion;
  me: Viewer;
  threads: ThreadView[];
  /**
   * Open comments on the document's inputs not yet brought in (members only; absent when there are none): the newest
   * 50, how many in all, and why they can't be sent to this document's agent now (an error code), or null.
   */
  inputThreads?: {
    threads: InputThreadView[];
    /** Late verdict notes on the inputs, listed with the comments and counted in total. */
    notes?: InputNoteView[];
    total: number;
    sendRefused: string | null;
  };
  /** The top notice's reviewers (late verdict notes on the inputs). Absent when there are none. */
  lateNotes?: LateNoteNotice[];
  /**
   * Inputs the document's agent could not open the last time it worked on it (#721 R6-7, core input-reach.ts), the
   * viewer's readable ones only. Absent when there are none.
   */
  inputsNotOpened?: { agent: string; inputs: { id: string; title: string }[] };
  /** Names for @[guest:id] mentions in these threads (this document's own guests only). */
  mentionedGuests?: { guestId: string; name: string }[];
  review: ReviewPayload;
  /** A plan document's set: the documents the viewer can read (the plan bar). */
  planSet?: PlanSetPayload;
  /** A plan document's relative links to other documents of its set (Markdown documents only). */
  planLinks?: PlanLinksPayload;
  /** The page's trail (Work / project / set / title): the last is the page itself; a guest gets that one. */
  /** The trail (core crumbs.ts); `projectHref` on one crumb: the project page ended work links Reopen project to. */
  crumbs?: { label: string; href: string | null; projectHref?: string }[];
  /** The agent working on the document's set (members only). */
  working?: { agentName: string; startedAt: string; status: "starting" | "working" | "failed" } | null;
  /** The brief its work started from, when the viewer reads it (#721 E2): "Based on: <title>" beside the title. */
  basedOn?: { id: string; title: string };
  /**
   * A closed document's next stage the viewer reads (#721 E6): the stage it was carried into, else the newest document
   * written from it. Its open comments are sent from there (Comments on inputs).
   */
  nextStage?: { id: string; title: string };
}

import type { ReviewState } from "../../core/documents/review-state.js";

/** A document's review state (the page shows it in the banner and the Review tab); the server's definition. */
export type { ReviewState };

export interface ReviewerPayload {
  id: string;
  kind: "member" | "guest";
  /** The reviewer's ref (principal id or guest:<id>): for the owner only. */
  ref?: string;
  name: string;
  verdict: "none" | "approved" | "changes_requested";
  versionNumber: number | null;
  note: string | null;
  /** Whether the verdict counts (given since the last reopen). */
  current: boolean;
  me: boolean;
  /** The ids of the comments this reviewer wrote since the current version was published (the newest 200 at most). */
  commentIds?: string[];
  /** How many comments that is, exactly (more than commentIds holds past the cap). */
  commentCount?: number;
  /** The note was saved after the document written from this one (or the router) started: "added after …". */
  noteLate?: { title: string | null; router: string | null };
  /** A verdict changed after the document written from this one was started (#721 recovery 2). */
  verdictLate?: { title: string | null; router: string | null; heldFor?: string | null };
  /** The work is stopped or done (#721 R8-3): the chip says "No verdict". Older servers leave it out. */
  ended?: boolean;
}

export interface ReviewEventPayload {
  id: string;
  kind: string;
  actorName: string;
  fromState: ReviewState;
  toState: ReviewState;
  versionNumber: number;
  note: string | null;
  /** On a `rejected` event: a person's Reject, or a choice of another option. */
  declinedBy?: "person" | "choice" | null;
  /** On an `agent_accepted` event: what the close was decided on. */
  evidence?: GateEvidencePayload | null;
  /** On a `replaced` event: a stage the loop carried on (#721 FR1), not a replacement. */
  carried?: true;
  /** A hold's Review as is or rewrite ask: History's words after the actor's name (core state.ts). */
  text?: string;
  /** On a brief's `finished` event: its owner's choice about the running project (#721 R16 4.3). Older servers leave it out. */
  then?: "keep" | "redo" | "start_over";
  createdAt: string;
}

/** An agent's close of a gate (core/documents/review.ts GateEvidence). */
export interface GateEvidencePayload {
  gateKind: string;
  level: number;
  tier: number;
  calls: number;
  agreement: number;
  seriousMisses: number;
  windowDays: number;
  rulesVersion: number;
}

export interface ReviewPayload {
  state: ReviewState;
  /** Why a finished brief can no longer be taken back (core takeBackTooLate, #721 X3); absent otherwise. */
  takeBackTooLate?: string | null;
  /** How to add to a finished brief once too late to take back, and what an edit does (#721 R6-8); absent otherwise. */
  addToBrief?: string | null;
  /** A brief edited after its hand-off started an agent: what finishing it again does (#721 R6-8); absent otherwise. */
  handAgainAfterEdit?: string | null;
  /** Who declined it (while rejected): "Declined" for a person, "Not chosen" for a choice. Older servers leave it out. */
  declinedBy?: "person" | "choice" | null;
  /** The newer document that replaced this one (while replaced). */
  /** carried: the loop closed this stage and carried its points into that document ("Carried into"). */
  replacedBy?: { id: string; title: string; carried?: boolean; stage?: string | null } | null;
  /**
   * The one state line (#721 proposal 2, core work/state.ts documentStateLine): the label the pill, the banner and
   * every list show, and the review panel's one sentence. Older servers leave it out.
   */
  stateLine?: {
    label: string;
    sentence: string | null;
    super: string;
    outcome: string | null;
    /** Its colour (#721 R15 SC3): the pill, the banner's dot and the card read this. Older servers leave it out. */
    tone?: "approved" | "review" | "changes" | "draft" | "ended" | "attention";
    /** The label counts verdicts ("In review · …"): read this, never the label's words (#721 R15 review I7). */
    countsVerdicts?: true;
  };
  /** Reject on an approved loop document: until when it is offered (#721 R8-3). Older servers leave it out. */
  rejectWindow?: string;
  /** Its work was stopped or marked done (#721 critic check G5): nothing is edited until it is reopened. */
  workEnded?: "stopped" | "completed";
  /** Stopped by a redo: its stage is being built again from a new version of its brief. */
  workRebuilt?: boolean;
  /** A stage built again, on its new copy (critic round 13): the stopped copy it replaced and the brief version. */
  rebuiltFrom?: { documentId: string; title: string; version: number; pagePath: string };
  /** With workRebuilt, once written: the stage's new copy. */
  rebuiltInto?: { documentId: string; title: string; pagePath: string };
  /** While an agent's close decides the state: who, at which level and tier. */
  acceptedByAgent?: { agentName: string; level: number; tier: number } | null;
  /** A draft whose set has moved on: what it is part of ("Draft · part of <this>"). */
  partOf?: string | null;
  /** partOf is a sibling whose review round is open: no Start review, Finish and hand or Mark finished (#721 E2). */
  partOfRound?: boolean;
  /** Sent back with nobody working on it yet: "Waiting · changes requested" (#721 WS). Older servers leave it out. */
  changesWaiting?: boolean;
  /** The loop label set on it (text). */
  label?: string | null;
  /** The labels its router declares that fit its state now (for people with write access). */
  labelOptions?: string[];
  /** Input changed (the inputs edited since it was published) and Run failed (the set's latest run). */
  /** On hold (#721 hold and rerun, core review.ts ReviewHoldView): null or absent when not. */
  hold?: {
    facts: HoldFacts;
    owner: string;
    agent: string | null;
    isOwner: boolean;
    canRewrite: boolean;
    canReviewAsIs: boolean;
    /** Its agent's budget group, for the rewrite's confirm (only beside a rewrite you may start). */
    budgetGroup?: string | null;
    /** A design: its agent cannot rewrite it. */
    design?: boolean;
    rewriting: boolean;
    inputs: { inputDocumentId: string; from: number; to: number }[];
    verdictChanges: { inputDocumentId: string; lateItemId: string }[];
  } | null;
  flags?: {
    /** An input the viewer cannot read has no versions here (null). */
    inputChanged: { inputId: string; recorded: number | null; current: number | null }[];
    runFailed: { runId: string; agentId: string; status: string } | null;
  };
  /** The document's set: its gate and tier, and whether it is a report set (never a gate). Null outside a set. */
  set?: {
    id: string;
    gate: boolean;
    gateKind: string | null;
    gateTier: number | null;
    report?: boolean;
    /** The set's stage label (#721). */
    stage?: string | null;
    /** One of the set's draft options. */
    option?: boolean;
    /** The stage label the reviewer count names the document by: only where the work holds earlier stages. */
    countStage?: string | null;
  } | null;
  currentVersion: number;
  progress: { approved: number; total: number };
  reviewers: ReviewerPayload[];
  /** The newest document written from this one the viewer reads (late-note wording). Older servers leave it out. */
  /** notFromThis: the next stage was not written from this document, so no hold is promised (older servers omit it). */
  writtenFrom?: { title: string; owner: string; agent: string | null; notFromThis?: boolean } | null;
  /** Review order (#721 E3): the input still in review to do first, for a reviewer who owes a verdict. */
  doAfter?: { documentId: string; title: string; pagePath: string } | null;
  /** A document written from this one, on hold because of it (#721 E6): the banner shows its hold. */
  dependentHold?: {
    documentId: string;
    title: string;
    pagePath: string;
    owner: string;
    rewriting: string | null;
  } | null;
  /** The viewer's own verdict change on this version (#721 R6-5): in time or late. Older servers leave it out. */
  myChange?: { to: "approved" | "changes_requested"; late: boolean; heldFor: string | null } | null;
  /** The next stage written from another version of this one (#721 R6-3). Older servers leave it out. */
  stageFrom?: {
    title: string | null;
    agent: string | null;
    owner: string | null;
    from: number;
    status: "writing" | "held" | "rewriting" | "written";
  } | null;
  finalApprover: { name: string; me: boolean; ref?: string } | null;
  forced: { byName: string; versionNumber: number; notes: string[] } | null;
  events: ReviewEventPayload[];
  /** Null for a share-link guest: no Routing section. */
  routing: {
    router: { id: string; name: string } | null;
    /** False when marking it finished now would not reach the router (an alternative whose group is still open). */
    finishRoutes?: boolean;
    /** Finish and hand to <router> is the draft's finish, also when it asks about a running project first (#721 R16 4.2). Older servers leave it out. */
    finishOffered?: boolean;
    /** A draft brief whose project still runs (#721 critic check G4): its first stage; finishing asks first. */
    finishProject?: string;
    /** With finishProject: its stages so far, first to current, each with the brief version it was written from. */
    finishStages?: { setId: string; label: string; briefVersion: number | null }[];
    /** Finishes its owner redid a stage from: their event ids, each with the stage being built again. */
    redoneFinishes?: { eventId: string; stage: string }[];
    /** Finishes its owner kept the running project for: their event ids (no router ran). */
    keptFinishes?: string[];
    /** What usually follows in its router's loop (#721 change 7 item 7); null or absent without one. */
    usuallyNext?: string | null;
    /** The loop's last stage (#721 R15 1.2). */
    lastStage?: true;
    /** A finished alternative's event whose job carried its finish (its own, or the group's completing finish). */
    finishJobEventId?: string | null;
    /** The server's clock when the view was read. */
    now?: string;
    /** The verdict that completed the reviewers: settling until its router starts; mine when the viewer gave it. */
    /** The one newest decision (core newestDecisionOf); absent from an older server. */
    newestDecision?: string | null;
    lastVerdict?: { settling: boolean; mine: boolean; pending?: true; started?: true; queued?: true } | null;
    /** A finished brief's hand-off (#721 proposal 1). Older servers leave it out. */
    handoff?: {
      router: string;
      routerRunId: string | null;
      started: { setId: string; stage: string | null } | null;
      nothing: boolean;
      /** The agent its router started, before it wrote a stage (#721 recovery 3). */
      agent?: { name: string } | null;
      /** How the project it started ended, once it has (#721 R16 D-R16-7). */
      projectEndKind?: "done" | "stopped" | "ended";
    } | null;
    jobs: {
      at: string;
      eventId: string;
      outcome: string | null;
      routerName: string;
      started: { agentName: string; task: string | null }[];
      /** For a verdict: the reviewers who had not given theirs yet when it was made. */
      waitingFor?: string[];
      /** What the run decided (#721 change 7): "Moved on: …", "Sent back: …". Older servers leave it out. */
      decision?: string | null;
      /** On a brief: the router asked because its owner redid this stage from that version (critic round 13). */
      briefChanged?: { stage: string; version: number };
    }[];
  } | null;
  can: {
    submit: boolean;
    review: boolean;
    force: boolean;
    reopen: boolean;
    /** Older servers leave it out: no Reject button. */
    reject?: boolean;
    /** Older servers leave it out: no "Choose this option". */
    choose?: boolean;
    archive: boolean;
    unarchive: boolean;
    /** Older servers leave these out: no such control. */
    finish?: boolean;
    /** Hand a finished brief to its router again (#721 proposal 1). */
    handAgain?: boolean;
    /** Take a finished brief back to a draft, and Stop the work its router started (#721 recovery 3). */
    takeBack?: boolean;
    stopHandoff?: boolean;
    /** Add to the brief (#721 R6-8): the owner of a finished brief once Take it back is too late. */
    addToBrief?: boolean;
    clearInputChange?: boolean;
    replace?: boolean;
    gate?: boolean;
  };
}

/** One POST /review body. */
export type ReviewAction =
  | { action: "submit"; reviewers: string[]; finalApproverId?: string | null }
  | { action: "verdict"; verdict: "approve" | "request_changes"; versionNumber: number; note?: string }
  | { action: "force"; note: string }
  | { action: "reject"; note: string }
  | { action: "choose"; versionNumber: number; reject: string[]; note?: string }
  | { action: "reopen" }
  | { action: "archive"; archived: boolean }
  | { action: "finish"; note?: string; then?: "start_over" | "keep" | "redo"; redoFrom?: string }
  | { action: "hand_again" }
  | { action: "take_back" }
  | { action: "stop_handoff" }
  | { action: "replace"; byDocumentId: string }
  | { action: "clear_input" }
  | { action: "label"; label: string | null }
  | { action: "gate"; gate: boolean }
  | { action: "gate_tier"; tier: number | null };

/** The current version: a document's Markdown, or a design's board files, by `format`. */
export type PayloadVersion = { number: number; createdAt: string; warnings?: VersionWarning[] } & (
  { format: "markdown"; markdown: string } | { format: "boards-v1"; files: Record<string, string> }
);

/** One /mentions entry: a member (principalId) or a guest who commented on this document (guestId). */
export interface MentionEntry {
  principalId?: string;
  guestId?: string;
  name: string;
}

/** One board as the frames route serves it: sandboxed-frame HTML (frames.ts), never page markup. */
export interface FrameBoard {
  id: string;
  name: string;
  width: number;
  html: string;
}

/** A file the server sends as an attachment (an export), with the name it suggests. */
export interface DownloadedFile {
  blob: Blob;
  filename: string;
}

export type ExportFileFormat = "board-html" | "prototype";
export type RenderedFormat = "png" | "pdf";

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    /** board_format_invalid only: the server's own problem text (fixed wording, board ids and counts). */
    readonly problems: string[] = [],
  ) {
    super(code);
  }
}

const CODE = /^[a-z][a-z0-9_]{0,63}$/;

/** Reads the bootstrap the page wrote; throws when it is missing or malformed. */
export function readBootstrap(value: unknown): Bootstrap {
  const b = value as Partial<Bootstrap> | undefined;
  if (
    !b ||
    typeof b.documentId !== "string" ||
    typeof b.csrf !== "string" ||
    !b.viewer ||
    typeof b.viewer.access !== "string" ||
    typeof b.loginUrl !== "string" ||
    typeof b.logoutUrl !== "string"
  ) {
    throw new Error("bootstrap_missing");
  }
  return b as Bootstrap;
}

export class Api {
  private csrf: string;

  constructor(private readonly boot: Bootstrap) {
    this.csrf = boot.csrf;
  }

  /** One request; a non-2xx answer throws ApiError with the server's fixed code. */
  private async raw(method: string, path: string, body?: unknown, accept = "application/json"): Promise<Response> {
    const headers: Record<string, string> = { accept };
    if (this.boot.shareToken) headers["x-wardby-share"] = this.boot.shareToken;
    if (method !== "GET") headers["x-wardby-csrf"] = this.csrf;
    if (body !== undefined) headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await fetch(path, {
        method,
        headers,
        credentials: "same-origin",
        cache: "no-store",
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new ApiError("network_error", 0);
    }
    if (!res.ok) {
      const data: unknown = await res.json().catch(() => null);
      const { error: code, problems } = (data ?? {}) as { error?: unknown; problems?: unknown };
      const safeCode = typeof code === "string" && CODE.test(code) ? code : "internal_error";
      const list =
        safeCode === "board_format_invalid" && Array.isArray(problems)
          ? problems.filter((p): p is string => typeof p === "string").slice(0, 10)
          : [];
      throw new ApiError(safeCode, res.status, list);
    }
    return res;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.raw(method, path, body);
    return (await res.json().catch(() => null)) as T;
  }

  /** A file answer: the bytes and the name the server suggests (its own slug, [a-z0-9-] and an extension). */
  private async download(path: string): Promise<DownloadedFile> {
    const res = await this.raw("GET", path, undefined, "*/*");
    const named = /filename="([A-Za-z0-9._-]{1,120})"/.exec(res.headers.get("content-disposition") ?? "");
    return { blob: await res.blob(), filename: named?.[1] ?? "export" };
  }

  private doc(sub = ""): string {
    return `/d/api/${encodeURIComponent(this.boot.documentId)}${sub}`;
  }

  /** The document, with the rail of the set it was opened from as an input when the address carries `?set=`. */
  load(): Promise<DocumentPayload> {
    const set = new URLSearchParams(location.search).get("set");
    return this.request("GET", this.doc(set ? `?set=${encodeURIComponent(set)}` : ""));
  }

  /**
   * The Input changed popover's lines for this document (the work index's redacted route, GET
   * /web/api/work/input-changes): a signed-in member's own access, never a share link's.
   */
  inputChanges(): Promise<InputChangesView> {
    const p = new URLSearchParams({ documentId: this.boot.documentId });
    return this.request("GET", `/web/api/work/input-changes?${p.toString()}`);
  }

  mentions(): Promise<{ candidates: MentionEntry[] }> {
    return this.request("GET", this.doc("/mentions"));
  }

  /** A single-use ticket carrying this request's access (a share link included) for joining live editing. */
  liveTicket(): Promise<{ ticket: string; readOnly: boolean }> {
    return this.request("POST", this.doc("/live-ticket"), {});
  }

  /** reviewState: the document's review state after the save (#721 R16 4.2); older servers leave it out. */
  saveContent(markdown: string, baseNumber: number): Promise<{ version: { number: number }; reviewState?: string }> {
    return this.request("PUT", this.doc("/content"), { markdown, baseNumber });
  }

  /** A design save: only the changed files (null deletes one), over version `baseNumber`. */
  saveFiles(files: Record<string, string | null>, baseNumber: number): Promise<{ version: { number: number } }> {
    return this.request("PUT", this.doc("/content"), { files, baseNumber });
  }

  /** The design page's import fidelity results for one version (stored once per version). */
  fidelity(
    versionNumber: number,
    boards: { board: string; mismatches: number; samples: string[] }[],
  ): Promise<unknown> {
    return this.request("POST", this.doc("/fidelity"), { versionNumber, boards });
  }

  createThread(anchor: Anchor, body: string, sendToAgent: boolean): Promise<{ threadId: string; number: number }> {
    return this.request("POST", this.doc("/threads"), { anchor, body, ...(sendToAgent ? { sendToAgent: true } : {}) });
  }

  versions(before?: number): Promise<{ versions: VersionItem[]; nextBefore?: number }> {
    return this.request("GET", this.doc(`/versions${before !== undefined ? `?before=${before}` : ""}`));
  }

  version(number: number): Promise<{ version: { number: number; markdown: string; createdAt: string } }> {
    return this.request("GET", this.doc(`/versions/${number}`));
  }

  restore(number: number, baseNumber: number): Promise<{ version: { number: number } }> {
    return this.request("POST", this.doc(`/versions/${number}/restore`), { baseNumber });
  }

  /** A design version's boards as sandboxed-frame HTML: Play (board links) or Overview (no links). */
  async frames(mode: "play" | "overview", version?: number): Promise<FrameBoard[]> {
    const q = `mode=${mode}${version !== undefined ? `&version=${version}` : ""}`;
    const r = await this.request<{ boards: FrameBoard[] }>("GET", this.doc(`/frames?${q}`));
    return Array.isArray(r?.boards) ? r.boards : [];
  }

  /** A board (HTML) or the whole prototype (HTML) of a design version, computed on request. */
  exportFile(opts: { format: ExportFileFormat; board?: string; version?: number }): Promise<DownloadedFile> {
    const q = new URLSearchParams({ format: opts.format });
    if (opts.board) q.set("board", opts.board);
    if (opts.version !== undefined) q.set("version", String(opts.version));
    return this.download(this.doc(`/export?${q.toString()}`));
  }

  /** Asks for a rendered PNG (one board) or PDF (all boards, or a document); returns the job to poll. */
  async startExport(opts: { format: RenderedFormat; board?: string; versionNumber?: number }): Promise<string> {
    const r = await this.request<{ exportId: string }>("POST", this.doc("/exports"), {
      format: opts.format,
      ...(opts.board ? { board: opts.board } : {}),
      ...(opts.versionNumber !== undefined ? { versionNumber: opts.versionNumber } : {}),
    });
    return r.exportId;
  }

  exportStatus(exportId: string): Promise<{ status: string; errorCode: string | null }> {
    return this.request("GET", `/d/api/exports/${encodeURIComponent(exportId)}`);
  }

  exportBytes(exportId: string): Promise<DownloadedFile> {
    return this.download(`/d/api/exports/${encodeURIComponent(exportId)}/file`);
  }

  /** One review action (submit, verdict, force, reopen, archive); answers with the updated review. */
  review(body: ReviewAction): Promise<{ review: ReviewPayload }> {
    return this.request("POST", this.doc("/review"), body);
  }

  /** A review action on another document (a choice made from the plan bar posts to the chosen option). */
  reviewOf(documentId: string, body: ReviewAction): Promise<{ review: ReviewPayload }> {
    return this.request("POST", `/d/api/${encodeURIComponent(documentId)}/review`, body);
  }

  /** Whom the owner may name as reviewers: members with access and this document's comment-link guests. */
  reviewCandidates(): Promise<{
    members: { principalId: string; name: string }[];
    guests: { guestId: string; name: string }[];
  }> {
    return this.request("GET", this.doc("/review-candidates"));
  }

  /** A member with write access: a new comment link for this document. Its path (/s/<token>) is answered once, never again. */
  createCommentLink(): Promise<{ id: string; path: string; expiresAt: string }> {
    return this.request("POST", this.doc("/share-links"), {});
  }

  /** Sends threads to the document's agent; `instruction` is the sender's optional note for it (#721 E1). */
  send(threadIds: string[], instruction?: string): Promise<unknown> {
    return this.request("POST", this.doc("/send"), { threadIds, ...(instruction?.trim() ? { instruction } : {}) });
  }

  /** Brings open threads on the document's inputs in as new threads here and sends them to its agent in one run. */
  sendInputThreads(inputThreadIds: string[]): Promise<unknown> {
    return this.request("POST", this.doc("/send"), { threadIds: [], inputThreadIds });
  }

  /** Rewrite this document on hold with its agent (#721 hold and rerun): the send, as a rewrite. */
  rewrite(): Promise<unknown> {
    return this.request("POST", this.doc("/send"), { threadIds: [], rewrite: true });
  }

  reply(threadId: string, body: string): Promise<unknown> {
    return this.request("POST", `/d/api/threads/${encodeURIComponent(threadId)}/replies`, { body });
  }

  setStatus(threadId: string, status: "open" | "resolved"): Promise<unknown> {
    return this.request("POST", `/d/api/threads/${encodeURIComponent(threadId)}/status`, { status });
  }

  editComment(commentId: string, body: string): Promise<unknown> {
    return this.request("PATCH", `/d/api/comments/${encodeURIComponent(commentId)}`, { body });
  }

  deleteComment(commentId: string): Promise<unknown> {
    return this.request("DELETE", `/d/api/comments/${encodeURIComponent(commentId)}`);
  }

  /** Registers this visitor as a guest of the share link; later writes use the new session's CSRF value. */
  async registerGuest(name: string, email: string | undefined): Promise<Viewer> {
    if (!this.boot.shareToken) throw new ApiError("share_link_invalid", 404);
    const r = await this.request<{ csrf: string; me: Viewer }>(
      "POST",
      `/s/${encodeURIComponent(this.boot.shareToken)}/guest`,
      { name, ...(email ? { email } : {}) },
    );
    this.csrf = r.csrf;
    return r.me;
  }

  async logout(): Promise<void> {
    await this.request("POST", this.boot.logoutUrl, {});
  }
}

/** Fixed, user-facing text for each error code (never server text). */
const MESSAGES: Record<string, string> = {
  document_version_conflict: "Someone else saved a newer version — reload",
  document_base_unavailable: "This page is too far behind the document — reload",
  comment_thread_already_sent: "This thread is already with the agent.",
  document_too_large_for_agent: "This document is too large to send to the agent.",
  document_agent_unavailable: "The document's agent can't take work right now.",
  document_not_agent_linked: "This document isn't linked to an agent.",
  document_send_not_available: "Sending to an agent isn't available on this server.",
  document_send_failed: "The agent run couldn't be started. Try again.",
  comment_send_rate_limited: "Too many sends to the agent this hour. Try again later.",
  web_rate_limited: "Too many requests. Try again in a while.",
  web_session_required: "Your session has ended. Sign in again.",
  web_csrf_failed: "This page is out of date. Reload and try again.",
  web_origin_rejected: "This page is out of date. Reload and try again.",
  document_access_denied: "You don't have permission to do that.",
  comment_edit_forbidden: "You can only change your own comments.",
  comment_thread_closed: "This thread is resolved. Reopen it to reply.",
  comment_too_long: "That comment is too long.",
  comment_anchor_invalid: "That selection can't be commented on.",
  input_thread_target_unsupported: "Comments from inputs can be sent from a text document only, not a design.",
  comment_not_found: "That comment no longer exists. Reload to see the latest.",
  document_too_large: "The document is too large to save.",
  board_format_invalid: "This edit can't be saved.",
  board_too_large: "A board is too large to save (512 KB at most).",
  document_format_mismatch: "This page is out of date. Reload and try again.",
  document_version_not_found: "That version no longer exists. Reload to see the latest.",
  guest_name_invalid: "Use a name of 1–40 characters that isn't “agent”, “via” or a member's name.",
  guest_email_invalid: "That email address doesn't look right.",
  share_link_invalid: "This share link is no longer valid.",
  export_renderer_unavailable: "PNG and PDF export isn't set up on this server.",
  export_rate_limited: "Too many exports of this design in the last hour. Try again later.",
  export_sign_in_required: "Sign in or add your name to export PNG or PDF.",
  export_timeout: "The export is taking too long. Try again.",
  export_failed: "The export couldn't be made. Try again.",
  export_too_large: "This is too large to export.",
  export_not_found: "That export is no longer available. Try again.",
  document_locked:
    "This document is approved, rejected or archived, so it can't be changed. Reopen it for review first.",
  document_review_forbidden: "You can't do that in this review.",
  document_reject_not_plan_document: "Only a document of a plan can be rejected, and never its plan.md.",
  document_choice_not_alternative:
    "A choice is between alternatives of one group: only those documents can be rejected by it.",
  document_review_state_invalid: "That can't be done in the document's current review state. Reload to see it.",
  document_finish_refused:
    "This can't be finished: only a draft you own, outside a gate or a plan, and not a status page, is finished without review.",
  document_replace_refused:
    "That can't replace this document: it must be in the same set or by the same agent, not a plan's or a status page, and a different document.",
  stage_close_refused:
    "This stage can't be closed: the set isn't one this loop can close, it is a plan's, a status page is involved, an open document was written by a person, a review is still waiting for a verdict, a document has a request for changes (it goes back for a new version; only Force approve overrides it), or the replacing document isn't a valid later stage of the same loop.",
  input_changes_requested:
    "This document builds on one that a reviewer asked to change: write that document's next version instead, or wait for it.",
  label_unknown: "That label isn't one this loop declares.",
  label_mismatch: "That label doesn't fit the document's current state.",
  work_parked: "This work is parked or stopped. Unpark or reopen it first.",
  document_on_hold: DOCUMENT_ON_HOLD_TEXT,
  document_not_on_hold: "It isn't on hold any more. Reload to see it.",
  document_not_found: "That document isn't there, or you can't see it.",
  network_error: "Can't reach the server. Check your connection.",
};

export function errorMessage(err: unknown): string {
  return codeMessage(err instanceof ApiError ? err.code : "internal_error");
}

/** The fixed text for an error code the server named (errorMessage's words). */
export function codeMessage(code: string): string {
  return MESSAGES[code] ?? `Something went wrong (${code}).`;
}
