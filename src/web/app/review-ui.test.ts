// @vitest-environment jsdom
import {
  ADD_TO_BRIEF_TEXT,
  addToBriefText,
  handAgainAfterEditText,
} from "../../core/documents/brief-addition-words.js";
import { describe, expect, it, vi } from "vitest";
import { APPROVE_MEANING_TEXT, newestDecisionOf } from "../../core/work/state.js";
import { ApiError, errorMessage, type Api, type ReviewPayload } from "./api.js";
import { ARCHIVE_EXPLAIN, FORCE_EXPLAIN, GATE_MAKE_EXPLAIN, ReviewPanel, type ReviewHost } from "./review-ui.js";
import { foldAllExplanations } from "./explain-fold.js";
import {
  EDIT_REVIEWERS_EXPLAIN_TEXT,
  REJECT_MEANING_TEXT,
  forceExplainText,
  MARK_REPLACED_EXPLAIN_TEXT,
  reopenedByText,
  verdictChangeUntilText,
  VERDICT_CHANGE_ANY_TIME_TEXT,
  VERDICT_FINAL_TEXT,
  stopTheWorkExplainText,
} from "../../core/work/state.js";

const payload = (currentVersion: number): ReviewPayload => ({
  state: "in_review",
  currentVersion,
  progress: { approved: 0, total: 1 },
  reviewers: [
    {
      id: "r1",
      kind: "member",
      name: "Ada",
      verdict: "none",
      versionNumber: null,
      note: null,
      current: true,
      me: true,
    },
  ],
  finalApprover: null,
  forced: null,
  routing: { router: null, jobs: [] },
  events: [],
  can: { submit: false, review: true, force: false, reopen: false, archive: false, unarchive: false },
});

/** A panel whose verdict is refused as stale; `latest` is what the page's refetch learns (or not). */
function setup(latest: number | null) {
  document.body.replaceChildren();
  const banner = document.createElement("div");
  const panel = document.createElement("div");
  document.body.append(banner, panel);
  const api = {
    review: vi.fn(() => Promise.reject(new ApiError("document_version_conflict", 409))),
  } as unknown as Api;
  const ref: { panel?: ReviewPanel } = {};
  const host: ReviewHost = {
    api,
    banner,
    panel,
    showReviewTab: vi.fn(),
    showChanges: vi.fn(),
    // The page's refresh: applies the new payload, or does nothing (failed or put off while saving).
    loadLatest: vi.fn(() => {
      if (latest !== null) ref.panel?.apply(payload(latest));
      return Promise.resolve();
    }),
    onLock: vi.fn(),
    onState: vi.fn(),
  };
  ref.panel = new ReviewPanel(host, payload(2), 2);
  return { banner, panel, host };
}

const approve = (panel: HTMLElement) =>
  [...panel.querySelectorAll("button")].find((b) => /^Approve v\d+$/.test(b.textContent ?? ""))!;

describe("ReviewPanel: a verdict that lost the race", () => {
  it("shows the changes and names the newer version once the refetch finds it", async () => {
    const { panel, banner, host } = setup(3);
    approve(panel).click();
    await vi.waitFor(() => expect(host.showChanges).toHaveBeenCalledWith(2, 3));
    expect(banner.textContent).toContain("v3 was published just before your approval");
    expect([...panel.querySelectorAll("button")].map((b) => b.textContent)).toContain("Approve v3");
  });

  it("when the refetch learned nothing, keeps the usual error instead of a race against the same version", async () => {
    const { panel, banner, host } = setup(null);
    const note = panel.querySelector("textarea")!;
    note.value = "Keep me";
    note.dispatchEvent(new Event("input"));
    approve(panel).click();
    await vi.waitFor(() => expect(host.loadLatest).toHaveBeenCalled());
    await vi.waitFor(() =>
      expect(panel.querySelector("[role=alert]")?.textContent).toBe(
        errorMessage(new ApiError("document_version_conflict", 409)),
      ),
    );
    expect(host.showChanges).not.toHaveBeenCalled();
    expect(banner.textContent).not.toContain("just before your approval");
    expect(approve(panel)).toBeDefined();
    expect(panel.querySelector("textarea")!.value).toBe("Keep me");
  });
});

describe("ReviewPanel: the lock", () => {
  it("calls onLock on a lock flip and when a locked state changes word (approved to archived), not otherwise", () => {
    const { host } = setup(null);
    const panel = new ReviewPanel(host, payload(2), 2);
    vi.mocked(host.onLock).mockClear();
    panel.apply({ ...payload(2), state: "approved" });
    panel.apply({ ...payload(2), state: "approved" });
    panel.apply({ ...payload(2), state: "archived" });
    panel.apply({ ...payload(2), state: "in_review" });
    panel.apply({ ...payload(2), state: "draft" });
    expect(vi.mocked(host.onLock).mock.calls).toEqual([
      [true, "approved"],
      [true, "archived"],
      [false, "in_review"],
    ]);
  });
});

describe("ReviewPanel: the verdicts offered", () => {
  const buttons = (el: HTMLElement) =>
    [...el.querySelectorAll(".rv-verdict button:not(.rv-explain-toggle)")].map((b) => b.textContent);
  const mine = (verdict: "approved" | "changes_requested"): ReviewPayload["reviewers"] => [
    { ...payload(2).reviewers[0], verdict, versionNumber: 2, current: true },
  ];

  it("once approved: only Request changes on vN, with what the viewer gave", () => {
    const { host, panel } = setup(null);
    new ReviewPanel(host, { ...payload(2), state: "approved", reviewers: mine("approved") }, 2);
    expect(buttons(panel)).toEqual(["Save note", "Request changes on v2"]);
    expect(panel.querySelector(".rv-verdict")?.textContent).toContain("You approved v2");
  });

  it("in review: hides the verdict the viewer already gave on this version", () => {
    const { host, panel } = setup(null);
    const p = new ReviewPanel(host, { ...payload(2), reviewers: mine("approved") }, 2);
    expect(buttons(panel)).toEqual(["Save note", "Request changes on v2"]);
    p.apply({ ...payload(2), state: "changes_requested", reviewers: mine("changes_requested") });
    expect(buttons(panel)).toEqual(["Save note", "Approve v2"]);
    expect(panel.querySelector(".rv-verdict")?.textContent).toContain("You requested changes on v2");
  });
});

describe("ReviewPanel: the version the page shows", () => {
  const buttons = (el: HTMLElement) =>
    [...el.querySelectorAll(".rv-verdict button:not(.rv-explain-toggle)")].map((b) => b.textContent);
  const asked = (n: number): ReviewPayload => ({
    ...payload(n),
    state: "changes_requested",
    reviewers: [{ ...payload(n).reviewers[0], verdict: "changes_requested", versionNumber: 1, current: false }],
  });

  it("a newer version the page shows counts as read: verdicts on it, and Show changes since the viewer's last", () => {
    const { host, panel, banner } = setup(null);
    const p = new ReviewPanel(host, asked(1), 1);
    p.apply(asked(2));
    p.showing(2);
    expect(buttons(panel)).toEqual(["Approve v2", "Request changes on v2", "Show changes since v1"]);
    expect(banner.textContent).not.toContain("was published while you were reviewing");
    [...panel.querySelectorAll("button")].find((b) => b.textContent === "Show changes since v1")!.click();
    expect(host.showChanges).toHaveBeenCalledWith(1, 2);
    expect(host.loadLatest).not.toHaveBeenCalled();
  });

  it("a newer version the page did not show (unsaved edits, a conflict) keeps the Review vN gate", () => {
    const { host, panel, banner } = setup(null);
    const p = new ReviewPanel(host, asked(1), 1);
    p.apply(asked(2));
    expect(buttons(panel)).toEqual(["Review v2"]);
    expect(banner.textContent).toContain("v2 was published while you were reviewing v1");
  });

  it("no earlier verdict: no changes link", () => {
    const { host, panel } = setup(null);
    const p = new ReviewPanel(host, payload(1), 1);
    p.apply(payload(2));
    p.showing(2);
    expect(buttons(panel)).toEqual(["Approve v2", "Request changes on v2"]);
  });
});

describe("ReviewPanel: reopening", () => {
  const can = payload(2).can;

  const card = (el: HTMLElement) => el.querySelector(".rv-card");
  const buttons = (el: HTMLElement) => [...el.querySelectorAll("button")].map((b) => b.textContent);

  it("on an approved document, someone who can't reopen it is told to ask an editor", () => {
    const { host, panel } = setup(null);
    new ReviewPanel(host, { ...payload(2), state: "approved" }, 2);
    expect(card(panel)?.textContent).toContain("ask someone who can edit it to reopen it");
    expect(buttons(panel)).not.toContain("Reopen for review");
  });

  it("a writer gets Reopen under Manage (never as the card's action) and no hint; nothing shows before approval", () => {
    const { host, panel } = setup(null);
    const p = new ReviewPanel(host, { ...payload(2), state: "approved", can: { ...can, reopen: true } }, 2);
    expect(card(panel)?.textContent).toContain("Nothing to do here.");
    expect(card(panel)?.querySelector("button")).toBeNull();
    expect(buttons(panel)).toContain("Reopen for review");
    expect(card(panel)?.textContent).not.toContain("ask someone");
    p.apply(payload(2));
    expect(panel.textContent).not.toContain("ask someone");
  });

  it("Reopen for review says what it really does, under Owner actions and in the lock banner (#721 RO)", () => {
    const { host, panel } = setup(null);
    const banner = document.createElement("div");
    new ReviewPanel(
      { ...host, lockBanner: banner },
      {
        ...payload(2),
        state: "replaced",
        replacedBy: { id: "d9", title: "Newer plan" },
        routing: { router: { id: "fr", name: "feature-router" }, jobs: [] },
        can: { ...can, reopen: true },
      },
      2,
    );
    const line =
      "Starts v3, a copy of v2, back in review. Earlier verdicts no longer count: Ada is asked again. It is sent on at once, and the next step is chosen. Newer plan is not changed; this document is just no longer marked as replaced by it.";
    const owner = [...panel.querySelectorAll(".rv-explained")].find(
      (e) => e.querySelector("button")?.textContent?.trim() === "Reopen for review",
    );
    expect(owner?.querySelector(".rv-explain")?.textContent).toBe(line);
    expect(banner.querySelector(".rv-explain")?.textContent).toBe(line);
    // Without a router nothing starts; an approved document names no replacement.
    const plain = setup(null);
    new ReviewPanel(plain.host, { ...payload(2), state: "approved", can: { ...can, reopen: true } }, 2);
    expect(plain.panel.querySelector(".rv-explained .rv-explain")?.textContent).toBe(
      "Starts v3, a copy of v2, back in review. Earlier verdicts no longer count: Ada is asked again. No agent starts.",
    );
    // With no reviewers, no verdict is asked again (#721 RO).
    const none = setup(null);
    new ReviewPanel(none.host, { ...payload(2), state: "approved", reviewers: [], can: { ...can, reopen: true } }, 2);
    expect(none.panel.querySelector(".rv-explained .rv-explain")?.textContent).toBe(
      "Starts v3, a copy of v2, back in review. No reviewer is asked: add reviewers to have it reviewed. No agent starts.",
    );
  });

  it("Reopen is a confirm step: one click reopens nothing", async () => {
    const { host, panel } = setup(null);
    new ReviewPanel(host, { ...payload(2), state: "approved", can: { ...can, reopen: true } }, 2);
    [...panel.querySelectorAll("button")].find((b) => b.textContent === "Reopen for review")!.click();
    expect(host.api.review).not.toHaveBeenCalled();
    expect(panel.querySelector("h3")?.textContent).toBe("Reopen for review");
    // What reopening does, line by line (#721 recovery 1: core reopenPreviewLines), the reviewers named.
    expect([...panel.querySelectorAll(".rv-reopen-preview li")].map((li) => li.textContent)).toEqual([
      "Starts v3, a copy of v2, back in review.",
      "Earlier verdicts no longer count: Ada is asked again.",
      "No agent starts.",
      "v2 stays in History as the record.",
    ]);
    expect(buttons(panel)).toEqual(["Reopen", "Cancel"]);
    [...panel.querySelectorAll("button")].find((b) => b.textContent === "Reopen")!.click();
    await vi.waitFor(() => expect(host.api.review).toHaveBeenCalledWith({ action: "reopen" }));
  });
});

describe("ReviewPanel: the reviewer picker", () => {
  type Candidates = Awaited<ReturnType<Api["reviewCandidates"]>>;
  const draft = (): ReviewPayload => ({
    ...payload(1),
    state: "draft",
    progress: { approved: 0, total: 0 },
    reviewers: [],
    can: { submit: true, review: false, force: false, reopen: false, archive: true, unarchive: false },
  });
  const you = { principalId: "p-owner", name: "Owner" };
  function picker(lists: Candidates[]) {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    let call = 0;
    const api = {
      reviewCandidates: vi.fn(() => Promise.resolve(lists[Math.min(call++, lists.length - 1)])),
      createCommentLink: vi.fn(() =>
        Promise.resolve({ id: "l1", path: "/s/tok", expiresAt: "2026-12-01T00:00:00.000Z" }),
      ),
      review: vi.fn((body: unknown) => Promise.resolve({ review: { ...draft(), state: "in_review", body } })),
    } as unknown as Api;
    const host: ReviewHost = {
      api,
      banner,
      panel,
      showReviewTab: vi.fn(),
      showChanges: vi.fn(),
      loadLatest: vi.fn(() => Promise.resolve()),
      onLock: vi.fn(),
      onState: vi.fn(),
    };
    new ReviewPanel(host, draft(), 1);
    return { panel, api };
  }
  const button = (panel: HTMLElement, label: string) =>
    [...panel.querySelectorAll("button")].find((b) => b.textContent === label);
  const names = (panel: HTMLElement) =>
    [...panel.querySelectorAll<HTMLLabelElement>(".rv-pick-list .rv-pick")]
      .filter((l) => !l.hidden)
      .map((l) => l.textContent);

  it("a draft offers Start review; the picker lists members with access and guests, and submits the picked", async () => {
    const { panel, api } = picker([
      {
        members: [you, { principalId: "p-bo", name: "Bo" }],
        guests: [{ guestId: "g1", name: "Gail" }],
      },
    ]);
    expect(button(panel, "Submit for review")).toBeUndefined();
    button(panel, "Start review")!.click();
    await vi.waitFor(() => expect(names(panel)).toEqual(["Owner", "Bo", "Gail (guest)"]));
    expect(panel.textContent).not.toContain("Only people with access");
    // The picker is a focused step: the other actions are hidden while it is open.
    expect(button(panel, "Start review")).toBeUndefined();
    panel.querySelector<HTMLInputElement>('input[aria-label="Bo"]')!.click();
    button(panel, "Submit for review")!.click();
    await vi.waitFor(() =>
      expect(api.review).toHaveBeenCalledWith({ action: "submit", reviewers: ["p-bo"], finalApproverId: null }),
    );
  });

  it("the search filters in place, keeping the same box (and its focus) while typing", async () => {
    const { panel } = picker([
      {
        members: [you, { principalId: "p-ada", name: "Ada Lovelace" }, { principalId: "p-bo", name: "Bo" }],
        guests: [],
      },
    ]);
    button(panel, "Start review")!.click();
    await vi.waitFor(() => expect(names(panel)).toHaveLength(3));
    const search = panel.querySelector<HTMLInputElement>('input[aria-label="Find people"]')!;
    search.focus();
    search.value = "love";
    search.dispatchEvent(new Event("input"));
    expect(names(panel)).toEqual(["Ada Lovelace"]);
    expect(document.activeElement).toBe(search);
    search.value = "zed";
    search.dispatchEvent(new Event("input"));
    expect(names(panel)).toEqual([]);
    expect(panel.textContent).toContain("No one matches.");
  });

  it("with only the owner to name, says so; a comment link is made, shown with this origin, and Refresh lists its guest", async () => {
    const { panel, api } = picker([
      { members: [you], guests: [] },
      { members: [you], guests: [{ guestId: "g1", name: "Gail" }] },
    ]);
    button(panel, "Start review")!.click();
    await vi.waitFor(() =>
      expect(panel.textContent).toContain("Only people with access to this document can be named."),
    );
    expect(panel.querySelector('input[aria-label="Find people"]')).toBeNull();
    button(panel, "Create comment link")!.click();
    await vi.waitFor(() =>
      expect(panel.querySelector<HTMLInputElement>('input[aria-label="Comment link"]')?.value).toBe(
        `${location.origin}/s/tok`,
      ),
    );
    expect(api.createCommentLink).toHaveBeenCalledTimes(1);
    button(panel, "Refresh list")!.click();
    await vi.waitFor(() => expect(names(panel)).toEqual(["Owner", "Gail (guest)"]));
    // The link stays shown until the picker closes; closing forgets it.
    expect(panel.querySelector('input[aria-label="Comment link"]')).not.toBeNull();
    button(panel, "Cancel")!.click();
    button(panel, "Start review")!.click();
    await vi.waitFor(() => expect(names(panel)).toHaveLength(2));
    expect(panel.querySelector('input[aria-label="Comment link"]')).toBeNull();
  });

  it("in review the bar says Edit reviewers and the picker saves", async () => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    const api = {
      reviewCandidates: vi.fn(() => Promise.resolve({ members: [you], guests: [] })),
    } as unknown as Api;
    new ReviewPanel(
      {
        api,
        banner,
        panel,
        showReviewTab: vi.fn(),
        showChanges: vi.fn(),
        loadLatest: vi.fn(() => Promise.resolve()),
        onLock: vi.fn(),
        onState: vi.fn(),
      },
      { ...payload(1), can: { ...payload(1).can, submit: true } },
      1,
    );
    button(panel, "Edit reviewers")!.click();
    await vi.waitFor(() => expect(button(panel, "Save reviewers")).toBeDefined());
    expect(button(panel, "Create comment link")).toBeDefined();
  });
});

describe("ReviewPanel: Reject", () => {
  const can = (over: Partial<ReviewPayload["can"]>): ReviewPayload["can"] => ({
    submit: false,
    review: false,
    force: false,
    reopen: false,
    archive: false,
    unarchive: false,
    ...over,
  });
  function mount(review: ReviewPayload, answer?: ReviewPayload) {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    const reviewCall = vi.fn((_body: unknown) => Promise.resolve({ review: answer ?? review }));
    const host: ReviewHost = {
      api: { review: reviewCall } as unknown as Api,
      banner,
      panel,
      showReviewTab: vi.fn(),
      showChanges: vi.fn(),
      loadLatest: vi.fn(() => Promise.resolve()),
      onLock: vi.fn(),
      onState: vi.fn(),
    };
    const rp = new ReviewPanel(host, review, review.currentVersion);
    return { panel, reviewCall, rp, host };
  }
  const actionButton = (panel: HTMLElement, label: string) =>
    [...panel.querySelectorAll<HTMLButtonElement>(".rv-section button")].find((b) => b.textContent === label);

  it("offers Reject only when the server says so", () => {
    expect(actionButton(mount({ ...payload(1), can: can({}) }).panel, "Reject")).toBeUndefined();
    expect(actionButton(mount({ ...payload(1), can: can({ reject: true }) }).panel, "Reject")).toBeDefined();
  });

  it("asks for a note before rejecting, then posts the reject action with it", async () => {
    const rejected: ReviewPayload = { ...payload(1), state: "rejected", can: can({ reopen: true }) };
    const { panel, reviewCall } = mount({ ...payload(1), can: can({ reject: true }) }, rejected);
    actionButton(panel, "Reject")!.click();
    const form = panel.querySelector<HTMLElement>('[role="group"][aria-label="Reject"]')!;
    expect(form.textContent).toContain("takes the document out of the plan");
    const confirm = () =>
      [...panel.querySelectorAll<HTMLButtonElement>('[aria-label="Reject"] button')].find(
        (b) => b.textContent === "Reject",
      )!;
    expect(confirm().disabled).toBe(true);
    const note = form.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reject note"]')!;
    note.value = "Option B was chosen";
    note.dispatchEvent(new Event("input"));
    expect(confirm().disabled).toBe(false);
    confirm().click();
    await vi.waitFor(() => expect(reviewCall).toHaveBeenCalledWith({ action: "reject", note: "Option B was chosen" }));
    await vi.waitFor(() => expect(actionButton(panel, "Reopen for review")).toBeDefined());
  });

  it("tells someone who can't reopen a rejected document what it means", () => {
    const { panel } = mount({ ...payload(1), state: "rejected", can: can({}) });
    expect(panel.textContent).toContain("Done · Declined: it is not part of the plan");
  });
});

describe("ReviewPanel: Choose this option", () => {
  const can = (over: Partial<ReviewPayload["can"]>): ReviewPayload["can"] => ({
    submit: false,
    review: false,
    force: false,
    reopen: false,
    archive: false,
    unarchive: false,
    ...over,
  });
  const doc = (
    id: string,
    path: string,
    reviewState = "in_review",
    over: { removed?: boolean; current?: boolean } = {},
  ) => ({
    id,
    title: path,
    kind: "design" as const,
    reviewState,
    path,
    removed: over.removed ?? false,
    current: over.current ?? false,
    pagePath: `/d/${id}`,
  });
  const PLAN = [
    doc("pm", "plan.md", "approved"),
    doc("a", "option-a-tree/", "in_review", { current: true }),
    doc("b", "option-b-cards/"),
    doc("c", "option-c-lanes/", "approved"),
    doc("s", "screens/"),
    doc("x", "option-x/", "rejected", { removed: true }),
  ];
  function mount(review: ReviewPayload, documents = PLAN) {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    const reviewCall = vi.fn((_body: unknown) =>
      Promise.resolve({ review: { ...review, state: "approved" as const } }),
    );
    const host: ReviewHost = {
      api: { review: reviewCall } as unknown as Api,
      banner,
      panel,
      showReviewTab: vi.fn(),
      showChanges: vi.fn(),
      loadLatest: vi.fn(() => Promise.resolve()),
      onLock: vi.fn(),
      onState: vi.fn(),
      planDocuments: () => documents,
    };
    const rp = new ReviewPanel(host, review, review.currentVersion);
    return { panel, reviewCall, rp, host };
  }
  const button = (panel: HTMLElement, label: string | RegExp) =>
    [...panel.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      typeof label === "string" ? b.textContent === label : label.test(b.textContent ?? ""),
    );

  it("is offered only when the server allows it and the plan has something to reject", () => {
    expect(button(mount({ ...payload(1), can: can({}) }).panel, "Choose this option")).toBeUndefined();
    expect(
      button(mount({ ...payload(1), can: can({ choose: true, review: true }) }).panel, "Choose this option"),
    ).toBeDefined();
    const alone = [doc("pm", "plan.md", "approved"), doc("a", "option-a/", "in_review", { current: true })];
    expect(
      button(mount({ ...payload(1), can: can({ choose: true, review: true }) }, alone).panel, "Choose this option"),
    ).toBeUndefined();
  });

  it("startChoose (the index's Choose…) opens the Review tab on the choice step, only where it is offered", () => {
    const { panel, rp, host } = mount({ ...payload(1), can: can({ choose: true, review: true }) });
    expect(rp.startChoose()).toBe(true);
    expect(host.showReviewTab).toHaveBeenCalled();
    expect(panel.querySelector('[role="group"][aria-label="Choose this option"]')).not.toBeNull();
    // Not allowed, or nothing to reject: the page opens as usual.
    const denied = mount({ ...payload(1), can: can({ review: true }) });
    expect(denied.rp.startChoose()).toBe(false);
    expect(denied.host.showReviewTab).not.toHaveBeenCalled();
    expect(denied.panel.querySelector('[aria-label="Choose this option"]')).toBeNull();
    const alone = [doc("pm", "plan.md", "approved"), doc("a", "option-a/", "in_review", { current: true })];
    expect(mount({ ...payload(1), can: can({ choose: true, review: true }) }, alone).rp.startChoose()).toBe(false);
  });

  it("is never offered on a shared part (screens/), only on an alternative", () => {
    const onScreens = PLAN.map((d) => ({ ...d, current: d.path === "screens/" }));
    expect(
      button(mount({ ...payload(1), can: can({ choose: true, review: true }) }, onScreens).panel, "Choose this option"),
    ).toBeUndefined();
  });

  it("lists the other open documents, ticks the same-named options, and posts the ticked ids", async () => {
    const { panel, reviewCall } = mount({ ...payload(1), can: can({ choose: true, review: true }) });
    button(panel, "Choose this option")!.click();
    // A focused step: none of the other actions beside it.
    expect(button(panel, "Choose this option")).toBeUndefined();
    expect(button(panel, /^Approve v/)).toBeUndefined();
    expect(panel.querySelector("h3")?.textContent).toBe("Choose option-a-tree/");
    const rows = [...panel.querySelectorAll<HTMLLabelElement>(".rv-choose label")].map((l) => [
      l.querySelector("input")!.checked,
      [...l.querySelectorAll("span")]
        .filter((x) => !x.hidden)
        .map((x) => x.textContent)
        .join(""),
    ]);
    // plan.md, the chosen one and the already rejected option are not offered; screens/ starts unticked and
    // says it stays in the plan.
    expect(rows).toEqual([
      [true, "option-b-cards/ · Waiting"],
      [true, "option-c-lanes/ · Done · Accepted"],
      [false, "screens/ · Waitingstays in the plan"],
    ]);
    const summary = () => panel.querySelector(".ch-summary")!.textContent;
    expect(summary()).toBe(
      "This approves option-a-tree/ and rejects option-b-cards/ and option-c-lanes/. Other documents still need approval before the plan can be built.",
    );
    const confirm = button(panel, /^Approve and reject/)!;
    expect(confirm.textContent).toBe("Approve and reject 2");
    // Unticking all disables it; ticking one back enables it.
    const boxes = [...panel.querySelectorAll<HTMLInputElement>(".rv-choose input")];
    for (const box of boxes.slice(0, 2)) {
      box.checked = false;
      box.dispatchEvent(new Event("change"));
    }
    expect([confirm.disabled, confirm.textContent]).toEqual([true, "Approve and reject 0"]);
    expect(summary()).toBe("Tick at least one document to reject.");
    boxes[1].checked = true;
    boxes[1].dispatchEvent(new Event("change"));
    expect([confirm.disabled, confirm.textContent]).toEqual([false, "Approve and reject 1"]);
    const note = panel.querySelector<HTMLInputElement>('input[aria-label="Choice note"]')!;
    note.value = "cleanest";
    note.dispatchEvent(new Event("input"));
    confirm.click();
    await vi.waitFor(() => expect(reviewCall).toHaveBeenCalled());
    expect(reviewCall.mock.calls[0][0]).toEqual({
      action: "choose",
      versionNumber: 1,
      reject: ["c"],
      note: "cleanest",
    });
  });

  it("says Reject, not Approve, when the option is already approved", () => {
    const { panel } = mount({ ...payload(1), state: "approved", can: can({ choose: true, review: true }) });
    button(panel, "Choose this option")!.click();
    expect(button(panel, /^Reject \d/)?.textContent).toBe("Reject 2");
    expect(panel.querySelector(".ch-summary")!.textContent).toMatch(/^This keeps option-a-tree\/ approved and rejects/);
  });

  it("says the plan is ready to build when everything left is approved after the choice", () => {
    const plan = [
      doc("pm", "plan.md", "approved"),
      doc("a", "option-a/", "in_review", { current: true }),
      doc("b", "option-b/"),
      doc("s", "screens/", "approved"),
    ];
    const { panel } = mount({ ...payload(1), can: can({ choose: true, review: true }) }, plan);
    button(panel, "Choose this option")!.click();
    expect(panel.querySelector(".ch-summary")!.textContent).toBe(
      "This approves option-a/ and rejects option-b/. The plan is then ready to build.",
    );
  });
});

describe("ReviewPanel: Choose this option in a native set", () => {
  const can = (over: Partial<ReviewPayload["can"]>): ReviewPayload["can"] => ({
    submit: false,
    review: false,
    force: false,
    reopen: false,
    archive: false,
    unarchive: false,
    ...over,
  });
  const opt = (id: string, option: string, reviewState = "in_review", current = false) => ({
    id,
    title: `Title of ${option}`,
    kind: "document" as const,
    reviewState,
    path: option,
    option,
    removed: false,
    current,
    pagePath: `/d/${id}`,
  });
  function mount(review: ReviewPayload, documents: ReturnType<typeof opt>[]) {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    const reviewCall = vi.fn((_body: unknown) =>
      Promise.resolve({ review: { ...review, state: "approved" as const } }),
    );
    const host: ReviewHost = {
      api: { review: reviewCall } as unknown as Api,
      banner,
      panel,
      showReviewTab: vi.fn(),
      showChanges: vi.fn(),
      loadLatest: vi.fn(() => Promise.resolve()),
      onLock: vi.fn(),
      onState: vi.fn(),
      planDocuments: () => documents,
      planKind: () => "options",
    };
    const rp = new ReviewPanel(host, review, review.currentVersion);
    return { panel, reviewCall, rp, host };
  }
  const button = (panel: HTMLElement, label: string | RegExp) =>
    [...panel.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      typeof label === "string" ? b.textContent === label : label.test(b.textContent ?? ""),
    );

  it("treats labels in no option family as one group of alternatives, ticks them all, and words the result without a plan", async () => {
    // Labels in no option family: one group ("option-"), alternatives of one another.
    const docs = [opt("a", "go", "in_review", true), opt("b", "no-go"), opt("c", "maybe")];
    const { panel, reviewCall } = mount({ ...payload(1), can: can({ choose: true, review: true }) }, docs);
    expect(panel.textContent).toContain("Pick this option, or give your review.");
    expect(panel.textContent).not.toContain("for the plan");
    button(panel, "Choose this option")!.click();
    expect(panel.querySelector("h3")?.textContent).toBe("Choose go");
    const rows = [...panel.querySelectorAll<HTMLInputElement>(".rv-choose input")].map((b) => b.checked);
    expect(rows).toEqual([true, true]);
    expect(panel.querySelector(".ch-summary")!.textContent).toBe("This approves go and rejects no-go and maybe.");
    const box = panel.querySelectorAll<HTMLInputElement>(".rv-choose input")[1];
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    expect(panel.querySelector(".ch-keep:not([hidden])")?.textContent).toBe("stays in the set");
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    button(panel, /^Approve and reject/)!.click();
    await vi.waitFor(() => expect(reviewCall).toHaveBeenCalled());
    expect(reviewCall.mock.calls[0][0]).toEqual({ action: "choose", versionNumber: 1, reject: ["b", "c"] });
    await vi.waitFor(() => expect(panel.textContent).toContain("You chose go. Not chosen: no-go and maybe."));
    expect(panel.textContent).not.toContain("ready to build");
  });

  it("says a rejected option is out of the set, with no builder", () => {
    const { panel } = mount({ ...payload(1), state: "rejected", can: can({}) }, [opt("a", "go", "rejected", true)]);
    expect(panel.textContent).toContain("Out of the set");
    expect(panel.textContent).toContain("no longer one of the set's options");
    expect(panel.textContent).not.toContain("builder");
  });
});

describe("ReviewPanel: steps have the panel to themselves", () => {
  const can = (over: Partial<ReviewPayload["can"]>): ReviewPayload["can"] => ({
    submit: false,
    review: false,
    force: false,
    reopen: false,
    archive: false,
    unarchive: false,
    ...over,
  });
  function mount(review: ReviewPayload) {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    const host: ReviewHost = {
      api: { review: vi.fn() } as unknown as Api,
      banner,
      panel,
      showReviewTab: vi.fn(),
      showChanges: vi.fn(),
      loadLatest: vi.fn(() => Promise.resolve()),
      onLock: vi.fn(),
      onState: vi.fn(),
    };
    new ReviewPanel(host, review, review.currentVersion);
    return panel;
  }
  const labels = (panel: HTMLElement) => [...panel.querySelectorAll("button")].map((b) => b.textContent);

  for (const [open, heading, confirm] of [
    ["Reject", "Reject this document", "Reject"],
    ["Force approve", "Force approve", "Force approve"],
  ] as const) {
    it(`${open}: only its form, then everything back on Cancel`, () => {
      const panel = mount({ ...payload(1), can: can({ review: true, reject: true, force: true, archive: true }) });
      const before = labels(panel);
      [...panel.querySelectorAll("button")].find((b) => b.textContent === open)!.click();
      expect(panel.querySelector("h3")?.textContent).toBe(heading);
      expect(labels(panel)).toEqual([confirm, "Cancel"]);
      expect(panel.querySelector(".rv-events, .rv-reviewers")).toBeNull();
      [...panel.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.click();
      expect(labels(panel)).toEqual(before);
    });
  }
});

describe("ReviewPanel: the Routing section", () => {
  const headings = (el: HTMLElement) => [...el.querySelectorAll("h3")].map((h) => h.textContent);

  it("shows the router to a member and nothing at all to a share-link guest (routing null)", () => {
    const member = setup(null);
    new ReviewPanel(member.host, payload(2), 2);
    expect(headings(member.panel)).toContain("Routing");
    expect(member.panel.textContent).toContain("No router: review actions start nothing.");

    const guest = setup(null);
    new ReviewPanel(guest.host, { ...payload(2), routing: null }, 2);
    expect(headings(guest.panel)).not.toContain("Routing");
    expect(guest.panel.textContent).not.toContain("No router");
  });
});

describe("ReviewPanel: review states", () => {
  const mountPanel = (over: Partial<ReviewPayload>, review = vi.fn(), extra: Partial<ReviewHost> = {}) => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    const base = payload(2);
    const host: ReviewHost = {
      api: { review } as unknown as Api,
      banner,
      panel,
      showReviewTab: vi.fn(),
      showChanges: vi.fn(),
      loadLatest: vi.fn(() => Promise.resolve()),
      onLock: vi.fn(),
      onState: vi.fn(),
      ...extra,
    };
    const p = new ReviewPanel(host, { ...base, can: { ...base.can, review: false }, ...over }, 2);
    return { banner, panel, p };
  };
  const button = (panel: HTMLElement, text: string) =>
    [...panel.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

  describe("Reviewers (Review tab feedback): high up, the people still to answer first, long lists folded", () => {
    const reviewer = (n: number, verdict: "none" | "approved" | "changes_requested", over = {}) => ({
      id: `r${n}`,
      kind: "member" as const,
      name: `Rev ${n}`,
      verdict,
      versionNumber: verdict === "none" ? null : 2,
      note: null,
      current: true,
      me: false,
      ...over,
    });
    const names = (panel: HTMLElement) =>
      [...panel.querySelectorAll(".rv-reviewers li .rv-name")].map((e) => e.textContent);

    it("History folds a long note like Reviewers does, so it does not repeat it in full (layout check)", () => {
      const long = "x".repeat(200);
      const { panel } = mountPanel({
        events: [
          {
            id: "e1",
            kind: "changes_requested",
            actorName: "Sam",
            fromState: "in_review",
            toState: "changes_requested",
            versionNumber: 2,
            note: long,
            createdAt: new Date().toISOString(),
          },
        ],
      });
      const note = panel.querySelector(".rv-events .rv-note")!;
      expect(note.classList.contains("clamped")).toBe(true);
      const more = note.querySelector<HTMLButtonElement>("button.rv-note-more")!;
      expect(more.textContent).toBe("more");
      more.click();
      expect(panel.querySelector(".rv-events .rv-note")!.classList.contains("clamped")).toBe(false);
    });

    it("sits right under the next-step card, above the owner's actions and History", () => {
      const { panel } = mountPanel({
        reviewers: [reviewer(1, "approved")],
        can: { ...payload(2).can, review: false, archive: true },
        events: [
          {
            id: "e1",
            kind: "submitted",
            actorName: "Olive",
            fromState: "draft",
            toState: "in_review",
            versionNumber: 2,
            note: null,
            createdAt: new Date().toISOString(),
          },
        ],
      });
      const headings = [...panel.querySelectorAll("h3")].map((e) => e.textContent);
      expect(headings.indexOf("Reviewers")).toBeGreaterThanOrEqual(0);
      expect(headings.indexOf("Reviewers")).toBeLessThan(headings.indexOf("History"));
      const owner = headings.indexOf("Owner actions");
      if (owner >= 0) expect(headings.indexOf("Reviewers")).toBeLessThan(owner);
      const card = panel.querySelector(".rv-card")!;
      const list = panel.querySelector(".rv-reviewers")!;
      expect(card.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("lists who has not answered first, then changes requested, then approved; an older verdict counts as none", () => {
      const { panel } = mountPanel({
        reviewers: [
          reviewer(1, "approved"),
          reviewer(2, "changes_requested"),
          reviewer(3, "none"),
          reviewer(4, "approved", { current: false }),
          reviewer(5, "approved"),
        ],
      });
      expect(names(panel)).toEqual(["Rev 3", "Rev 4", "Rev 2", "Rev 1", "Rev 5"]);
    });

    it("more than five: the first five and Show all N reviewers, which opens in place and stays open on a redraw", () => {
      const many = Array.from({ length: 8 }, (_, i) => reviewer(i + 1, i < 2 ? "none" : "approved"));
      const { panel, p } = mountPanel({ reviewers: many });
      expect(names(panel)).toHaveLength(5);
      expect(names(panel).slice(0, 2)).toEqual(["Rev 1", "Rev 2"]);
      const all = button(panel, "Show all 8 reviewers")!;
      expect(all.getAttribute("aria-expanded")).toBe("false");
      all.click();
      expect(names(panel)).toHaveLength(8);
      const fewer = button(panel, "Show fewer")!;
      expect(fewer.getAttribute("aria-expanded")).toBe("true");
      // A live update redraws the panel: the list stays open.
      p.apply({ ...payload(2), can: { ...payload(2).can, review: false }, reviewers: many });
      expect(names(panel)).toHaveLength(8);
      button(panel, "Show fewer")!.click();
      expect(names(panel)).toHaveLength(5);
      // Five or fewer: no control.
      const { panel: few } = mountPanel({ reviewers: many.slice(0, 5) });
      expect(button(few, "Show all 5 reviewers")).toBeUndefined();
      expect(names(few)).toHaveLength(5);
    });

    it("a long note shows its start and more, which opens it in place; a short one shows whole", () => {
      const long = "Good direction overall. ".repeat(12).trim();
      const { panel } = mountPanel({
        reviewers: [reviewer(1, "approved", { note: long }), reviewer(2, "approved", { note: "Fine." })],
      });
      const notes = [...panel.querySelectorAll<HTMLElement>(".rv-reviewers .rv-note")];
      expect(notes[0].classList.contains("clamped")).toBe(true);
      expect(notes[0].textContent).toContain(long);
      const more = button(panel, "more")!;
      expect(more.getAttribute("aria-expanded")).toBe("false");
      more.click();
      const opened = panel.querySelector<HTMLElement>(".rv-reviewers .rv-note")!;
      expect(opened.classList.contains("clamped")).toBe(false);
      expect(button(panel, "less")?.getAttribute("aria-expanded")).toBe("true");
      expect(notes[1].classList.contains("clamped")).toBe(false);
      expect(panel.querySelectorAll(".rv-reviewers .rv-note-more")).toHaveLength(1);
    });
  });

  // Critic check G5: nothing is edited in done or stopped work until a person reopens it.
  it("done or stopped work locks the page, and its banner links Reopen project (#721 R15 1.4, D7)", () => {
    for (const [ended, word] of [
      ["completed", "marked done"],
      ["stopped", "stopped"],
    ] as const) {
      const lockBanner = document.createElement("div");
      const onLock = vi.fn();
      mountPanel({ state: "in_review", workEnded: ended }, vi.fn(), {
        onLock,
        lockBanner,
        projectHref: () => "/d/work/s1",
      });
      expect(onLock).toHaveBeenCalledWith(true, "in_review");
      expect(lockBanner.hidden).toBe(false);
      expect(lockBanner.textContent).toBe(`This work was ${word}, so it can't be edited. Reopen project`);
      expect(lockBanner.querySelector("a")?.getAttribute("href")).toBe("/d/work/s1");
      // Its reviewers who never answered are not "waiting" under "No one is asked any more" (#721 R15 1.5).
      expect(document.querySelector(".rv-counts")?.textContent).not.toContain("waiting");
      // Never "Reopen it from Projects" without a link: no project to link, no promise.
      const bare = document.createElement("div");
      mountPanel({ state: "in_review", workEnded: ended }, vi.fn(), { lockBanner: bare });
      expect(bare.textContent).toBe(`This work was ${word}, so it can't be edited.`);
      expect(bare.querySelector("a")).toBeNull();
    }
    const onLock = vi.fn();
    mountPanel({ state: "in_review" }, vi.fn(), { onLock });
    expect(onLock).toHaveBeenCalledWith(false, "in_review");
  });

  it("the lock banner on stopped or done work takes the muted tone, never the accent tint (#721 D-R16-8)", () => {
    const tone = (over: Partial<ReviewPayload>) => {
      const lockBanner = document.createElement("div");
      mountPanel(over, vi.fn(), { lockBanner });
      return lockBanner.classList.contains("tone-out");
    };
    expect(tone({ state: "in_review", workEnded: "stopped" })).toBe(true);
    expect(tone({ state: "in_review", workEnded: "completed" })).toBe(true);
    // A brief whose project ended has no workEnded: its line's tone says it (cardToneOf), never its label.
    const ended = { label: "Anything", tone: "ended", sentence: null, super: "closed", outcome: null } as const;
    expect(tone({ state: "approved", stateLine: ended })).toBe(true);
    // A plain locked approval keeps the banner's own tint.
    expect(tone({ state: "approved" })).toBe(false);
  });

  it("done work: the owner's card is one sentence, Your review one line, no Request changes, one reopen (#721 R16 1.2)", () => {
    const me = {
      id: "r1",
      kind: "member" as const,
      name: "Dana Owner",
      verdict: "approved" as const,
      versionNumber: 1,
      note: "Looks good; ship the small version.",
      current: true,
      me: true,
    };
    const approvedEvent = {
      id: "e1",
      kind: "approved",
      actorName: "Dana Owner",
      versionNumber: 1,
      createdAt: new Date().toISOString(),
      note: null,
    } as unknown as ReviewPayload["events"][number];
    const done = {
      label: "Done",
      tone: "approved",
      sentence: "Wrapped up by Dana Owner. No one is asked any more.",
      super: "closed",
      outcome: "accepted",
    } as unknown as ReviewPayload["stateLine"];
    const base = payload(1);
    const lockBanner = document.createElement("div");
    const { panel } = mountPanel(
      {
        state: "approved",
        currentVersion: 1,
        workEnded: "completed",
        stateLine: done,
        reviewers: [me],
        progress: { approved: 1, total: 1 },
        events: [approvedEvent],
        can: { ...base.can, review: true, reopen: true, archive: true },
      },
      vi.fn(),
      { lockBanner, projectHref: () => "/d/work/s1" },
    );
    const card = panel.querySelector(".rv-card")!;
    // The card's heading is the pill's label, and it says one thing.
    expect(card.querySelector("h3")?.textContent).toBe("Done");
    // It still says who approved it and when (step C, D-R16-10).
    const lines = [...card.querySelectorAll("p")].map((x) => x.textContent);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("Wrapped up by Dana Owner. No one is asked any more.");
    expect(lines[1]).toMatch(/^Accepted v1 by Dana Owner, .+\.$/);
    // Your review: one muted line, no note box, no Save note, no Request changes.
    expect(panel.textContent).toContain("You approved v1");
    expect(panel.querySelector("textarea")).toBeNull();
    const labels = [...panel.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(labels.some((l) => l?.startsWith("Request changes"))).toBe(false);
    expect(labels).not.toContain("Save note");
    // One reopen: the banner's Reopen project, not Reopen for review too.
    expect(labels).not.toContain("Reopen for review");
    expect(lockBanner.querySelector("a")?.textContent).toBe("Reopen project");
    // The last stage approved, its change window shut: the same one sentence, and Your review one line.
    const last = mountPanel({
      state: "approved",
      currentVersion: 1,
      reviewers: [me],
      progress: { approved: 1, total: 1 },
      events: [approvedEvent],
      routing: { router: null, jobs: [], lastStage: true },
      can: { ...base.can, review: true },
    }).panel;
    const lastLines = [...last.querySelectorAll(".rv-card p")].map((x) => x.textContent);
    expect(lastLines[0]).toBe("Last stage: the project is done. Nothing else will ask you.");
    expect(lastLines[1]).toMatch(/^Accepted v1 by Dana Owner, .+\.$/);
    expect(last.querySelector("textarea")).toBeNull();
    expect(last.textContent).toContain("You approved v1");
    // As the server sends marked-done work now: no verdict is asked (D-R16-1), and the reviewer still sees their own.
    const asked = mountPanel(
      {
        state: "approved",
        currentVersion: 1,
        workEnded: "completed",
        stateLine: done,
        reviewers: [me],
        progress: { approved: 1, total: 1 },
        events: [approvedEvent],
        can: { ...base.can, review: false },
      },
      vi.fn(),
      { lockBanner: document.createElement("div"), projectHref: () => "/d/work/s1" },
    ).panel;
    expect(asked.querySelector(".rv-mine")?.textContent).toBe("You approved v1");
    expect(asked.querySelector("textarea")).toBeNull();
    // The owner of a last stage (no Reopen project in the banner) keeps Reopen for review: the one reopen there.
    const owner = mountPanel({
      state: "approved",
      currentVersion: 1,
      reviewers: [me],
      progress: { approved: 1, total: 1 },
      events: [approvedEvent],
      routing: { router: null, jobs: [], lastStage: true },
      can: { ...base.can, review: true, reopen: true },
    }).panel;
    expect([...owner.querySelectorAll("button")].map((b) => b.textContent?.trim())).toContain("Reopen for review");
  });

  it("a stage a redo stopped links to its new copy once written (critic round 12)", () => {
    const lockBanner = document.createElement("div");
    const { banner } = mountPanel(
      {
        state: "in_review",
        workEnded: "stopped",
        workRebuilt: true,
        rebuiltInto: { documentId: "c2", title: "Critique", pagePath: "/d/c2" },
      },
      vi.fn(),
      { lockBanner },
    );
    expect(lockBanner.textContent).toContain("The new one will be its own document");
    const link = lockBanner.querySelector("a")!;
    expect(link.getAttribute("href")).toBe("/d/c2");
    expect(lockBanner.textContent).toContain("Open the new Critique");
    // Its top-bar pill reads as ended work (critic round 13): the work state's class greys the dot, not in review's.
    expect(banner.classList.contains("work-stopped")).toBe(true);
  });

  it("ended work's card has the muted edge, a done project's the done edge, never in review's amber (layout check)", () => {
    const tone = (workEnded: "stopped" | "completed") =>
      mountPanel({ state: "in_review", workEnded }).panel.querySelector(".rv-card")!.className;
    expect(tone("stopped")).toContain("tone-out");
    expect(tone("completed")).toContain("tone-done");
    expect(mountPanel({ state: "in_review" }).panel.querySelector(".rv-card")!.className).toContain("tone-wait");
  });

  it("the panel's section headings are one quiet kind (layout check): Reviewers, History and Routing", () => {
    const { panel } = mountPanel({
      reviewers: [{ ...payload(2).reviewers[0], note: null }],
      routing: { router: { id: "fr", name: "feature-router" }, jobs: [] },
    });
    for (const h3 of panel.querySelectorAll(":scope > h3")) expect(h3.classList.contains("rv-heading")).toBe(true);
    expect(panel.querySelectorAll(":scope > h3.rv-heading").length).toBeGreaterThanOrEqual(2);
  });

  it("a stage a redo stopped says so under Routing, linking its new copy once written (critic round 14)", () => {
    const routing = { router: { id: "fr", name: "feature-router" }, jobs: [] };
    const { panel } = mountPanel({
      state: "in_review",
      workEnded: "stopped",
      workRebuilt: true,
      routing,
      rebuiltInto: { documentId: "c2", title: "Critique", pagePath: "/d/c2" },
    });
    const line = panel.querySelector(".rv-rebuilt-route")!;
    expect(line.textContent).toBe(
      "Stopped so it can be built again from a new version of its brief. Open the new Critique",
    );
    expect(line.querySelector("a")?.getAttribute("href")).toBe("/d/c2");
    // Before the new copy is written: no link yet, and it says so.
    const before = mountPanel({ state: "in_review", workEnded: "stopped", workRebuilt: true, routing }).panel;
    expect(before.querySelector(".rv-rebuilt-route")?.textContent).toBe(
      "Stopped so it can be built again from a new version of its brief. The new one is being written.",
    );
    expect(mountPanel({ state: "in_review", routing }).panel.querySelector(".rv-rebuilt-route")).toBeNull();
  });

  it("a stage built again says so on its new copy, linking the stopped one (critic round 13)", () => {
    const { panel } = mountPanel({
      state: "in_review",
      rebuiltFrom: { documentId: "c1", title: "Critique", version: 2, pagePath: "/d/c1" },
    });
    const line = panel.querySelector(".rv-rebuilt-from")!;
    expect(line.textContent).toBe(
      "Built again from v2 of its brief, in place of an earlier copy that was stopped. Open the earlier Critique",
    );
    expect(line.querySelector("a")?.getAttribute("href")).toBe("/d/c1");
    expect(mountPanel({ state: "in_review" }).panel.querySelector(".rv-rebuilt-from")).toBeNull();
  });

  it("review order (#721 E3): 'Do this after <input>.' above the verdict buttons, linked, only while a verdict is owed", () => {
    const doAfter = { documentId: "in1", title: "Directions overview", pagePath: "/d/in1" };
    const { panel } = mountPanel({ doAfter, can: { ...payload(2).can, review: true } });
    const line = panel.querySelector(".rv-verdict .rv-do-after")!;
    expect(line.textContent).toBe("Do this after Directions overview.");
    expect(line.querySelector("a")?.getAttribute("href")).toBe("/d/in1");
    // Above the verdict buttons.
    const approveBtn = [...panel.querySelectorAll(".rv-verdict button")].find((b) =>
      /^Approve/.test(b.textContent ?? ""),
    )!;
    expect(line.compareDocumentPosition(approveBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Not a reviewer now: no line.
    const { panel: other } = mountPanel({ doAfter });
    expect(other.querySelector(".rv-do-after")).toBeNull();
  });

  it("a held dependent shows on its own line, not in the document's pill (#721 E6, R8-1)", () => {
    const { banner, panel } = mountPanel({
      dependentHold: { documentId: "d1", title: "Critique", pagePath: "/d/d1", owner: "Frank", rewriting: null },
    });
    // The document's own state only, in the banner and the panel's state line.
    expect(banner.textContent).not.toContain("Critique");
    expect(panel.querySelector(".rv-state")?.textContent).not.toContain("Critique");
    const line = panel.querySelector(".rv-dependent-hold")!;
    expect(line.textContent).toBe("Critique: On hold · input changed · waiting for Frank");
    expect(line.querySelector("a")?.getAttribute("href")).toBe("/d/d1");
    const { panel: rw } = mountPanel({
      dependentHold: {
        documentId: "d1",
        title: "Critique",
        pagePath: "/d/d1",
        owner: "Frank",
        rewriting: "loop-critic",
      },
    });
    expect(rw.querySelector(".rv-dependent-hold")?.textContent).toBe("Critique: Being rewritten");
  });

  it("shows the badge with its label in the banner, and Mark finished on a draft the server lets finish", async () => {
    const finished = { ...payload(2), state: "finished" as const, label: "QA: Fail", reviewers: [] };
    const review = vi.fn().mockResolvedValue({ review: finished });
    const { banner, panel } = mountPanel(
      { state: "draft", reviewers: [], can: { ...payload(2).can, review: false, submit: true, finish: true } },
      review,
    );
    expect(banner.textContent).toContain("Working");
    button(panel, "Mark finished")!.click();
    // A confirm step, then the action.
    expect(panel.textContent).toContain("closes the document as finished");
    button(panel, "Mark finished")!.click();
    await vi.waitFor(() => expect(review).toHaveBeenCalledWith({ action: "finish" }));
    await vi.waitFor(() => expect(banner.textContent).toContain("Finished by author · QA: Fail"));
  });

  it("offers Submit for review on a finished document to whoever may submit, and nothing to anyone else", () => {
    const { panel } = mountPanel({
      state: "finished",
      reviewers: [],
      can: { ...payload(2).can, review: false, submit: true },
    });
    expect(button(panel, "Submit for review")).toBeDefined();
    expect(button(panel, "Edit reviewers")).toBeUndefined();
    const other = mountPanel({
      state: "finished",
      reviewers: [],
      can: { ...payload(2).can, review: false, submit: false },
    });
    expect(button(other.panel, "Submit for review")).toBeUndefined();
  });

  it("a finished brief whose router started nothing: amber Nothing started, its reason, Send on again first, See what happened, Routing under the card (#721 R16 4.1)", async () => {
    const review = vi.fn().mockResolvedValue({ review: { ...payload(2), state: "finished", reviewers: [] } });
    const sentence =
      "Nothing started: starting the next stage was refused. See the run in Routing details, then send it on again.";
    const { panel, banner } = mountPanel(
      {
        state: "finished",
        reviewers: [],
        stateLine: { label: "Nothing started", sentence, super: "closed", outcome: "finished", tone: "attention" },
        routing: {
          router: { id: "rt", name: "feature-router" },
          jobs: [],
          handoff: { router: "feature-router", routerRunId: "run-1", started: null, nothing: true },
        },
        can: { ...payload(2).can, review: false, submit: true, handAgain: true },
      },
      review,
    );
    const card = panel.querySelector(".rv-card")!;
    expect(card.textContent).toContain("Nothing started");
    expect(card.querySelector("[role=status]")?.textContent).toBe(sentence);
    expect(card.textContent).not.toContain("Nothing waits on it");
    // The pill and chip read amber from the state line's tone, never from its words.
    expect(banner.className).toContain("tone-attention");
    expect(panel.querySelector(".review-chip")?.className).toContain("tone-attention");
    // The way forward is the one primary; then what happened, and its help article.
    const buttons = [...card.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(buttons.indexOf("Send on again")).toBeLessThan(buttons.indexOf("See what happened"));
    expect(card.querySelector("a.rv-help")?.getAttribute("href")).toBe("/web/help/errors/handoff-started-nothing");
    // Routing right under the card, before History.
    const headings = [...panel.querySelectorAll("h3.rv-heading")].map((x) => x.textContent);
    expect(headings[0]).toBe("Routing");
    // Already handed to its router: no "Want it reviewed?" offer (#721 E2); Hand again (or Take it back) instead.
    expect(button(panel, "Submit for review")).toBeUndefined();
    expect(card.textContent).not.toContain("Want it reviewed?");
    button(panel, "Send on again")!.click();
    await vi.waitFor(() => expect(review).toHaveBeenCalledWith({ action: "hand_again" }));
  });

  it("a finished brief still with its router: no Hand again and no Submit while the hand-off is in progress", () => {
    const { panel } = mountPanel({
      state: "finished",
      reviewers: [],
      stateLine: {
        label: "Sent on",
        sentence: "Choosing what starts next…",
        super: "closed",
        outcome: "finished",
      },
      routing: {
        router: { id: "rt", name: "feature-router" },
        jobs: [],
        handoff: { router: "feature-router", routerRunId: null, started: null, nothing: false },
      },
      can: { ...payload(2).can, review: false, submit: true, handAgain: false },
    });
    expect(panel.querySelector(".rv-card [role=status]")?.textContent).toBe("Choosing what starts next…");
    expect(button(panel, "Send on again")).toBeUndefined();
    expect(button(panel, "See what the team did")).toBeUndefined();
    expect(button(panel, "Submit for review")).toBeUndefined();
    expect(panel.textContent).not.toContain("Want it reviewed?");
  });

  it("a reviewer on stopped work gets the Stopped card: no Your next step, no verdict buttons (#721 R16 D-R16-1)", () => {
    const sentence = "Stopped by Dana Owner: not needed now. No one is asked any more: open reviews are closed.";
    const stateLine = { label: "Stopped", sentence, super: "open" as const, outcome: null, tone: "ended" as const };
    // As the server sends it now (can.review false), and from an older server that still offers the verdict.
    for (const review of [false, true]) {
      const { panel } = mountPanel({
        state: "in_review",
        workEnded: "stopped",
        stateLine,
        can: { ...payload(2).can, review },
      });
      const card = panel.querySelector(".rv-card")!;
      expect(card.className).toContain("tone-out");
      expect(card.querySelector("h3")?.textContent).toBe("Stopped");
      expect(card.textContent).toContain(sentence);
      expect(card.textContent).not.toContain("Your next step");
      expect(panel.querySelector("[data-verdict]")).toBeNull();
      expect(panel.querySelector(".rv-card textarea")).toBeNull();
    }
    // The Reviewers list counts no one as waiting: no verdict is coming (R15-frank-9).
    const { panel } = mountPanel({
      state: "in_review",
      workEnded: "stopped",
      stateLine,
      reviewers: payload(2).reviewers.map((x) => ({
        ...x,
        verdict: "none" as const,
        versionNumber: null,
        ended: true,
      })),
      can: { ...payload(2).can, review: false },
    });
    const counts = panel.querySelector(".rv-counts")?.textContent ?? "";
    expect(counts).toMatch(/no verdict/u);
    expect(counts).not.toMatch(/waiting/u);
    expect(panel.querySelector(".rv-reviewers")?.textContent).not.toMatch(/waiting|yet/u);
  });

  it("a brief whose project was stopped takes the ended tone on its card, as on its pill (#721 R15 review I7)", () => {
    const routing = {
      router: { id: "rt", name: "feature-router" },
      jobs: [],
      handoff: { router: "feature-router", routerRunId: "run-1", started: null, nothing: false },
    };
    const stopped = mountPanel({
      state: "finished",
      reviewers: [],
      stateLine: {
        label: "Stopped",
        sentence: "Stopped by Frank.",
        super: "closed",
        outcome: "finished",
        tone: "ended",
      },
      routing,
      can: { ...payload(2).can, review: false },
    });
    expect(stopped.panel.querySelector(".rv-card")?.className).toContain("tone-out");
    const sent = mountPanel({
      state: "finished",
      reviewers: [],
      stateLine: {
        label: "Sent on",
        sentence: "Choosing what starts next…",
        super: "closed",
        outcome: "finished",
        tone: "approved",
      },
      routing,
      can: { ...payload(2).can, review: false },
    });
    expect(sent.panel.querySelector(".rv-card")?.className).toContain("tone-done");
  });

  it("a verdict changed after the document written from it was started is marked under Reviewers (#721 recovery 2)", () => {
    const { panel } = mountPanel({
      state: "changes_requested",
      reviewers: [
        {
          id: "r1",
          kind: "member",
          name: "Ada",
          verdict: "changes_requested",
          versionNumber: 2,
          note: null,
          current: true,
          me: false,
          verdictLate: { title: "Critique: gifts", router: null },
        },
      ],
    });
    expect(panel.querySelector(".rv-note-late")?.textContent).toBe(
      "changed after Critique: gifts was started: it does not see the change",
    );
  });

  it("Take it back while the router has started no agent; then the too-late line and Stop the work… (#721 recovery 3)", async () => {
    const review = vi.fn().mockResolvedValue({ review: { ...payload(2), state: "draft", reviewers: [] } });
    const handing = {
      state: "finished" as const,
      reviewers: [],
      stateLine: {
        label: "Sent on",
        sentence: "Choosing what starts next…",
        super: "closed" as const,
        outcome: "finished" as const,
      },
      routing: {
        router: { id: "rt", name: "feature-router" },
        jobs: [],
        handoff: { router: "feature-router", routerRunId: null, started: null, nothing: false, agent: null },
      },
      can: { ...payload(2).can, review: false, submit: true, takeBack: true },
    };
    const { panel } = mountPanel(handing, review);
    expect(panel.textContent).toContain("Taking it back makes it a draft again");
    button(panel, "Take it back")!.click();
    await vi.waitFor(() => expect(review).toHaveBeenCalledWith({ action: "take_back" }));

    const stop = vi.fn().mockResolvedValue({ review: { ...payload(2), state: "finished", reviewers: [] } });
    const late = mountPanel(
      {
        ...handing,
        stateLine: { ...handing.stateLine, sentence: "Being written · started 1 min ago." },
        routing: {
          ...handing.routing,
          handoff: { ...handing.routing.handoff, routerRunId: "run-1", agent: { name: "loop-explorer" } },
        },
        can: { ...handing.can, takeBack: false, stopHandoff: true },
        // The server's reason (core takeBackTooLate, #721 X3).
        takeBackTooLate: "Too late to take back: loop-explorer is already working.",
      },
      stop,
    );
    expect(button(late.panel, "Take it back")).toBeUndefined();
    expect(late.panel.textContent).toContain("Too late to take back: loop-explorer is already working.");
    // What it stops, under the button (#721 D3).
    expect(late.panel.textContent).toContain(stopTheWorkExplainText());
    button(late.panel, "Stop the work…")!.click();
    expect(late.panel.textContent).toContain("Stop the work started from this brief?");
    button(late.panel, "Stop")!.click();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledWith({ action: "stop_handoff" }));
  });

  it("a refused Take it back updates the block in place: no button left beside the refusal (#721 R7-10)", async () => {
    const handing = {
      state: "finished" as const,
      reviewers: [],
      stateLine: {
        label: "Sent on",
        sentence: "Choosing what starts next…",
        super: "closed" as const,
        outcome: "finished" as const,
      },
      routing: {
        router: { id: "rt", name: "feature-router" },
        jobs: [],
        handoff: { router: "feature-router", routerRunId: null, started: null, nothing: false, agent: null },
      },
      can: { ...payload(2).can, review: false, submit: true, takeBack: true },
    };
    const review = vi.fn(() => Promise.reject(new ApiError("document_finish_refused", 409)));
    const ref: { p?: ReviewPanel } = {};
    const loadLatest = vi.fn(async () => {
      ref.p?.apply({
        ...payload(2),
        ...handing,
        stateLine: { ...handing.stateLine, sentence: "Being written · started 1 min ago." },
        can: { ...handing.can, takeBack: false, stopHandoff: true },
        takeBackTooLate: "Too late to take back: loop-explorer is already working.",
      });
    });
    const mounted = mountPanel(handing, review, { loadLatest });
    ref.p = mounted.p;
    button(mounted.panel, "Take it back")!.click();
    await vi.waitFor(() => expect(loadLatest).toHaveBeenCalled());
    await vi.waitFor(() => expect(button(mounted.panel, "Take it back")).toBeUndefined());
    expect(mounted.panel.textContent).toContain("Too late to take back: loop-explorer is already working.");
    expect(mounted.panel.textContent).not.toContain("is deciding what starts next");
    expect(mounted.panel.textContent).not.toContain("its run is one you may not stop");
  });

  it("once the first stage is written, the owner reads why Take it back went, with Dismiss (#721 R7-6, R16 P8)", () => {
    localStorage.clear();
    const { panel } = mountPanel({
      ...payload(2),
      state: "finished" as const,
      reviewers: [],
      stateLine: {
        label: "Sent on",
        sentence: null,
        super: "closed" as const,
        outcome: "finished" as const,
      },
      routing: {
        router: { id: "rt", name: "feature-router" },
        jobs: [],
        handoff: {
          router: "feature-router",
          routerRunId: "run-1",
          started: { setId: "set-1", stage: "Directions" },
          nothing: false,
          agent: null,
        },
      },
      can: { ...payload(2).can, review: false, takeBack: false, stopHandoff: false },
      takeBackTooLate: "Too late: feature-router already started loop-explorer.",
    });
    expect(button(panel, "Take it back")).toBeUndefined();
    expect(button(panel, "Stop the work…")).toBeUndefined();
    // A durable fact (the server says it whenever Take it back is gone), not a line that flashes and vanishes.
    expect(panel.textContent).toContain("Too late: feature-router already started loop-explorer.");
    expect(button(panel, "Dismiss")).toBeDefined();
    // The strip and the badge say what happened ("Sent on").
    expect(panel.textContent).toContain("Sent on");
  });

  it("Too late stays while the server says it, Stop the work… or not; Dismiss holds across a reload (#721 R16 P8)", () => {
    localStorage.clear();
    const handoff = {
      router: "feature-router",
      routerRunId: "run-1",
      started: null as { setId: string; stage: string } | null,
      nothing: false,
      agent: { name: "loop-explorer" } as { name: string } | null,
    };
    const finished = { id: "fin-1", kind: "finished", createdAt: "2026-11-29T11:00:00Z" };
    const working = {
      ...payload(2),
      state: "finished" as const,
      reviewers: [],
      events: [{ ...payload(2).events[0], ...finished }, ...payload(2).events],
      routing: { router: { id: "rt", name: "feature-router" }, jobs: [], handoff },
      can: { ...payload(2).can, review: false, takeBack: false, stopHandoff: true },
      takeBackTooLate: "Too late to take back: loop-explorer is already working.",
    } as ReviewPayload;
    const { panel, p } = mountPanel(working);
    expect(panel.textContent).toContain("Too late to take back: loop-explorer is already working.");
    expect(button(panel, "Stop the work…")).toBeDefined();
    // The work ended: nothing to stop any more, but the reason the take-back went stays, in the server's words.
    p.apply({
      ...working,
      routing: {
        ...working.routing!,
        handoff: { ...handoff, agent: null, started: { setId: "s", stage: "Directions" } },
      },
      can: { ...working.can, stopHandoff: false },
      takeBackTooLate: "Too late: feature-router already started loop-explorer.",
    });
    expect(button(panel, "Stop the work…")).toBeUndefined();
    expect(panel.textContent).toContain("Too late: feature-router already started loop-explorer.");
    // Dismiss puts it away for this hand-off, and a reload (a new panel) keeps it away.
    button(panel, "Dismiss")!.click();
    expect(panel.textContent).not.toContain("Too late");
    expect(mountPanel(working).panel.textContent).not.toContain("Too late");
    // A new finish is a new hand-off: its line shows again.
    const again = { ...working, events: [{ ...working.events[0], id: "fin-2" }, ...working.events.slice(1)] };
    expect(mountPanel(again).panel.textContent).toContain("Too late to take back");
    localStorage.clear();
  });

  it("too late to take back: Add to the brief says what an edit does and puts the cursor in the brief (#721 R6-8)", () => {
    const line = addToBriefText({ version: 1 });
    const editDocument = vi.fn();
    const finished = {
      ...payload(2),
      state: "finished" as const,
      reviewers: [],
      stateLine: {
        label: "Sent on",
        sentence: null,
        super: "closed" as const,
        outcome: "finished" as const,
      },
      routing: {
        router: { id: "rt", name: "feature-router" },
        jobs: [],
        handoff: {
          router: "feature-router",
          routerRunId: "run-1",
          started: null,
          nothing: false,
          agent: { name: "loop-explorer" },
        },
      },
      can: { ...payload(2).can, review: false, takeBack: false, stopHandoff: true, addToBrief: true },
      takeBackTooLate: "Too late to take back: loop-explorer is already working.",
      addToBrief: line,
    };
    const { panel } = mountPanel(finished, vi.fn(), { editDocument });
    expect(panel.textContent).toContain(line);
    // Beside Stop the work…, not instead of it.
    expect(button(panel, "Stop the work…")).toBeDefined();
    button(panel, ADD_TO_BRIEF_TEXT)!.click();
    expect(editDocument).toHaveBeenCalledOnce();
    // A page with no text editor: the line alone says how.
    const bare = mountPanel(finished);
    expect(bare.panel.textContent).toContain(line);
    expect(button(bare.panel, ADD_TO_BRIEF_TEXT)).toBeUndefined();
    // Not the owner's: neither.
    const notMine = mountPanel({ ...finished, can: { ...finished.can, addToBrief: false }, addToBrief: null });
    expect(button(notMine.panel, ADD_TO_BRIEF_TEXT)).toBeUndefined();
  });

  it("an edited brief says what finishing it again does, on the card and in the finish step (#721 R6-8)", () => {
    const again = handAgainAfterEditText({ version: 1 });
    const { panel } = mountPanel({
      ...payload(3),
      state: "draft" as const,
      reviewers: [],
      routing: { router: { id: "rt", name: "feature-router" }, jobs: [] },
      can: { ...payload(3).can, review: false, submit: true, finish: true },
      handAgainAfterEdit: again,
    });
    expect(panel.textContent).toContain(again);
    button(panel, "Finish and send on")!.click();
    expect(panel.querySelector(".rv-form")?.textContent).toContain(again);
  });

  describe("with a router: Mark finished hands the document to it", () => {
    const router = { id: "rt", name: "Loop router" };
    const draft = { ...payload(2).can, review: false, submit: true, finish: true };
    const job = (outcome: string | null, started: { agentName: string; task: string | null }[] = []) => ({
      at: new Date().toISOString(),
      eventId: "ev-fin",
      outcome,
      routerName: "Loop router",
      started,
    });
    const finishedOver = (
      jobs: ReturnType<typeof job>[],
      {
        at = new Date().toISOString(),
        finishRoutes = true,
        finishJobEventId = null,
        now,
        eventId = "ev-fin",
      }: { at?: string; finishRoutes?: boolean; finishJobEventId?: string | null; now?: string; eventId?: string } = {},
    ) => ({
      state: "finished" as const,
      reviewers: [],
      routing: { router, finishRoutes, finishJobEventId, now, jobs },
      events: [
        {
          id: eventId,
          kind: "finished",
          actorName: "Olive",
          fromState: "draft" as const,
          toState: "finished" as const,
          versionNumber: 2,
          note: null,
          createdAt: at,
        },
      ],
    });

    it("the Routing log names a redo's ask on the brief (critic round 13)", () => {
      const asked = {
        ...job("started", [{ agentName: "loop-critic", task: null }]),
        eventId: "ev-redo",
        routerName: "feature-router",
        decision: "Moved on: loop-critic is writing the Critique (feature-router decided).",
        briefChanged: { stage: "Critique", version: 2 },
      };
      const { panel } = mountPanel(finishedOver([asked]));
      const entry = [...panel.querySelectorAll(".rv-events li")].find((li) => li.querySelector(".rv-redo"))!;
      expect(entry.querySelector(".rv-redo")?.textContent).toBe(
        " Redo from Critique with v2 of this brief: the Critique is built again.",
      );
      // Before the decision line.
      const decision = entry.querySelector(".rv-decision")!;
      expect(
        entry.querySelector(".rv-redo")!.compareDocumentPosition(decision) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("the draft card says what finishing does, with Finish and hand to <router> its one primary action", () => {
      const { panel } = mountPanel({ state: "draft", reviewers: [], routing: { router, jobs: [] }, can: draft });
      const card = panel.querySelector(".rv-card")!;
      expect(card.textContent).toContain("Marking it finished sends it on. Then the next step is chosen.");
      const finish = [...card.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Finish and send on")!;
      expect(finish.className).toBe("primary");
      expect([...card.querySelectorAll("button.primary")].length).toBe(1);
      expect(
        [...card.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Start review")?.className,
      ).toBe("tonal");
      // Not offered a second time under Manage.
      expect(
        [...panel.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Finish and send on"),
      ).toHaveLength(1);
      expect(button(panel, "Mark finished")).toBeUndefined();
      finish.click();
      // What starts comes first (#721 FH), then that it skips review.
      expect(panel.querySelector(".rv-form p")?.textContent).toMatch(
        /^This sends this document on: the next step is chosen for it \(for example an agent starts work on it\)\. You'll see it under Your projects in progress\. A new version/,
      );
      // The finish step's heading, name and confirm say where it goes too.
      expect(panel.querySelector(".rv-form h3")?.textContent).toBe("Finish and send on");
      expect(panel.querySelector(".rv-form")?.getAttribute("aria-label")).toBe("Finish and send on");
      expect(panel.querySelector(".rv-form button.primary")?.textContent?.trim()).toBe("Finish and send on");
    });

    it("the finish step says what usually comes next only when a next stage is possible (#721 R15 P2, SC7)", () => {
      const step = (routing: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
        const { panel } = mountPanel({
          state: "draft",
          reviewers: [],
          routing: { router, jobs: [], ...routing },
          can: draft,
          ...extra,
        });
        [...panel.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Finish and send on")!.click();
        return panel.querySelector(".rv-form p")?.textContent ?? "";
      };
      expect(step({ usuallyNext: "Critique" })).toContain("Usually next in this loop: Critique.");
      expect(step({ usuallyNext: "Critique", lastStage: true })).not.toContain("Usually next");
      expect(step({ usuallyNext: "Critique" }, { workEnded: "stopped" })).not.toContain("Usually next");
    });

    it("the top bar shows Finish and hand to <router> as a visible button that opens the finish step", () => {
      const showReviewTab = vi.fn();
      const { banner, panel } = mountPanel(
        { state: "draft", reviewers: [], routing: { router, jobs: [] }, can: draft },
        vi.fn(),
        { showReviewTab },
      );
      const top = banner.querySelector<HTMLButtonElement>("button.rb-finish")!;
      expect(top.textContent?.trim()).toBe("Finish and send on");
      expect(top.className).toContain("primary");
      // Beside the status pill, not inside it.
      expect(banner.querySelector(".rb-status")?.contains(top)).toBe(false);
      top.click();
      expect(showReviewTab).toHaveBeenCalled();
      expect(panel.querySelector(".rv-form")?.getAttribute("aria-label")).toBe("Finish and send on");
      // During the confirm, one Finish button: the step's own; the top bar's comes back on Cancel (#721 R16 P7).
      expect(banner.querySelector(".rb-finish")).toBeNull();
      const finishes = () =>
        [...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Finish and send on");
      expect(finishes()).toHaveLength(1);
      [...panel.querySelectorAll<HTMLButtonElement>(".rv-form button")]
        .find((b) => b.textContent === "Cancel")!
        .click();
      expect(banner.querySelector(".rb-finish")).not.toBeNull();
    });

    it("no top-bar finish without a router, for an alternative of an open group, or once finished", () => {
      expect(mountPanel({ state: "draft", reviewers: [], can: draft }).banner.querySelector(".rb-finish")).toBeNull();
      expect(
        mountPanel({
          state: "draft",
          reviewers: [],
          routing: { router, finishRoutes: false, jobs: [] },
          can: draft,
        }).banner.querySelector(".rb-finish"),
      ).toBeNull();
      expect(mountPanel(finishedOver([job(null)])).banner.querySelector(".rb-finish")).toBeNull();
    });

    it("without a router, Mark finished stays a Manage action and the card says nothing of a hand-off", () => {
      const { panel } = mountPanel({ state: "draft", reviewers: [], can: draft });
      expect(panel.querySelector(".rv-card")?.textContent).not.toContain("hands it to");
      expect(button(panel, "Mark finished")!.className).toBe("neutral");
    });

    // Critic check G4: a brief whose project still runs is never handed on beside it; its owner chooses (round 10:
    // keep going, redo from a stage, or start over; each says what happens to reviews already given).
    type Stage = { setId: string; label: string; briefVersion: number | null };
    const stages: Stage[] = [
      { setId: "set-dirs", label: "Directions", briefVersion: 1 },
      { setId: "set-crit", label: "Critique", briefVersion: 1 },
    ];
    const runningBrief = (review: Parameters<typeof mountPanel>[1], o: { stages?: Stage[] } = { stages }) =>
      mountPanel(
        {
          state: "draft",
          reviewers: [],
          currentVersion: 2,
          routing: {
            router,
            finishRoutes: false,
            finishOffered: true,
            finishProject: "Critique",
            ...(o.stages ? { finishStages: o.stages } : {}),
            jobs: [],
          },
          can: draft,
        },
        review,
      );
    const finished = () => vi.fn().mockResolvedValue({ review: { ...payload(2), state: "finished", reviewers: [] } });
    it("a brief whose project still runs: finishing names the stage running now and offers Keep going first", async () => {
      const review = finished();
      const { panel } = runningBrief(review);
      button(panel, "Finish v2…")!.click();
      expect(panel.textContent).toContain("The project is at Critique, written from v1 of this brief.");
      expect(panel.textContent).toContain(
        "Keep going: Critique continues as is from v1; stages after it use v2. Reviews already given still count.",
      );
      expect(panel.textContent).not.toContain("hands it to");
      expect(button(panel, "Keep going")!.className).toBe("primary");
      button(panel, "Keep going")!.click();
      await vi.waitFor(() => expect(review).toHaveBeenCalledWith({ action: "finish", then: "keep" }));
    });
    it("v2 of a brief whose project still runs: one Finish on the card and the top bar, whose words match the step (#721 R16 4.2, I4)", () => {
      const { panel, banner } = runningBrief(finished());
      const lead = button(panel, "Finish v2…")!;
      expect(lead.className).toBe("primary");
      const card = panel.querySelector(".rv-card")!.textContent ?? "";
      expect(card).toContain("Not in review yet");
      // Keep going (the default) hands nothing on: the card never promises a hand-off.
      expect(card).not.toContain("hands it to");
      expect(card).toContain("Finishing v2 asks you first: keep going, redo from a stage, or start over from v2.");
      expect(button(panel, "Mark finished")).toBeUndefined();
      expect(button(panel, "Finish and hand to Loop router")).toBeUndefined();
      expect(banner.querySelector("button.rb-finish")?.textContent?.trim()).toBe("Finish v2…");
      // It opens the step that asks about the running project; during it, no other Finish shows (P7).
      lead.click();
      expect(button(panel, "Keep going")).toBeDefined();
      expect(banner.querySelector(".rb-finish")).toBeNull();
      expect(
        [...document.querySelectorAll("button")].filter((b) =>
          /^(Finish|Mark finished)/u.test(b.textContent?.trim() ?? ""),
        ),
      ).toHaveLength(0);
    });
    it("redo from the stage running now: keeps the stages before it, and sends then: redo with that stage", async () => {
      const review = finished();
      const { panel } = runningBrief(review);
      button(panel, "Finish v2…")!.click();
      const pick = panel.querySelector<HTMLSelectElement>("select.rv-redo-stage")!;
      expect([...pick.options].map((o) => o.textContent)).toEqual(["Directions", "Critique"]);
      expect(pick.value).toBe("set-crit");
      expect(panel.textContent).toContain(
        "Redo Critique with v2: keeps Directions and the reviews given on it; Critique is written and reviewed again.",
      );
      button(panel, "Redo from this stage")!.click();
      await vi.waitFor(() =>
        expect(review).toHaveBeenCalledWith({ action: "finish", then: "redo", redoFrom: "set-crit" }),
      );
    });
    it("redo from an earlier stage says the stages after it are stopped and built again", () => {
      const { panel } = runningBrief(finished(), {
        stages: [...stages, { setId: "set-plan", label: "Plan", briefVersion: null }],
      });
      button(panel, "Finish v2…")!.click();
      expect(panel.textContent).toContain("The project is at Plan, written from an earlier version of this brief.");
      const pick = panel.querySelector<HTMLSelectElement>("select.rv-redo-stage")!;
      pick.value = "set-crit";
      pick.dispatchEvent(new Event("change"));
      expect(panel.textContent).toContain(
        "Redo Critique with v2: keeps Directions and the reviews given on it; Critique is written and reviewed again, and Plan after it is stopped and built again.",
      );
      pick.value = "set-dirs";
      pick.dispatchEvent(new Event("change"));
      expect(panel.textContent).toContain(
        "Redo Directions with v2: nothing is kept, and reviews given so far no longer count; Directions is written and reviewed again, and Critique and Plan after it are stopped and built again.",
      );
    });
    it("start over is never the default: styled as dangerous, it says reviews already given no longer count", async () => {
      const review = finished();
      const { panel } = runningBrief(review);
      button(panel, "Finish v2…")!.click();
      expect(panel.textContent).toContain(
        "Start over with v2: stops everything, including approved stages, and runs the whole loop again. Reviews already given no longer count.",
      );
      expect(button(panel, "Start over with v2")!.className).toBe("danger");
      button(panel, "Start over with v2")!.click();
      await vi.waitFor(() => expect(review).toHaveBeenCalledWith({ action: "finish", then: "start_over" }));
    });
    it("with one stage so far there is nothing to keep: no redo, only keep going or start over", () => {
      const { panel } = runningBrief(finished(), { stages: [stages[0]] });
      button(panel, "Finish v2…")!.click();
      expect(panel.querySelector("select.rv-redo-stage")).toBeNull();
      expect(button(panel, "Keep going")).toBeTruthy();
      expect(button(panel, "Start over with v2")).toBeTruthy();
    });
    it("Cancel finishes nothing", () => {
      const review = finished();
      const { panel } = runningBrief(review);
      button(panel, "Finish v2…")!.click();
      button(panel, "Cancel")!.click();
      expect(review).not.toHaveBeenCalled();
      expect(panel.querySelector("select.rv-redo-stage")).toBeNull();
    });
    it("a kept finish's card says the earlier work kept running, never that its router is deciding", () => {
      const { panel } = mountPanel({
        state: "finished",
        reviewers: [],
        events: [{ ...payload(2).events[0], id: "ev-kept", kind: "finished", createdAt: new Date().toISOString() }],
        routing: { router, finishRoutes: true, keptFinishes: ["ev-kept"], jobs: [], now: new Date().toISOString() },
        can: draft,
      });
      expect(panel.textContent).toContain("Kept the earlier work running: nothing new started from this version.");
      expect(panel.textContent).not.toContain("Choosing what starts next…");
    });

    it("a redone finish's card names the stage being built again, never that the earlier work kept running", () => {
      const { panel } = mountPanel({
        state: "finished",
        reviewers: [],
        events: [
          {
            ...payload(2).events[0],
            id: "ev-redo",
            kind: "finished",
            versionNumber: 2,
            actorName: "Dana",
            createdAt: new Date().toISOString(),
          },
        ],
        routing: {
          router,
          finishRoutes: true,
          redoneFinishes: [{ eventId: "ev-redo", stage: "Critique" }],
          jobs: [],
          now: new Date().toISOString(),
        },
        can: draft,
      });
      expect(panel.textContent).toContain("Building Critique again from this version; the stages before it were kept.");
      // Its History says which stage was redone (critic round 12).
      expect(panel.querySelector(".rv-events")?.textContent).toContain(
        "finished v2 and asked for Critique to be built again",
      );
      expect(panel.textContent).not.toContain("Kept the earlier work running");
    });

    it("a kept finish says so in History and on its card, from the choice recorded with it (#721 R16 4.3)", () => {
      const { panel } = mountPanel({
        state: "finished",
        reviewers: [],
        events: [
          {
            ...payload(2).events[0],
            id: "ev-keep",
            kind: "finished",
            versionNumber: 2,
            actorName: "Dana",
            then: "keep",
            createdAt: new Date().toISOString(),
          },
        ],
        routing: { router, finishRoutes: false, keptFinishes: ["ev-keep"], jobs: [], now: new Date().toISOString() },
        can: draft,
      });
      expect(panel.querySelector(".rv-events")?.textContent).toContain("finished v2 and kept the earlier work running");
      expect(panel.textContent).toContain("Kept the earlier work running");
    });

    it("an alternative whose group is still open: no hand-off promised, and Mark finished stays under Manage", () => {
      const { panel } = mountPanel({
        state: "draft",
        reviewers: [],
        routing: { router, finishRoutes: false, jobs: [] },
        can: draft,
      });
      const card = panel.querySelector(".rv-card")!;
      expect(card.textContent).not.toContain("hands it to");
      expect(button(panel, "Mark finished")!.className).toBe("neutral");
      button(panel, "Mark finished")!.click();
      expect(panel.textContent).not.toContain("which decides what starts next");
      expect(panel.textContent).toContain(
        "It is sent on with the rest of its group, once the other alternatives are finished.",
      );
    });

    it("after finishing an alternative of an open group, the card says it waits for the group and asks nothing", () => {
      vi.useFakeTimers();
      try {
        const loadLatest = vi.fn(() => Promise.resolve());
        const { panel } = mountPanel(finishedOver([], { finishRoutes: false }), vi.fn(), { loadLatest });
        const card = panel.querySelector(".rv-card")!.textContent;
        expect(card).not.toContain("Handed to");
        expect(card).not.toContain("Choosing what starts next…");
        expect(card).toContain("It is sent on with the rest of its group");
        vi.advanceTimersByTime(10_000);
        expect(loadLatest).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("a fresh finish polls for its outcome, and stops once the panel is gone from the page", () => {
      vi.useFakeTimers();
      try {
        const loadLatest = vi.fn(() => Promise.resolve());
        const { panel } = mountPanel(finishedOver([]), vi.fn(), { loadLatest });
        expect(panel.querySelector(".rv-card")!.textContent).toContain("Choosing what starts next…");
        panel.remove();
        vi.advanceTimersByTime(60_000);
        expect(loadLatest).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("an older finish with no routing job claims no hand-off and does not poll", () => {
      vi.useFakeTimers();
      try {
        const loadLatest = vi.fn(() => Promise.resolve());
        const old = new Date(Date.now() - 5 * 60_000).toISOString();
        const { panel } = mountPanel(finishedOver([], { at: old }), vi.fn(), { loadLatest });
        const card = panel.querySelector(".rv-card")!;
        expect(card.textContent).not.toContain("Handed to");
        expect(card.textContent).not.toContain("Choosing what starts next…");
        expect(card.querySelector(".rv-handoff")).toBeNull();
        vi.advanceTimersByTime(10_000);
        expect(loadLatest).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("an alternative finished before its group shows the group's job: handed with the rest of its group", () => {
      vi.useFakeTimers();
      try {
        const loadLatest = vi.fn(() => Promise.resolve());
        const groupJob = { ...job("started", [{ agentName: "Critic", task: null }]), eventId: "ev-b" };
        const { panel } = mountPanel(finishedOver([groupJob], { finishJobEventId: "ev-b" }), vi.fn(), { loadLatest });
        const card = panel.querySelector(".rv-card")!.textContent;
        expect(card).toContain("Sent on with the rest of its group.");
        expect(card).toContain("Started Critic.");
        expect(card).not.toContain("Choosing what starts next…");
        vi.advanceTimersByTime(10_000);
        expect(loadLatest).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("measures a finish's age on the server's clock, not the browser's", () => {
      vi.useFakeTimers();
      try {
        const loadLatest = vi.fn(() => Promise.resolve());
        // Just now by this browser's clock, but five minutes old by the server's: no hand-off is claimed.
        const later = new Date(Date.now() + 5 * 60_000).toISOString();
        const { panel } = mountPanel(finishedOver([], { now: later }), vi.fn(), { loadLatest });
        expect(panel.querySelector(".rv-card")!.textContent).not.toContain("Handed to");
        vi.advanceTimersByTime(10_000);
        expect(loadLatest).not.toHaveBeenCalled();
        // And the other way: an old finish by the browser's clock, fresh by the server's, is still awaited.
        const old = new Date(Date.now() - 5 * 60_000).toISOString();
        const fresh = mountPanel(finishedOver([], { at: old, now: old }), vi.fn(), { loadLatest });
        expect(fresh.panel.querySelector(".rv-card")!.textContent).toContain("Choosing what starts next…");
      } finally {
        vi.useRealTimers();
      }
    });

    it("a finish made again before the next ask is watched in its place, even when the loads render nothing", async () => {
      vi.useFakeTimers();
      try {
        let release: () => void = () => undefined;
        const loadLatest = vi
          .fn<() => Promise<void>>()
          // The first ask is still in flight when the document is finished again.
          .mockImplementationOnce(() => new Promise<void>((done) => (release = done)))
          .mockResolvedValue(undefined);
        const { panel, p } = mountPanel(finishedOver([]), vi.fn(), { loadLatest });
        await vi.advanceTimersByTimeAsync(3000);
        expect(loadLatest).toHaveBeenCalledTimes(1);
        // Reopened and finished again: the page renders the new finish while the old ask is pending.
        p.apply({ ...payload(2), ...finishedOver([], { eventId: "ev-fin-2" }) });
        release();
        await vi.advanceTimersByTimeAsync(3000);
        expect(loadLatest).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(3000);
        expect(loadLatest).toHaveBeenCalledTimes(3);
        expect(panel.querySelector(".rv-card")!.textContent).toContain("Choosing what starts next…");

        // And a finish made again while the old ask's timer has not fired yet: the old timer stops, the new one asks.
        const again = vi.fn(() => Promise.resolve());
        const second = mountPanel(finishedOver([]), vi.fn(), { loadLatest: again });
        await vi.advanceTimersByTimeAsync(1000);
        second.p.apply({ ...payload(2), ...finishedOver([], { eventId: "ev-fin-3" }) });
        await vi.advanceTimersByTimeAsync(2000);
        expect(again).toHaveBeenCalledTimes(0);
        await vi.advanceTimersByTimeAsync(1000);
        expect(again).toHaveBeenCalledTimes(1);
        for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(3000);
        expect(again).toHaveBeenCalledTimes(6);
      } finally {
        vi.useRealTimers();
      }
    });

    it("a refused hand-off shows only why, not 'Handed to'", () => {
      const { panel } = mountPanel(finishedOver([job("run_refused")]));
      const card = panel.querySelector(".rv-card")!.textContent;
      expect(card).not.toContain("Handed to");
      expect(card).toContain("Not routed: the router's run was refused (budget).");
    });

    it("after finishing, the card names the router and what it started", () => {
      const { panel } = mountPanel(finishedOver([job("started", [{ agentName: "Critic", task: "Critique it" }])]));
      const card = panel.querySelector(".rv-card")!.textContent;
      expect(card).toContain("Sent on.");
      expect(card).toContain("Started Critic.");
      const nothing = mountPanel(finishedOver([job("started")]));
      expect(nothing.panel.querySelector(".rv-card")!.textContent).toContain("Nothing started.");
    });

    it("while the outcome has not arrived, the card says the router is deciding and asks again", () => {
      vi.useFakeTimers();
      try {
        const loadLatest = vi.fn(() => Promise.resolve());
        const { panel } = mountPanel(finishedOver([]), vi.fn(), { loadLatest });
        expect(panel.querySelector(".rv-card")!.textContent).toContain("Choosing what starts next…");
        const status = panel.querySelector(".rv-handoff")!;
        expect(status.getAttribute("role")).toBe("status");
        expect(status.getAttribute("aria-live")).toBe("polite");
        vi.advanceTimersByTime(3000);
        expect(loadLatest).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps asking when a reload fails or renders nothing, then says so after the last ask", async () => {
      vi.useFakeTimers();
      try {
        // A failed load, then loads that change nothing and render nothing (documents.ts refresh on error or defer).
        const loadLatest = vi
          .fn<() => Promise<void>>()
          .mockRejectedValueOnce(new Error("offline"))
          .mockResolvedValue(undefined);
        const { panel } = mountPanel(finishedOver([]), vi.fn(), { loadLatest });
        await vi.advanceTimersByTimeAsync(3000);
        expect(loadLatest).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(3000);
        expect(loadLatest).toHaveBeenCalledTimes(2);
        for (let i = 0; i < 25; i++) await vi.advanceTimersByTimeAsync(3000);
        expect(loadLatest).toHaveBeenCalledTimes(20);
        const card = panel.querySelector(".rv-card")!.textContent;
        expect(card).toContain("No outcome yet; reload to check.");
        expect(card).not.toContain("Choosing what starts next…");
      } finally {
        vi.useRealTimers();
      }
    });

    it("History says a stage close carried the version into the later stage, never 'replaced' (#721 FR1)", () => {
      const ev = (kind: string, carried: boolean) => ({
        id: `ev-${kind}-${carried}`,
        kind,
        actorName: "feature-router",
        fromState: "draft" as const,
        toState: "replaced" as const,
        versionNumber: 1,
        note: null,
        ...(carried ? { carried: true as const } : {}),
        createdAt: new Date().toISOString(),
      });
      const { panel } = mountPanel({
        state: "replaced",
        reviewers: [],
        replacedBy: { id: "c", title: "Critique", carried: true },
        events: [ev("replaced", true)],
      });
      const log = panel.querySelector(".rv-events")!.textContent ?? "";
      expect(log).toContain("feature-router carried v1 into Critique");
      expect(log).not.toContain("replaced v1");
      const real = mountPanel({ state: "replaced", reviewers: [], events: [ev("replaced", false)] });
      expect(real.panel.querySelector(".rv-events")!.textContent).toContain("feature-router replaced v1");
    });

    it("the Routing log reads '<router> started <agent>' with the task folded, and '<router> started nothing.'", () => {
      const { panel } = mountPanel({
        state: "draft",
        reviewers: [],
        routing: {
          router,
          jobs: [job("started", [{ agentName: "Critic", task: "Critique the overview" }]), job("started")],
        },
      });
      const log = panel.querySelector(".rv-events")!;
      expect(log.textContent).toContain("Loop router started Critic");
      expect(log.textContent).not.toContain("started:");
      const details = log.querySelector<HTMLDetailsElement>("details.rv-task")!;
      expect(details.open).toBe(false);
      expect(details.querySelector("summary")!.textContent).toBe("Task for Critic");
      expect(details.textContent).toContain("Critique the overview");
      expect(log.textContent).toContain("Loop router started no agent.");
    });
  });

  it("offers no Mark finished without can.finish", () => {
    const { panel } = mountPanel({ state: "draft", reviewers: [] });
    expect(button(panel, "Mark finished")).toBeUndefined();
  });

  it("says a stage the loop carried on was carried into the later document, not replaced (#721 CI)", () => {
    const { banner, panel } = mountPanel({
      state: "replaced",
      reviewers: [],
      replacedBy: { id: "c1", title: "Critique", carried: true },
    });
    expect(banner.textContent).toContain("Carried into Critique");
    expect(panel.textContent).toContain("This stage is closed; its points were carried into Critique.");
    expect(panel.textContent).not.toContain("Replaced by");
    expect(panel.querySelector("a[href='/d/c1']")?.textContent).toBe("Critique");
    expect(panel.querySelector(".review-chip")?.getAttribute("title")).toBe("Carried into Critique");
  });

  it("names the replacement and shows an agent's acceptance with its evidence, as text", () => {
    const { banner, panel } = mountPanel({
      state: "replaced",
      reviewers: [],
      replacedBy: { id: "d9", title: "<b>Round 3</b>" },
    });
    expect(banner.textContent).toContain("Done · Replaced by <b>Round 3</b>");
    expect(panel.querySelector("a[href='/d/d9']")?.textContent).toBe("<b>Round 3</b>");
    expect(panel.querySelector("b")).toBeNull();
    // The chip stays on one line: its whole text is its title (#721 CI).
    expect(panel.querySelector(".review-chip")?.getAttribute("title")).toBe("Done · Replaced by <b>Round 3</b>");
    const accepted = mountPanel({
      state: "approved",
      acceptedByAgent: { agentName: "gate-keeper", level: 2, tier: 1 },
      events: [
        {
          id: "e1",
          kind: "agent_accepted",
          actorName: "Agent",
          fromState: "in_review",
          toState: "approved",
          versionNumber: 2,
          note: null,
          createdAt: "2026-11-14T00:00:00Z",
          evidence: {
            gateKind: "gate-3",
            level: 2,
            tier: 1,
            calls: 24,
            agreement: 0.96,
            seriousMisses: 0,
            windowDays: 30,
            rulesVersion: 3,
          },
        },
      ],
    });
    expect(accepted.banner.textContent).toContain("Done · Accepted by agent gate-keeper");
    // Level and tier follow the chip's visible text for screen readers and show on hover; no title (it would replace
    // the visible text as the accessible name).
    const chip = accepted.panel.querySelector(".review-chip")!;
    expect(chip.querySelector(".sr-only")?.textContent).toBe(", Agent level 2, gate tier 1");
    expect(chip.getAttribute("data-tip")).toBe("Agent level 2, gate tier 1");
    expect(chip.hasAttribute("title")).toBe(false);
    expect(accepted.panel.textContent).toContain("96% agreement");
    expect(accepted.panel.textContent).not.toMatch(/approved by/i);
  });

  it("Input changed shows with Dismiss flag, which posts clear_input", async () => {
    const review = vi.fn().mockResolvedValue({ review: { ...payload(2), state: "draft", reviewers: [] } });
    const { panel } = mountPanel(
      {
        state: "draft",
        reviewers: [],
        flags: { inputChanged: [{ inputId: "d1", recorded: 1, current: 2 }], runFailed: null },
        can: { ...payload(2).can, review: false, clearInputChange: true },
      },
      review,
    );
    expect(panel.querySelector(".rv-flag-input")?.textContent).toContain("Input changed");
    const dismiss = button(panel, "Dismiss flag")!;
    expect(dismiss.title).toBe("Hides it without a new version. It comes back if an input changes again.");
    dismiss.click();
    await vi.waitFor(() => expect(review).toHaveBeenCalledWith({ action: "clear_input" }));
  });

  it("for a signed-in member, Input changed is the chip, with Dismiss flag in its popover footer", async () => {
    const review = vi.fn().mockResolvedValue({ review: { ...payload(2), state: "draft", reviewers: [] } });
    const load = vi.fn().mockResolvedValue({ groups: [] });
    const { panel } = mountPanel(
      {
        state: "draft",
        reviewers: [],
        flags: { inputChanged: [{ inputId: "d1", recorded: 1, current: 2 }], runFailed: null },
        can: { ...payload(2).can, review: false, clearInputChange: true },
      },
      review,
      { inputChanges: { documentId: "doc1", load } },
    );
    const chip = panel.querySelector<HTMLButtonElement>(".rv-flag-input button.ic-chip")!;
    expect(chip.textContent).toBe("Input changed · 1");
    // No Dismiss flag outside the popover.
    expect(
      [...panel.querySelectorAll("button")].filter(
        (b) => b.textContent === "Dismiss flag" && !b.closest(".ic-popover"),
      ),
    ).toHaveLength(0);
    chip.click();
    expect(load).toHaveBeenCalledTimes(1);
    panel.querySelector<HTMLButtonElement>(".ic-foot button")!.click();
    await vi.waitFor(() => expect(review).toHaveBeenCalledWith({ action: "clear_input" }));
  });

  it("a live update that changes an input's version keeps the count but reloads the open popover's lines", async () => {
    const view = (to: number) => ({
      groups: [
        {
          documentId: "doc1",
          kind: "document",
          title: "Spec",
          pagePath: "/d/doc1",
          unreadable: 0,
          lines: [
            { documentId: "d1", kind: "document", title: "Reqs", pagePath: "/d/d1", from: 1, to, by: null, at: "" },
          ],
        },
      ],
    });
    const load = vi.fn().mockResolvedValueOnce(view(2)).mockResolvedValueOnce(view(3));
    const flagged = (current: number): Partial<ReviewPayload> => ({
      state: "draft",
      reviewers: [],
      flags: { inputChanged: [{ inputId: "d1", recorded: 1, current }], runFailed: null },
    });
    const { panel, p } = mountPanel(flagged(2), vi.fn(), { inputChanges: { documentId: "doc1", load } });
    const chip = () => panel.querySelector<HTMLButtonElement>(".rv-flag-input button.ic-chip")!;
    chip().click();
    await vi.waitFor(() => expect(panel.querySelector(".ic-popover")?.textContent).toContain("v1 → v2"));

    // The same flagged inputs: the chip (and its open popover) is kept, nothing is asked for again.
    const first = chip();
    p.apply({ ...payload(2), can: { ...payload(2).can, review: false }, ...flagged(2) });
    expect(chip()).toBe(first);
    expect(load).toHaveBeenCalledTimes(1);

    // The input is published again: still one, but the popover shows the current line, open as it was.
    p.apply({ ...payload(2), can: { ...payload(2).can, review: false }, ...flagged(3) });
    expect(chip().textContent).toBe("Input changed · 1");
    expect(chip().getAttribute("aria-expanded")).toBe("true");
    await vi.waitFor(() => expect(panel.querySelector(".ic-popover")?.textContent).toContain("v1 → v3"));
    expect(panel.querySelector(".ic-popover")?.textContent).not.toContain("v1 → v2");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("Owner actions: everyday ones first, then Force approve, Archive and the gate, each saying what it does", () => {
    const { panel } = mountPanel({
      state: "in_review",
      set: { id: "s1", gate: false, gateKind: null, gateTier: null },
      can: { ...payload(2).can, review: false, submit: true, replace: true, force: true, archive: true, gate: true },
    });
    const section = panel.querySelector<HTMLElement>(".rv-owner")!;
    expect(section.querySelector("h4")?.textContent).toBe("Owner actions");
    const labels = [...section.querySelectorAll("button:not(.rv-explain-toggle)")].map((b) => b.textContent?.trim());
    expect(labels).toEqual(["Edit reviewers", "Mark replaced by…", "Force approve", "Archive", "Make this set a gate"]);
    // Two tiers (layout check): the everyday ones as one row of buttons, their lines under the row, each named and
    // tied to its button; then the weightier ones, each a button over its line.
    const row = [...section.querySelectorAll(".rv-manage button:not(.rv-explain-toggle)")].map((b) =>
      b.textContent?.trim(),
    );
    expect(row).toEqual(["Edit reviewers", "Mark replaced by…"]);
    const lines = [...section.querySelectorAll(".rv-manage-lines .rv-explain")];
    expect(lines.map((l) => l.textContent)).toEqual([
      `Edit reviewers: ${EDIT_REVIEWERS_EXPLAIN_TEXT}`,
      `Mark replaced by: ${MARK_REPLACED_EXPLAIN_TEXT}`,
    ]);
    for (const [i, b] of [...section.querySelectorAll(".rv-manage button:not(.rv-explain-toggle)")].entries())
      expect(b.getAttribute("aria-describedby")).toBe(lines[i].id);
    const explained = [...section.querySelectorAll(".rv-explained")].map((e) => [
      e.querySelector("button")?.textContent?.trim(),
      e.querySelector(".rv-explain")?.textContent,
    ]);
    expect(explained).toEqual([
      // Each owner action says what happens (#721 D3): who is asked, what starts or stops.
      ["Force approve", FORCE_EXPLAIN],
      ["Archive", ARCHIVE_EXPLAIN],
      ["Make this set a gate", GATE_MAKE_EXPLAIN],
    ]);
    // No "Manage" heading any more.
    expect([...panel.querySelectorAll("h4")].map((x) => x.textContent)).not.toContain("Manage");
  });

  it("links the review help article beside the state, in a new tab (#721 D1)", () => {
    const { panel } = mountPanel({});
    const help = panel.querySelector<HTMLAnchorElement>(".rv-state a.rv-help")!;
    expect(help.textContent).toBe("Help");
    expect(help.getAttribute("href")).toBe("/web/help/document-review");
    expect(help.getAttribute("target")).toBe("_blank");
    expect(help.getAttribute("aria-label")).toBe("Help: reviewing documents");
  });

  it("names the router in Force approve's line on a routed document (#721 D3)", () => {
    const { panel } = mountPanel({
      routing: { router: { id: "a1", name: "feature-router" }, jobs: [] },
      can: { ...payload(2).can, review: false, force: true },
    });
    const line = panel.querySelector(".rv-owner .rv-explained .rv-explain")?.textContent;
    expect(line).toBe(forceExplainText(true));
    expect(line).toContain("Then the next step is chosen.");
  });

  it("after a verdict, says how long it can change: until the router starts, else its owner; nothing once started (#721 D2)", () => {
    const inSet = { id: "s1", gate: false, gateKind: null, gateTier: null };
    const approved = (routing: ReviewPayload["routing"], set: ReviewPayload["set"] = inSet) =>
      mountPanel({
        routing,
        set,
        reviewers: [{ ...payload(2).reviewers[0], verdict: "approved", versionNumber: 2, current: true }],
        progress: { approved: 1, total: 2 },
        can: { ...payload(2).can, review: true },
      }).panel;
    const line = (panel: HTMLElement) => panel.querySelector(".rv-change-until")?.textContent ?? null;
    expect(line(approved({ router: { id: "a1", name: "feature-router" }, jobs: [] }))).toBe(
      verdictChangeUntilText(true),
    );
    expect(line(approved({ router: null, jobs: [] }))).toBe(verdictChangeUntilText(false));
    expect(line(approved({ router: null, jobs: [] }))).toBe(
      "You can change this until its owner starts the next stage.",
    );
    // A document on its own (no router, no set) has no next stage: no deadline (M-9).
    expect(line(approved({ router: null, jobs: [] }, null))).toBe(VERDICT_CHANGE_ANY_TIME_TEXT);
    // Its router started: the late line says it instead (verdictChangeLateText), never "until".
    expect(
      line(
        approved({
          router: { id: "a1", name: "feature-router" },
          jobs: [],
          lastVerdict: { settling: false, mine: true, started: true },
        }),
      ),
    ).toBeNull();
  });

  it("a reviewer back on a reopened document is told who reopened it and where their verdict is (#721 E5)", () => {
    const { panel } = mountPanel({
      currentVersion: 2,
      reviewers: [{ ...payload(2).reviewers[0], verdict: "approved", versionNumber: 1, current: false }],
      events: [
        {
          id: "e2",
          kind: "reopened",
          actorName: "Dana Owner",
          fromState: "approved",
          toState: "in_review",
          versionNumber: 2,
          note: null,
          createdAt: new Date().toISOString(),
        },
      ],
      can: { ...payload(2).can, review: true },
    });
    expect(panel.querySelector(".rv-reopened")?.textContent).toBe(
      reopenedByText("Dana Owner", { verdict: "approved", version: 1 }),
    );
    expect(panel.querySelector(".rv-reopened")?.textContent).toBe("Reopened by Dana Owner. Your approval is on v1.");
  });

  it("a reviewer added after a reopen, with no verdict before it, is not told it came back to them (#721 E5)", () => {
    const { panel } = mountPanel({
      currentVersion: 2,
      reviewers: [{ ...payload(2).reviewers[0], verdict: "none", versionNumber: null, current: false }],
      events: [
        {
          id: "e2",
          kind: "reopened",
          actorName: "Dana Owner",
          fromState: "approved",
          toState: "in_review",
          versionNumber: 2,
          note: null,
          createdAt: new Date().toISOString(),
        },
      ],
      can: { ...payload(2).can, review: true },
    });
    expect(panel.querySelector(".rv-reopened")).toBeNull();
  });

  it("a reviewer with no verdict here sees a plain No verdict yet, never a verdict on another document (#721 R7-4)", () => {
    const { panel } = mountPanel({ can: { ...payload(2).can, review: true } });
    expect(panel.querySelector(".rv-earlier")).toBeNull();
    expect(panel.textContent).not.toContain("of Directions overview");
    expect(panel.querySelector(".rv-reviewers li")?.textContent).toContain("No verdict yet");
  });

  it("a forced approval says the verdict can no longer change (#721 D2)", () => {
    const { panel } = mountPanel({
      state: "approved",
      forced: { byName: "Dana Owner", versionNumber: 2, notes: ["Ship it"] },
      reviewers: [{ ...payload(2).reviewers[0], verdict: "approved", versionNumber: 2, current: true }],
      can: { ...payload(2).can, review: true },
    });
    expect(panel.querySelector(".rv-change-until")?.textContent).toBe(VERDICT_FINAL_TEXT);
  });

  it("offers a label picker, the gate toggle and the tier from the server's say-so", async () => {
    const review = vi.fn().mockResolvedValue({ review: payload(2) });
    const { panel } = mountPanel(
      {
        state: "draft",
        reviewers: [],
        labelOptions: ["Design draft"],
        set: { id: "s1", gate: true, gateKind: "g", gateTier: 2 },
        can: { ...payload(2).can, review: false, gate: true },
      },
      review,
    );
    expect(button(panel, "Remove the gate")).toBeDefined();
    expect(panel.querySelector("select[aria-label='Gate tier']")).not.toBeNull();
    const select = panel.querySelector<HTMLSelectElement>("select[aria-label='Label']")!;
    select.value = "Design draft";
    select.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(review).toHaveBeenCalledWith({ action: "label", label: "Design draft" }));
  });
});

describe("ReviewPanel: after the viewer's verdict", () => {
  type Other = { name: string; verdict: "approved" | "changes_requested" | "none" };
  const mount = (verdict: "approved" | "changes_requested" | "none", others: number | Other[] = 0) => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    const p = payload(1);
    p.state = verdict === "changes_requested" ? "changes_requested" : "in_review";
    p.reviewers = [
      { ...p.reviewers[0], verdict, versionNumber: verdict === "none" ? null : 1 },
      ...(typeof others === "number"
        ? Array.from({ length: others }, (_, i) => ({ ...p.reviewers[0], id: `o${i}`, name: `Other ${i}`, me: false }))
        : others.map((o, i) => ({
            ...p.reviewers[0],
            id: `o${i}`,
            name: o.name,
            me: false,
            verdict: o.verdict,
            versionNumber: o.verdict === "none" ? null : 1,
            current: o.verdict !== "none",
          }))),
    ];
    const host = {
      api: {} as Api,
      banner,
      panel,
      showReviewTab: vi.fn(),
      showChanges: vi.fn(),
      loadLatest: vi.fn(),
      onLock: vi.fn(),
      onState: vi.fn(),
    } as unknown as ReviewHost;
    new ReviewPanel(host, p, 1);
    return panel;
  };

  it("before a verdict: Your next step, Give your review", () => {
    const panel = mount("none");
    expect(panel.textContent).toContain("Your next step");
    expect(panel.textContent).toContain("Give your review.");
  });

  it("after requesting changes: Your review, and it may still approve", () => {
    const panel = mount("changes_requested");
    expect(panel.textContent).toContain("Your review");
    expect(panel.textContent).not.toContain("Your next step");
    expect(panel.textContent).toContain("A new version comes back to you for review. You can still approve this one.");
    expect(panel.textContent).toContain("You requested changes on v1");
    expect(approve(panel)).toBeTruthy();
  });

  it("after approving while others review: who it waits for", () => {
    const panel = mount("approved", 1);
    expect(panel.textContent).toContain("Your review");
    expect(panel.textContent).toContain("Waiting for Other 0.");
    expect(panel.textContent).toContain("You approved v1");
  });

  it("after approving: a reviewer who requested changes has spoken and is never waited for", () => {
    const panel = mount("approved", [
      { name: "Lee", verdict: "changes_requested" },
      { name: "Sam", verdict: "none" },
    ]);
    expect(panel.textContent).toContain("Waiting for Sam.");
    expect(panel.textContent).not.toContain("Lee.");
    const last = mount("approved", [
      { name: "Lee", verdict: "changes_requested" },
      { name: "Sam", verdict: "approved" },
    ]);
    expect(last.textContent).toContain("Every reviewer has given a verdict. Lee requested changes.");
    expect(last.textContent).not.toContain("Waiting for");
  });
});

describe("ReviewPanel: a note added after the verdict", () => {
  const me = (verdict: "approved" | "changes_requested" | "none", note: string | null) => ({
    id: "r1",
    kind: "member" as const,
    name: "Ada",
    verdict,
    versionNumber: verdict === "none" ? null : 2,
    note,
    current: true,
    me: true,
  });
  const other = { ...me("none", null), id: "r2", name: "Ben", me: false };
  const view = (verdict: "approved" | "changes_requested" | "none", note: string | null = null): ReviewPayload => ({
    ...payload(2),
    state: verdict === "changes_requested" ? "changes_requested" : "in_review",
    reviewers: [me(verdict, note), other],
  });
  const mount = (start: ReviewPayload, review: ReturnType<typeof vi.fn>) => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    const host: ReviewHost = {
      api: { review } as unknown as Api,
      banner,
      panel,
      showReviewTab: vi.fn(),
      showChanges: vi.fn(),
      loadLatest: vi.fn(() => Promise.resolve()),
      onLock: vi.fn(),
      onState: vi.fn(),
    };
    new ReviewPanel(host, start, 2);
    return panel;
  };
  const buttonOf = (panel: HTMLElement, text: string | RegExp) =>
    [...panel.querySelectorAll("button")].find((b) =>
      typeof text === "string" ? b.textContent?.trim() === text : text.test(b.textContent ?? ""),
    );
  const box = (panel: HTMLElement) => panel.querySelector<HTMLTextAreaElement>(".rv-verdict textarea")!;
  const unsaved = (panel: HTMLElement) => panel.querySelector<HTMLElement>(".rv-verdict .rv-unsaved");
  const type = (el: HTMLTextAreaElement, text: string) => {
    el.value = text;
    el.dispatchEvent(new Event("input"));
  };

  it("a new version: the note box starts empty, the earlier note shown read-only with its version (#721 recovery 2)", () => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    const host: ReviewHost = {
      api: { review: vi.fn() } as unknown as Api,
      banner,
      panel,
      showReviewTab: vi.fn(),
      showChanges: vi.fn(),
      loadLatest: vi.fn(() => Promise.resolve()),
      onLock: vi.fn(),
      onState: vi.fn(),
    };
    const p = new ReviewPanel(host, view("approved", "Ship it"), 2);
    expect(box(panel).value).toBe("Ship it");
    // v3 arrives: the viewer's verdict is on v2 now.
    p.apply({
      ...view("approved", "Ship it"),
      currentVersion: 3,
      reviewers: [{ ...me("approved", "Ship it"), current: false }, other],
    });
    p.markRead(3);
    expect(box(panel).value).toBe("");
    expect(panel.querySelector(".rv-earlier-note")?.textContent).toBe("Your note on v2: Ship it");
  });

  it("before a verdict the box is the optional note, labelled above it (not only a placeholder), with no Save note", () => {
    const panel = mount(view("none"), vi.fn());
    const label = panel.querySelector<HTMLLabelElement>(".rv-verdict label.rv-note-label")!;
    expect(label.textContent).toBe("Your note (optional): sent with your verdict");
    expect(label.htmlFor).toBe(box(panel).id);
    expect(label.nextElementSibling).toBe(box(panel));
    expect(buttonOf(panel, "Save note")).toBeUndefined();
  });

  it("after approving, the box adds a note to the approval; unsaved text is marked and Save note records it", async () => {
    const review = vi
      .fn()
      .mockResolvedValueOnce({ review: view("approved") })
      .mockResolvedValueOnce({ review: view("approved", "Ship it") });
    const panel = mount(view("none"), review);
    buttonOf(panel, /^Approve v2$/)!.click();
    await vi.waitFor(() => expect(box(panel).placeholder).toBe("Add a note to your approval"));
    expect(box(panel).getAttribute("aria-label")).toBe("Add a note to your approval");
    expect(unsaved(panel)!.hidden).toBe(true);
    type(box(panel), "Ship it");
    expect(unsaved(panel)!.hidden).toBe(false);
    expect(unsaved(panel)!.textContent).toBe("Not saved");
    buttonOf(panel, "Save note")!.click();
    await vi.waitFor(() => expect(unsaved(panel)!.textContent).toBe("Note saved"));
    expect(review).toHaveBeenLastCalledWith({
      action: "verdict",
      verdict: "approve",
      versionNumber: 2,
      note: "Ship it",
    });
    expect(box(panel).value).toBe("Ship it");
  });

  it("Request changes with a note typed sends it at once as the reason (#721 RQ)", async () => {
    const review = vi.fn().mockResolvedValue({ review: view("changes_requested", "Tighten the intro") });
    const panel = mount(view("none"), review);
    type(box(panel), "Tighten the intro");
    buttonOf(panel, /^Request changes on v2$/)!.click();
    expect(panel.querySelector(".rv-changes")).toBeNull();
    await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(1));
    expect(review).toHaveBeenCalledWith({
      action: "verdict",
      verdict: "request_changes",
      versionNumber: 2,
      note: "Tighten the intro",
    });
  });

  it("Request changes with an empty box asks what needs to change first; nothing is sent until Send", async () => {
    const review = vi.fn().mockResolvedValue({ review: view("changes_requested", "Tighten the intro") });
    const panel = mount(view("none"), review);
    type(box(panel), "   ");
    buttonOf(panel, /^Request changes on v2$/)!.click();
    expect(review).not.toHaveBeenCalled();
    const step = panel.querySelector<HTMLElement>(".rv-changes")!;
    expect(step.getAttribute("aria-label")).toBe("What needs to change?");
    expect(step.textContent).toContain("(the author and whoever writes the next version read it)");
    // Cancel goes back to the verdicts.
    buttonOf(panel, "Cancel")!.click();
    expect(panel.querySelector(".rv-changes")).toBeNull();
    buttonOf(panel, /^Request changes on v2$/)!.click();
    // The box starts at four rows at least (it then grows with the reason, styles.css field-sizing).
    const reason = panel.querySelector<HTMLTextAreaElement>(".rv-changes textarea")!;
    expect(reason.rows).toBeGreaterThanOrEqual(4);
    type(panel.querySelector<HTMLTextAreaElement>(".rv-changes textarea")!, "Tighten the intro");
    buttonOf(panel, "Send request for changes")!.click();
    await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(1));
    expect(review).toHaveBeenCalledWith({
      action: "verdict",
      verdict: "request_changes",
      versionNumber: 2,
      note: "Tighten the intro",
    });
    await vi.waitFor(() => expect(panel.querySelector(".rv-changes")).toBeNull());
    expect(box(panel).placeholder).toBe("Add a note to your change request");
  });

  it("What needs to change? takes the keyboard: focus moves into it, Escape and Cancel return to Request changes", () => {
    const panel = mount(view("none"), vi.fn());
    buttonOf(panel, /^Request changes on v2$/)!.click();
    expect(document.activeElement).toBe(panel.querySelector(".rv-changes textarea"));
    panel
      .querySelector(".rv-changes textarea")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(panel.querySelector(".rv-changes")).toBeNull();
    expect(document.activeElement).toBe(buttonOf(panel, /^Request changes on v2$/));
    buttonOf(panel, /^Request changes on v2$/)!.click();
    buttonOf(panel, "Cancel")!.click();
    expect(document.activeElement).toBe(buttonOf(panel, /^Request changes on v2$/));
  });

  it("after approving with a note, Request changes starts empty: only unsaved typed text is sent as the reason", () => {
    const review = vi.fn().mockResolvedValue({ review: view("changes_requested", "Actually, the intro") });
    const panel = mount(view("approved", "Looks good"), review);
    expect(box(panel).value).toBe("Looks good");
    buttonOf(panel, /^Request changes on v2$/)!.click();
    expect(panel.querySelector<HTMLTextAreaElement>(".rv-changes textarea")!.value).toBe("");
    // Cancel: the box shows the saved note again, not marked unsaved.
    buttonOf(panel, "Cancel")!.click();
    expect(box(panel).value).toBe("Looks good");
    expect(unsaved(panel)!.hidden).toBe(true);
    // Typed and not saved: it is the reason, sent at once.
    type(box(panel), "Actually, the intro");
    buttonOf(panel, /^Request changes on v2$/)!.click();
    expect(panel.querySelector(".rv-changes")).toBeNull();
    expect(review).toHaveBeenCalledWith({
      action: "verdict",
      verdict: "request_changes",
      versionNumber: 2,
      note: "Actually, the intro",
    });
  });

  it("Save note is disabled while the box holds the saved note, both empty included: no Note saved for a no-op (#721 NS)", () => {
    const review = vi.fn();
    const panel = mount(view("approved"), review);
    const save = () => buttonOf(panel, "Save note")!;
    expect(box(panel).value).toBe("");
    expect(save().disabled).toBe(true);
    type(box(panel), "Ship it");
    expect(save().disabled).toBe(false);
    type(box(panel), "");
    expect(save().disabled).toBe(true);
    // Spaces alone are no note: nothing to save over an empty one.
    type(box(panel), "   ");
    expect(save().disabled).toBe(true);
    save().click();
    expect(review).not.toHaveBeenCalled();
    expect(unsaved(panel)!.textContent).not.toBe("Note saved");
    const noted = mount(view("approved", "Looks good"), review);
    expect(buttonOf(noted, "Save note")!.disabled).toBe(true);
    type(box(noted), " Looks good ");
    expect(buttonOf(noted, "Save note")!.disabled).toBe(true);
  });

  it("after requesting changes, the box adds to the change request; the other verdict takes the box's note", async () => {
    const review = vi.fn().mockResolvedValue({ review: view("approved") });
    const panel = mount(view("changes_requested", "Fix the intro"), review);
    expect(box(panel).placeholder).toBe("Add a note to your change request");
    expect(box(panel).value).toBe("Fix the intro");
    type(box(panel), "Fixed now");
    buttonOf(panel, /^Approve v2$/)!.click();
    await vi.waitFor(() => expect(review).toHaveBeenCalled());
    expect(review).toHaveBeenCalledWith({ action: "verdict", verdict: "approve", versionNumber: 2, note: "Fixed now" });
  });

  it("unsaved text survives a redraw (a new payload) and stays marked", () => {
    const review = vi.fn();
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    const p = new ReviewPanel(
      {
        api: { review } as unknown as Api,
        banner,
        panel,
        showReviewTab: vi.fn(),
        showChanges: vi.fn(),
        loadLatest: vi.fn(() => Promise.resolve()),
        onLock: vi.fn(),
        onState: vi.fn(),
      },
      view("approved", "Saved one"),
      2,
    );
    type(box(panel), "Typed, not saved");
    p.apply(view("approved", "Saved one"));
    expect(box(panel).value).toBe("Typed, not saved");
    expect(unsaved(panel)!.hidden).toBe(false);
  });

  describe("the last verdict owed on a routed document (#721 LN)", () => {
    const routed = (otherVerdict: "approved" | "changes_requested" | "none"): ReviewPayload => ({
      ...view("none"),
      reviewers: [
        me("none", null),
        { ...other, verdict: otherVerdict, versionNumber: otherVerdict === "none" ? null : 2 },
      ],
      routing: { router: { id: "fr", name: "feature-router" }, jobs: [] },
    });

    it("the last reviewer's button reads Approve and hand to <router>: one click sends the typed note and the verdict (#721 R7-3)", async () => {
      const review = vi.fn().mockResolvedValue({ review: view("approved") });
      const panel = mount(routed("approved"), review);
      expect(buttonOf(panel, /^Approve v2$/)).toBeFalsy();
      expect(panel.querySelector(".rv-last")!.textContent).toBe(
        "You're the last reviewer. Your approval sends this on. Add anything the next step should know first. Requesting changes sends it on too: it comes back for a new version.",
      );
      type(box(panel), "Watch the totals line");
      buttonOf(panel, "Approve: the next stage starts")!.click();
      await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(1));
      expect(review).toHaveBeenCalledWith({
        action: "verdict",
        verdict: "approve",
        versionNumber: 2,
        note: "Watch the totals line",
      });
    });

    it("an empty note is allowed", async () => {
      const review = vi.fn().mockResolvedValue({ review: view("approved") });
      const panel = mount(routed("changes_requested"), review);
      buttonOf(panel, "Approve: the next step is chosen")!.click();
      await vi.waitFor(() =>
        expect(review).toHaveBeenCalledWith({ action: "verdict", verdict: "approve", versionNumber: 2 }),
      );
    });

    it("never 'the next stage starts' when none can: the last stage, or another reviewer asked for changes (#721 R16 review-2 I4')", () => {
      const last = mount(
        { ...routed("approved"), routing: { ...routed("approved").routing!, lastStage: true } },
        vi.fn(),
      );
      expect(buttonOf(last, "Approve: the next stage starts")).toBeFalsy();
      expect(buttonOf(last, "Approve: the next step is chosen")).toBeTruthy();
      const sentBack = mount(routed("changes_requested"), vi.fn());
      expect(buttonOf(sentBack, "Approve: the next stage starts")).toBeFalsy();
      expect(sentBack.querySelector(".rv-last")!.textContent).not.toContain("next stage");
      // Stopped work: no next stage either.
      const stopped = mount({ ...routed("approved"), workEnded: "stopped" }, vi.fn());
      expect(buttonOf(stopped, "Approve: the next stage starts")).toBeFalsy();
    });

    it("not the last (another reviewer still owes one), or no router: Approve records at once", async () => {
      for (const start of [routed("none"), { ...routed("approved"), routing: { router: null, jobs: [] } }]) {
        const review = vi.fn().mockResolvedValue({ review: view("approved") });
        const panel = mount(start, review);
        buttonOf(panel, /^Approve v2$/)!.click();
        expect(panel.querySelector(".rv-last")).toBeNull();
        await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(1));
      }
    });
  });
});

describe("ReviewPanel: changes requested while others still owe a verdict", () => {
  const reviewer = (id: string, name: string, verdict: "approved" | "changes_requested" | "none", me = false) => ({
    id,
    kind: "member" as const,
    name,
    verdict,
    versionNumber: verdict === "none" ? null : 2,
    note: null,
    current: true,
    me,
  });
  const mount = (routing: ReviewPayload["routing"]) => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    new ReviewPanel(
      {
        api: { review: vi.fn() } as unknown as Api,
        banner,
        panel,
        showReviewTab: vi.fn(),
        showChanges: vi.fn(),
        loadLatest: vi.fn(() => Promise.resolve()),
        onLock: vi.fn(),
        onState: vi.fn(),
      },
      {
        ...payload(2),
        state: "changes_requested",
        reviewers: [
          reviewer("r1", "Lee Reviewer", "changes_requested", true),
          reviewer("r2", "Sam Reviewer", "none"),
          reviewer("r3", "Priya Reviewer", "none"),
        ],
        routing,
      },
      2,
    );
    return panel.querySelector(".rv-card")!.textContent ?? "";
  };

  it("with a router: who it waits for, and that the router decides once every verdict is in", () => {
    expect(mount({ router: { id: "fr", name: "feature-router" }, jobs: [] })).toContain(
      "Changes requested by you. Waiting for Sam Reviewer and Priya Reviewer. When every reviewer has given a verdict, the next step is chosen.",
    );
  });

  it("without a router: the new version comes back to the reviewer, as before", () => {
    expect(mount({ router: null, jobs: [] })).toContain("A new version comes back to you for review.");
  });

  it("once every verdict is in on a routed document, the router decides what comes next", () => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    new ReviewPanel(
      {
        api: { review: vi.fn() } as unknown as Api,
        banner,
        panel,
        showReviewTab: vi.fn(),
        showChanges: vi.fn(),
        loadLatest: vi.fn(() => Promise.resolve()),
        onLock: vi.fn(),
        onState: vi.fn(),
      },
      {
        ...payload(2),
        state: "changes_requested",
        reviewers: [reviewer("r1", "Ada", "approved", true), reviewer("r2", "Lee Reviewer", "changes_requested")],
        routing: { router: { id: "fr", name: "feature-router" }, jobs: [] },
      },
      2,
    );
    expect(panel.querySelector(".rv-card")!.textContent).toContain(
      "Every reviewer has given a verdict. Lee Reviewer requested changes. Then the next step is chosen.",
    );
  });

  describe("the last verdict's settle window", () => {
    const mountLast = (
      lastVerdict: { settling: boolean; mine: boolean; pending?: true; started?: true; queued?: true } | null,
      jobs: unknown[] = [],
    ) => {
      document.body.replaceChildren();
      const banner = document.createElement("div");
      const panel = document.createElement("div");
      document.body.append(banner, panel);
      const review = vi.fn();
      const ui = new ReviewPanel(
        {
          api: { review } as unknown as Api,
          banner,
          panel,
          showReviewTab: vi.fn(),
          showChanges: vi.fn(),
          loadLatest: vi.fn(() => Promise.resolve()),
          onLock: vi.fn(),
          onState: vi.fn(),
        },
        {
          ...payload(2),
          state: "approved",
          reviewers: [reviewer("r1", "Ada", "approved", true), reviewer("r2", "Lee Reviewer", "approved")],
          routing: {
            router: { id: "fr", name: "feature-router" },
            jobs: jobs as never[],
            // As the server computes it (core newestDecisionOf).
            newestDecision: newestDecisionOf(jobs as { outcome: string | null; decision: string | null }[]),
            lastVerdict,
          },
        },
        2,
      );
      return { panel, ui, review };
    };
    const card = (panel: HTMLElement) => panel.querySelector(".rv-card")!.textContent ?? "";

    it("the last reviewer is told the router starts in about a minute, with the note box to add to it", () => {
      const { panel } = mountLast({ settling: true, mine: true });
      expect(card(panel)).toContain(
        "You're the last reviewer. The next step starts in about a minute: add or change your note before then.",
      );
      expect(panel.querySelector("textarea")).not.toBeNull();
      // Just given, before its job is recorded: the server says it is pending, and the panel the same.
      expect(card(mountLast({ settling: true, mine: true, pending: true }).panel)).toContain(
        "You're the last reviewer.",
      );
      // No completing verdict the server knows of (a plan, say): no settle line, whoever gave the last verdict.
      expect(card(mountLast(null).panel)).not.toContain("starts in about a minute");
    });

    it("another reviewer sees it starts soon; once started, the router decides what comes next", () => {
      expect(card(mountLast({ settling: true, mine: false }).panel)).toContain(
        "Every reviewer has given a verdict. The next step starts in about a minute.",
      );
      // Started: the accepted card no longer says it is about to.
      const started = card(mountLast({ settling: false, mine: true, started: true }).panel);
      expect(started).not.toContain("starts in about a minute");
      expect(started).toContain("Choosing what starts next…");
      // Once its run has decided, what it decided, never "decides" again (#721 R7-3).
      const decided = card(
        mountLast({ settling: false, mine: true, started: true }, [
          {
            at: new Date().toISOString(),
            eventId: "e1",
            outcome: "started",
            routerName: "feature-router",
            started: [],
            waitingFor: [],
            decision: "Nothing started after this (feature-router decided).",
          },
        ]).panel,
      );
      expect(decided).toContain("Nothing started after this (feature-router decided).");
      expect(decided).not.toContain("decides what comes next");
    });

    it("a change of mind inside the settle minute: never the superseded entry while the router starts (#721 R16 review-2 I1')", () => {
      const at = new Date().toISOString();
      const text = card(
        mountLast({ settling: false, mine: true, started: true }, [
          {
            at,
            eventId: "e2",
            outcome: null,
            routerName: "feature-router",
            started: [],
            waitingFor: [],
            decision: null,
          },
          {
            at,
            eventId: "e1",
            outcome: "superseded",
            routerName: "feature-router",
            started: [],
            waitingFor: [],
            decision: "Not started: Lee's approval took its place.",
          },
        ]).panel,
      );
      expect(text).toContain("Choosing what starts next…");
      expect(text).not.toContain("took its place");
    });

    it("the Routing log shows a settling job as starting soon, and one waiting for verdicts by who it waits for", () => {
      const job = (outcome: string, waitingFor: string[] = []) => ({
        at: new Date().toISOString(),
        eventId: outcome,
        outcome,
        routerName: "feature-router",
        started: [],
        waitingFor,
      });
      const { panel } = mountLast({ settling: true, mine: false }, [
        job("settling"),
        job("awaiting_verdicts", ["Lee"]),
      ]);
      const log = panel.querySelector(".rv-events")!.textContent ?? "";
      expect(log).toContain("The next step starts in about a minute.");
      expect(log).toContain("feature-router waited for Lee.");
    });

    it("routing_log_only_grows: a taken settling job reads Routing…, a replaced one stays with a final line", () => {
      const job = (outcome: string) => ({
        at: new Date().toISOString(),
        eventId: outcome,
        outcome,
        routerName: "feature-router",
        started: [],
        waitingFor: [],
      });
      const { panel } = mountLast({ settling: false, mine: false, started: true }, [
        job("settle_leased"),
        job("superseded"),
      ]);
      const items = [...panel.querySelectorAll(".rv-events li")].map((li) => li.textContent ?? "");
      expect(items).toHaveLength(2);
      expect(items[0]).toContain("Routing…");
      expect(items[1]).toContain("Not started: a later action on this document took its place.");
      expect(items.join(" ")).not.toContain("Not routed.");
      expect(items.join(" ")).not.toContain("starts in about a minute");
    });

    const saveNote = async (lastVerdict: object, expected: string) => {
      const { panel, review } = mountLast({ settling: false, mine: true, started: true });
      const base = payload(2);
      review.mockResolvedValue({
        review: {
          ...base,
          state: "approved",
          reviewers: [
            { ...reviewer("r1", "Ada", "approved", true), note: "late" },
            reviewer("r2", "Lee Reviewer", "approved"),
          ],
          routing: { router: { id: "fr", name: "feature-router" }, jobs: [], lastVerdict },
        },
      });
      const box = panel.querySelector<HTMLTextAreaElement>("textarea")!;
      box.value = "late";
      box.dispatchEvent(new Event("input"));
      [...panel.querySelectorAll("button")].find((b) => b.textContent === "Save note")!.click();
      await vi.waitFor(() => expect(panel.textContent).toContain(expected));
      return panel.textContent ?? "";
    };

    it("a note saved while the run is queued says so; one whose router never started says only Saved", async () => {
      await saveNote(
        { settling: false, mine: true, queued: true },
        "Saved, but too late: the next step already has this verdict as it was. The next stage's owner can send it on.",
      );
      const refused = await saveNote({ settling: false, mine: true }, "Note saved");
      expect(refused).not.toContain("too late");
    });

    it("a note saved after the router started says it did not reach it, who can send it on, and marks it (#721 change 2)", async () => {
      const { panel, ui, review } = mountLast({ settling: false, mine: true, started: true });
      // Before typing, the box says the window has closed (no document written from it yet).
      expect(panel.querySelector<HTMLTextAreaElement>("textarea")!.placeholder).toBe(
        "Too late to reach the next step. A note added now goes to the next stage's owner to send on.",
      );
      const base = payload(2);
      review.mockResolvedValue({
        review: {
          ...base,
          state: "approved",
          reviewers: [
            {
              ...reviewer("r1", "Ada", "approved", true),
              note: "late",
              noteLate: { title: "Critique: gifts", router: null },
            },
            reviewer("r2", "Lee Reviewer", "approved"),
          ],
          writtenFrom: { title: "Critique: gifts", owner: "Dana Owner", agent: "loop-critic" },
          routing: {
            router: { id: "fr", name: "feature-router" },
            jobs: [],
            lastVerdict: { settling: false, mine: true, started: true },
          },
        },
      });
      const box = panel.querySelector<HTMLTextAreaElement>("textarea")!;
      box.value = "late";
      box.dispatchEvent(new Event("input"));
      [...panel.querySelectorAll("button")].find((b) => b.textContent === "Save note")!.click();
      void ui;
      await vi.waitFor(() =>
        expect(panel.textContent).toContain(
          "Saved, but too late for Critique: gifts: the next step had already started. Dana Owner can still send it on from Critique: gifts.",
        ),
      );
      // Beside the note under Reviewers; and the box names the document now.
      expect(panel.querySelector(".rv-note-late")?.textContent).toBe("added after Critique: gifts was started");
      expect(panel.querySelector<HTMLTextAreaElement>("textarea")!.placeholder).toBe(
        "Too late to reach Critique: gifts as it's written. A note added now goes to Dana Owner to send on.",
      );
    });

    it("changing a verdict after the router started says so before the change, and marks it after (#721 recovery 2)", () => {
      const { panel } = mountLast({ settling: false, mine: true, started: true });
      // Ada approved; the router started: the box says a change now is late, before she makes it.
      expect(panel.querySelector(".rv-verdict-late")?.textContent).toBe(
        "Changing your verdict now is too late for the next step: the change is recorded, and the next stage's owner is asked to send it on.",
      );
      // The router never started: no such line.
      expect(mountLast({ settling: true, mine: true }).panel.querySelector(".rv-verdict-late")).toBeNull();
    });
  });

  it("the Routing log says a router that started nothing was waiting for the reviewers still to give a verdict", () => {
    const job = (eventId: string, waitingFor: string[]) => ({
      at: new Date().toISOString(),
      eventId,
      outcome: "started",
      routerName: "feature-router",
      started: [],
      waitingFor,
    });
    mount({
      router: { id: "fr", name: "feature-router" },
      jobs: [job("e2", []), job("e1", ["Sam Reviewer", "Priya Reviewer"])],
    });
    const all = [...document.querySelectorAll(".rv-events")].map((e) => e.textContent).join(" ");
    expect(all).toContain("feature-router waited for Sam Reviewer and Priya Reviewer.");
    expect(all).toContain("feature-router started no agent.");
  });
});

describe("ReviewPanel: a reviewer's comments beside their verdict", () => {
  it("links 'Left N comments on this version' to the Comments panel showing only theirs", () => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    const showCommentsBy = vi.fn();
    new ReviewPanel(
      {
        api: { review: vi.fn() } as unknown as Api,
        banner,
        panel,
        showReviewTab: vi.fn(),
        showChanges: vi.fn(),
        loadLatest: vi.fn(() => Promise.resolve()),
        onLock: vi.fn(),
        onState: vi.fn(),
        showCommentsBy,
      },
      {
        ...payload(2),
        reviewers: [
          { ...payload(2).reviewers[0], name: "Lee", me: false, commentIds: ["a", "b", "c"] },
          { ...payload(2).reviewers[0], id: "r2", name: "Sam", me: false, commentIds: ["d"] },
          { ...payload(2).reviewers[0], id: "r3", name: "Ada", me: false, commentIds: [] },
        ],
      },
      2,
    );
    const links = [...panel.querySelectorAll<HTMLButtonElement>(".rv-reviewers .rv-comments")];
    expect(links.map((l) => l.textContent)).toEqual([
      "Left 3 comments on this version",
      "Left 1 comment on this version",
    ]);
    links[0].click();
    expect(showCommentsBy).toHaveBeenCalledWith({ name: "Lee", commentIds: ["a", "b", "c"], total: 3 });
  });

  it("past the cap: says the exact count, and the panel is told how many of them it holds", () => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    const showCommentsBy = vi.fn();
    new ReviewPanel(
      {
        api: { review: vi.fn() } as unknown as Api,
        banner,
        panel,
        showReviewTab: vi.fn(),
        showChanges: vi.fn(),
        loadLatest: vi.fn(() => Promise.resolve()),
        onLock: vi.fn(),
        onState: vi.fn(),
        showCommentsBy,
      },
      {
        ...payload(2),
        reviewers: [{ ...payload(2).reviewers[0], name: "Lee", me: false, commentIds: ["a", "b"], commentCount: 250 }],
      },
      2,
    );
    const link = panel.querySelector<HTMLButtonElement>(".rv-reviewers .rv-comments")!;
    expect(link.textContent).toBe("Left 250 comments on this version");
    link.click();
    expect(showCommentsBy).toHaveBeenCalledWith({ name: "Lee", commentIds: ["a", "b"], total: 250 });
  });
});

describe("ReviewPanel: what a verdict does (#721 AV)", () => {
  const mount = (over: Partial<ReviewPayload>) => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    new ReviewPanel(
      {
        api: { review: vi.fn() } as unknown as Api,
        banner,
        panel,
        showReviewTab: vi.fn(),
        showChanges: vi.fn(),
        loadLatest: vi.fn(() => Promise.resolve()),
        onLock: vi.fn(),
        onState: vi.fn(),
      },
      { ...payload(2), ...over },
      2,
    );
    return panel;
  };
  const help = (panel: HTMLElement) => panel.querySelector(".rv-verdict .rv-verdict-help")?.textContent ?? null;
  const lines = (panel: HTMLElement) =>
    [...panel.querySelectorAll(".rv-verdict .rv-verdict-help .rv-help-line")].map((l) => l.textContent);

  it("says once, under the buttons, what Approve and Request changes do, one short line each (#721 VX)", () => {
    expect(lines(mount({}))).toEqual([
      "Approve: you're fine with this version.",
      "Request changes: your note goes to the author.",
    ]);
  });

  it("on a routed set document it adds the router's part; Reject's line is said once, by the Reject button", () => {
    const panel = mount({
      routing: { router: { id: "fr", name: "feature-router" }, jobs: [] },
      can: { ...payload(2).can, reject: true },
    });
    expect(lines(panel)).toEqual([
      "Approve: you're fine with this version.",
      "Request changes: your note goes to the author and on to the next step.",
      "When every reviewer has given a verdict, the next step is chosen. A request for changes sends this back for a new version.",
    ]);
    const options = [...panel.querySelectorAll(".rv-section")].find(
      (s) => s.querySelector("h4")?.textContent === "Options" || s.querySelector("h4")?.textContent === "Plan",
    )!;
    expect(options.textContent).toContain("Reject: takes this document out of its set");
    expect(panel.textContent?.split("Reject: takes this document out of its set")).toHaveLength(2);
  });

  it("is not repeated once the viewer's verdict is in", () => {
    const given = payload(2);
    const panel = mount({
      reviewers: [{ ...given.reviewers[0], verdict: "approved", versionNumber: 2 }],
      progress: { approved: 1, total: 1 },
      state: "approved",
    });
    expect(help(panel)).toBeNull();
  });
});

describe("ReviewPanel: a draft whose set has moved on (#721 AA)", () => {
  it("reads Part of <title>, and offers no Finish and hand in the card or the top bar", () => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    new ReviewPanel(
      {
        api: { review: vi.fn() } as unknown as Api,
        banner,
        panel,
        showReviewTab: vi.fn(),
        showChanges: vi.fn(),
        loadLatest: vi.fn(() => Promise.resolve()),
        onLock: vi.fn(),
        onState: vi.fn(),
      },
      {
        ...payload(1),
        state: "draft",
        reviewers: [],
        partOf: "Directions overview",
        // Another alternative of its group is still open: its finish would not route.
        routing: { router: { id: "fr", name: "feature-router" }, jobs: [], finishRoutes: false },
        can: { ...payload(1).can, submit: true, review: false },
      },
      1,
    );
    expect(banner.textContent).toContain("Part of Directions overview");
    expect(banner.querySelector(".rb-finish")).toBeNull();
    const card = panel.querySelector(".rv-card")!.textContent ?? "";
    expect(card).toContain("Part of Directions overview. Nothing is being worked on it now.");
    expect(panel.textContent).not.toContain("Finish and hand");
  });

  it("keeps Finish and hand in a routed group when finishing it would route (its group's last open alternative)", () => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    new ReviewPanel(
      {
        api: { review: vi.fn() } as unknown as Api,
        banner,
        panel,
        showReviewTab: vi.fn(),
        showChanges: vi.fn(),
        loadLatest: vi.fn(() => Promise.resolve()),
        onLock: vi.fn(),
        onState: vi.fn(),
      },
      {
        ...payload(1),
        state: "draft",
        reviewers: [],
        partOf: "Directions overview",
        routing: { router: { id: "fr", name: "feature-router" }, jobs: [], finishRoutes: true },
        can: { ...payload(1).can, submit: true, review: false, finish: true },
      },
      1,
    );
    const card = panel.querySelector(".rv-card")!.textContent ?? "";
    expect(card).toContain("Part of Directions overview. Nothing is being worked on it now.");
    expect(card).toContain("Finish and send on");
  });

  it("while a sibling's review round is open (partOfRound), offers no Finish and hand, Start review or Mark finished (#721 E2)", () => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    new ReviewPanel(
      {
        api: { review: vi.fn() } as unknown as Api,
        banner,
        panel,
        showReviewTab: vi.fn(),
        showChanges: vi.fn(),
        loadLatest: vi.fn(() => Promise.resolve()),
        onLock: vi.fn(),
        onState: vi.fn(),
      },
      {
        ...payload(1),
        state: "draft",
        reviewers: [],
        partOf: "Directions overview",
        partOfRound: true,
        // Finishing would route (no group), but the overview is still being reviewed.
        routing: { router: { id: "fr", name: "feature-router" }, jobs: [], finishRoutes: true },
        can: { ...payload(1).can, submit: true, review: false, finish: true },
      },
      1,
    );
    expect(banner.querySelector(".rb-finish")).toBeNull();
    const card = panel.querySelector(".rv-card")!.textContent ?? "";
    expect(card).toContain("Part of Directions overview. Nothing is being worked on it now.");
    expect(panel.textContent).not.toContain("Finish and hand");
    // Reviewed through the document in review: neither Mark finished nor Start review (#721 E2).
    expect([...panel.querySelectorAll("button")].some((b) => b.textContent?.includes("Mark finished"))).toBe(false);
    expect([...panel.querySelectorAll("button")].some((b) => b.textContent?.includes("Start review"))).toBe(false);
  });
});

describe("the header's role words (#721 CO)", () => {
  it("a requested reviewer with comment access reads Reviewer; others Comment only or Read only", async () => {
    const { viewerRoleText } = await import("./review-model.js");
    const p = payload(2);
    expect(viewerRoleText({ comment: true }, p)).toBe("Reviewer");
    expect(viewerRoleText({ comment: true }, { ...p, reviewers: [{ ...p.reviewers[0], me: false }] })).toBe(
      "Comment only",
    );
    // Not reviewable (a draft): no verdict to give.
    expect(viewerRoleText({ comment: true }, { ...p, state: "draft" })).toBe("Comment only");
    expect(viewerRoleText({ comment: false }, p)).toBe("Read only");
  });
});

describe("ReviewPanel: every explanation folds behind its own ⓘ (#721 R16 3.7)", () => {
  const mountPanel = (over: Partial<ReviewPayload>) => {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    const base = payload(2);
    const host: ReviewHost = {
      api: { review: vi.fn() } as unknown as Api,
      banner,
      panel,
      showReviewTab: vi.fn(),
      showChanges: vi.fn(),
      loadLatest: vi.fn(() => Promise.resolve()),
      onLock: vi.fn(),
      onState: vi.fn(),
    };
    const p = new ReviewPanel(host, { ...base, can: { ...base.can, review: false }, ...over }, 2);
    return { panel, p, base: { ...base, can: { ...base.can, review: false }, ...over } };
  };
  const owner = {
    state: "in_review" as const,
    set: { id: "s1", gate: false, gateKind: null, gateTier: null },
    routing: { router: { id: "fr", name: "feature-router" }, jobs: [] },
    can: {
      ...payload(2).can,
      review: false,
      submit: true,
      replace: true,
      force: true,
      archive: true,
      reject: true,
      reopen: false,
      gate: true,
    },
  };
  const shown = (el: Element) =>
    [...el.querySelectorAll<HTMLElement>(".rv-explain, .rv-help-line")]
      .filter((l) => !l.hidden)
      .map((l) => l.textContent);
  /** Each button with an explanation: its label, and the line its own ⓘ (right after it) opens. */
  const pairs = (el: Element) =>
    [...el.querySelectorAll<HTMLButtonElement>("button.rv-explain-toggle")].map((t) => [
      t.previousElementSibling?.textContent?.trim(),
      t
        .getAttribute("aria-controls")!
        .split(" ")
        .map((id) => el.querySelector(`#${id}`)?.textContent),
    ]);

  it("starts with every line folded, weighty ones too; each button has its own ⓘ; no group ⓘ", () => {
    foldAllExplanations();
    const { panel } = mountPanel(owner);
    expect(shown(panel)).toEqual([]);
    expect(pairs(panel)).toEqual([
      ["Reject", [REJECT_MEANING_TEXT]],
      ["Edit reviewers", [`Edit reviewers: ${EDIT_REVIEWERS_EXPLAIN_TEXT}`]],
      ["Mark replaced by…", [`Mark replaced by: ${MARK_REPLACED_EXPLAIN_TEXT}`]],
      ["Force approve", [forceExplainText(true)]],
      ["Archive", [ARCHIVE_EXPLAIN]],
      ["Make this set a gate", [GATE_MAKE_EXPLAIN]],
    ]);
    for (const t of panel.querySelectorAll("button.rv-explain-toggle")) {
      expect(t.getAttribute("aria-expanded")).toBe("false");
      expect(t.getAttribute("aria-label")).toMatch(/^What .+ does?$/);
    }
    // The group ⓘ beside Owner actions is gone.
    expect(panel.querySelector(".rv-owner-head button")).toBeNull();
    expect(panel.querySelector('button[data-explain="owner"]')).toBeNull();
  });

  it("an ⓘ opens only its own line, in place; it stays open across a redraw and the next page (this browser)", () => {
    foldAllExplanations();
    const { panel, p, base } = mountPanel(owner);
    const force = [...panel.querySelectorAll<HTMLButtonElement>("button.rv-explain-toggle")].find(
      (t) => t.previousElementSibling?.textContent?.trim() === "Force approve",
    )!;
    force.click();
    expect(force.getAttribute("aria-expanded")).toBe("true");
    expect(shown(panel)).toEqual([forceExplainText(true)]);
    p.apply({ ...base });
    expect(shown(panel)).toEqual([forceExplainText(true)]);
    expect(shown(mountPanel(owner).panel)).toEqual([forceExplainText(true)]);
    expect(localStorage.getItem("wardby.explain.force approve:v2")).toBe("open");
    foldAllExplanations();
    // Round 14's v1 choice (a group folded) is not read: still every line folded.
    localStorage.setItem("wardby.explain.owner:v1", "folded");
    expect(shown(mountPanel(owner).panel)).toEqual([]);
    localStorage.clear();
  });

  it("storage that fails still folds every line, and an ⓘ still opens its line in this view", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { panel } = mountPanel(owner);
    expect(shown(panel)).toEqual([]);
    panel.querySelector<HTMLButtonElement>("button.rv-explain-toggle")!.click();
    expect(shown(panel)).toEqual([REJECT_MEANING_TEXT]);
    get.mockRestore();
    set.mockRestore();
  });

  it("the verdict row keeps one ⓘ, after its buttons, which folds every verdict line, the router's too", () => {
    foldAllExplanations();
    const reviewer = { ...payload(2).can, review: true };
    const { panel } = mountPanel({
      can: reviewer,
      routing: { router: { id: "fr", name: "feature-router" }, jobs: [] },
    });
    const toggle = panel.querySelector<HTMLButtonElement>(".rv-verdict button.rv-explain-toggle")!;
    expect(toggle.getAttribute("aria-label")).toBe("What the verdict buttons do");
    const lines = () => [...panel.querySelectorAll<HTMLElement>(".rv-verdict-help .rv-help-line")];
    expect(lines()).toHaveLength(3);
    expect(lines().every((l) => l.hidden)).toBe(true);
    toggle.click();
    expect(lines().every((l) => !l.hidden)).toBe(true);
    expect(lines()[0].textContent).toBe(APPROVE_MEANING_TEXT);
  });

  it("weighty steps open with their warning, so a folded line hides nothing at the moment of choice", () => {
    foldAllExplanations();
    const { panel } = mountPanel(owner);
    const open = (label: string) =>
      [...panel.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label)!.click();
    open("Force approve");
    expect(panel.querySelector(".rv-form p")?.textContent).toBe(forceExplainText(true));
    const reopen = mountPanel({ ...owner, state: "approved", can: { ...owner.can, reopen: true } }).panel;
    [...reopen.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.textContent?.trim() === "Reopen for review")!
      .click();
    expect(reopen.querySelector(".rv-form p")?.textContent).toBe("Reopening does this:");
    const reject = mountPanel(owner).panel;
    [...reject.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Reject")!.click();
    expect(reject.querySelector(".rv-form p")?.textContent).toMatch(/^This takes the /);
  });
});
