// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { ApiError, errorMessage, type Api, type ReviewPayload } from "./api.js";
import { ReviewPanel, type ReviewHost } from "./review-ui.js";
import { documentListWords } from "../../core/states/words.js";

const payload = (currentVersion: number): ReviewPayload => ({
  state: "in_review",
  headline: `In review · v${currentVersion} · 0 of 1 approved`,
  stateWords: "In review",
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
  const readOnlySlot = document.createElement("div");
  document.body.append(banner, panel, readOnlySlot);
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
    readOnlySlot,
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
      [true, "approved", false],
      [true, "archived", false],
      [false, "in_review", false],
    ]);
  });

  it("read only locks the page like the review lock: on, off, and a rewording when both apply", () => {
    const { host } = setup(null);
    const panel = new ReviewPanel(host, payload(2), 2);
    expect(panel.locked).toBe(false);
    vi.mocked(host.onLock).mockClear();
    panel.apply({ ...payload(2), readOnly: true });
    expect(panel.locked).toBe(true);
    panel.apply({ ...payload(2), readOnly: true });
    panel.apply({ ...payload(2), readOnly: true, state: "approved" });
    panel.apply({ ...payload(2), readOnly: false, state: "approved" });
    panel.apply({ ...payload(2), readOnly: false });
    expect(vi.mocked(host.onLock).mock.calls).toEqual([
      [true, "in_review", true],
      [true, "approved", true],
      [true, "approved", false],
      [false, "in_review", false],
    ]);
  });

  it("offers the Read only switch to a writer only, and a click sends the read_only action", async () => {
    const { host } = setup(null);
    const review = vi.mocked(host.api.review);
    review.mockResolvedValue({
      review: { ...payload(2), readOnly: true, can: { ...payload(2).can, setReadOnly: true } },
    });
    const panel = new ReviewPanel(host, { ...payload(2), can: { ...payload(2).can, setReadOnly: true } }, 2);
    // In the editing row's slot, not the review status.
    expect(host.banner.querySelector("button.rb-readonly")).toBeNull();
    const slot = host.readOnlySlot!;
    const toggle = slot.querySelector<HTMLButtonElement>("button.rb-readonly")!;
    expect(toggle.getAttribute("role")).toBe("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    // One switch: the Review tab has no second copy. What it does is the switch's own description, read with it.
    expect(host.panel.querySelector(".rb-readonly")).toBeNull();
    const described = () => document.getElementById(toggle.getAttribute("aria-describedby") ?? "")?.textContent;
    expect(described()).toBe("When on, people can't type on this page; comments, review and agents still work.");
    // A keyboard toggle keeps focus on the same switch (updated in place, never disabled).
    toggle.focus();
    toggle.click();
    await vi.waitFor(() => expect(panel.locked).toBe(true));
    expect(review).toHaveBeenCalledWith({ action: "read_only", readOnly: true });
    expect(slot.querySelector("button.rb-readonly")).toBe(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(toggle);
    expect(described()).toBe("On: nobody can type on this page. Comments, review and agents still work.");
    expect(host.panel.querySelector(".rb-readonly")).toBeNull();
    new ReviewPanel(host, payload(2), 2);
    expect(slot.hidden).toBe(true);
    expect(slot.querySelector("button.rb-readonly")).toBeNull();
  });
});

describe("ReviewPanel: the verdicts offered", () => {
  const buttons = (el: HTMLElement) => [...el.querySelectorAll(".rv-verdict button")].map((b) => b.textContent);
  const mine = (verdict: "approved" | "changes_requested"): ReviewPayload["reviewers"] => [
    { ...payload(2).reviewers[0], verdict, versionNumber: 2, current: true },
  ];

  it("once approved: only Request changes on vN, with what the viewer gave", () => {
    const { host, panel } = setup(null);
    new ReviewPanel(host, { ...payload(2), state: "approved", reviewers: mine("approved") }, 2);
    expect(buttons(panel)).toEqual(["Request changes on v2…"]);
    expect(panel.querySelector(".rv-verdict")?.textContent).toContain("You approved v2");
  });

  it("in review: hides the verdict the viewer already gave on this version", () => {
    const { host, panel } = setup(null);
    const p = new ReviewPanel(host, { ...payload(2), reviewers: mine("approved") }, 2);
    expect(buttons(panel)).toEqual(["Request changes on v2…"]);
    p.apply({ ...payload(2), state: "changes_requested", reviewers: mine("changes_requested") });
    expect(buttons(panel)).toEqual(["Approve v2"]);
    expect(panel.querySelector(".rv-verdict")?.textContent).toContain("You requested changes on v2");
  });
});

describe("ReviewPanel: Request changes asks for the reason first", () => {
  const verdictButton = (el: HTMLElement, label: string) =>
    [...el.querySelectorAll<HTMLButtonElement>(".rv-verdict button")].find((b) => b.textContent === label)!;
  const form = (el: HTMLElement) => el.querySelector<HTMLElement>(".rv-form[aria-label='Request changes on v2']");

  it("opens a form whose Request changes stays off until a reason is typed; Cancel closes it and sends nothing", async () => {
    const { host, panel } = setup(null);
    const review = vi.mocked(host.api.review);
    review.mockResolvedValue({ review: { ...payload(2), state: "changes_requested" } });
    const p = new ReviewPanel(host, payload(2), 2);
    verdictButton(panel, "Request changes on v2…").click();
    expect(review).not.toHaveBeenCalled();
    const f = form(panel)!;
    expect(f.querySelector("h3")?.textContent).toBe("Request changes on v2");
    expect(f.textContent).toContain("Say what needs to change. The writer gets it with your comments.");
    const reason = f.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(reason.getAttribute("aria-label")).toBe("What needs to change (required)");
    expect(document.activeElement).toBe(reason);
    const send = [...f.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Request changes")!;
    expect(send.disabled).toBe(true);
    reason.value = "   ";
    reason.dispatchEvent(new Event("input"));
    expect(send.disabled).toBe(true);
    [...f.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Cancel")!.click();
    expect(form(panel)).toBeNull();
    expect(review).not.toHaveBeenCalled();

    verdictButton(panel, "Request changes on v2…").click();
    const again = form(panel)!.querySelector<HTMLTextAreaElement>("textarea")!;
    again.value = "Say where card details are kept.";
    again.dispatchEvent(new Event("input"));
    [...form(panel)!.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.textContent === "Request changes")!
      .click();
    await vi.waitFor(() =>
      expect(review).toHaveBeenCalledWith({
        action: "verdict",
        verdict: "request_changes",
        versionNumber: 2,
        note: "Say where card details are kept.",
      }),
    );
    await vi.waitFor(() => expect(form(panel)).toBeNull());
    expect(p).toBeTruthy();
  });

  it("a note already typed in the verdict box starts the reason", () => {
    const { host, panel } = setup(null);
    new ReviewPanel(host, payload(2), 2);
    const note = panel.querySelector<HTMLTextAreaElement>(".rv-verdict textarea")!;
    note.value = "Too vague on refunds.";
    note.dispatchEvent(new Event("input"));
    verdictButton(panel, "Request changes on v2…").click();
    expect(form(panel)!.querySelector("textarea")!.value).toBe("Too vague on refunds.");
    const send = [...form(panel)!.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Request changes",
    )!;
    expect(send.disabled).toBe(false);
  });

  it("Change my verdict to request changes asks for the reason too", () => {
    const { host, panel } = setup(null);
    new ReviewPanel(
      host,
      {
        ...payload(2),
        reviewers: [{ ...payload(2).reviewers[0], verdict: "approved", versionNumber: 2, current: true }],
        stage: { ...(payload(2).stage ?? {}), actions: ["change_my_verdict"] } as ReviewPayload["stage"],
      },
      2,
    );
    const change = verdictButton(panel, "Change my verdict");
    expect(change.title).toBe("Change my verdict: request changes on v2…");
    change.click();
    expect(form(panel)).not.toBeNull();
    expect(host.api.review).not.toHaveBeenCalled();
  });
});

describe("ReviewPanel: the next step waits on the viewer", () => {
  const approvedByMe = (waitingOnMe: boolean | undefined): ReviewPayload => ({
    ...payload(2),
    progress: { approved: 1, total: 2 },
    reviewers: [
      { ...payload(2).reviewers[0], verdict: "approved", versionNumber: 2, current: true },
      { ...payload(2).reviewers[0], id: "r2", name: "Lee", me: false },
    ],
    inSet: true,
    stage: {
      of: "stage",
      label: "Directions",
      state: "in_review",
      headline: "In review · 1 of 2 approved · waiting for Lee",
      line: null,
      facts: { done: false, holder: ["Lee"], working: false },
      ...(waitingOnMe === undefined ? {} : { waitingOnMe }),
      actions: ["change_my_verdict"],
    },
  });
  const card = (panel: HTMLElement) => panel.querySelector<HTMLElement>(".rv-card")!;

  it("a reviewer who approved sees who it waits for, their verdict and Change my verdict, not Give your review", () => {
    for (const waiting of [false, undefined]) {
      const { host, panel } = setup(null);
      new ReviewPanel(host, approvedByMe(waiting), 2);
      expect(card(panel).querySelector("h3")?.textContent).toBe("Waiting");
      expect(card(panel).textContent).toContain("waiting for Lee");
      expect(card(panel).textContent).not.toContain("Give your review");
      expect(card(panel).querySelector(".rv-mine")?.textContent).toBe("You approved v2");
      const buttons = [...card(panel).querySelectorAll<HTMLButtonElement>(".rv-verdict button")];
      expect(buttons.map((b) => b.textContent)).toEqual(["Change my verdict"]);
      expect(buttons[0].classList.contains("primary")).toBe(false);
    }
  });

  it("asks for the next step while the server says it waits on the viewer", () => {
    const { host, panel } = setup(null);
    new ReviewPanel(host, { ...payload(2), stage: { ...approvedByMe(true).stage!, actions: ["approve"] } }, 2);
    expect(card(panel).querySelector("h3")?.textContent).toBe("Your next step");
    expect(card(panel).textContent).toContain("Give your review.");
  });
});

describe("ReviewPanel: the version the page shows", () => {
  const buttons = (el: HTMLElement) => [...el.querySelectorAll(".rv-verdict button")].map((b) => b.textContent);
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
    expect(buttons(panel)).toEqual(["Approve v2", "Request changes on v2…", "Show changes since v1"]);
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
    expect(buttons(panel)).toEqual(["Approve v2", "Request changes on v2…"]);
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

  it("Reopen is a confirm step: one click reopens nothing", async () => {
    const { host, panel } = setup(null);
    new ReviewPanel(host, { ...payload(2), state: "approved", can: { ...can, reopen: true } }, 2);
    [...panel.querySelectorAll("button")].find((b) => b.textContent === "Reopen for review")!.click();
    expect(host.api.review).not.toHaveBeenCalled();
    expect(panel.querySelector("h3")?.textContent).toBe("Reopen for review");
    expect(panel.textContent).toContain("This starts v3, a copy of v2");
    expect(buttons(panel)).toEqual(["Reopen", "Cancel"]);
    [...panel.querySelectorAll("button")].find((b) => b.textContent === "Reopen")!.click();
    await vi.waitFor(() => expect(host.api.review).toHaveBeenCalledWith({ action: "reopen" }));
  });

  it("a document its project's stage keeps shows Archive disabled with the reason; a click archives nothing", () => {
    const { host, panel } = setup(null);
    const reason = "Archive is blocked for the stage's current document.";
    new ReviewPanel(
      host,
      { ...payload(2), can: { ...can, archive: false, archiveBlocked: { rule: "current", reason } } },
      2,
    );
    const archive = [...panel.querySelectorAll("button")].find((b) => b.textContent === "Archive")!;
    expect(archive.disabled).toBe(true);
    const note = panel.querySelector(`#${archive.getAttribute("aria-describedby")}`);
    expect(note?.textContent).toBe(reason);
    archive.click();
    expect(host.api.review).not.toHaveBeenCalled();
  });

  it("an archivable document shows Archive enabled and no reason", () => {
    const { host, panel } = setup(null);
    new ReviewPanel(host, { ...payload(2), can: { ...can, archive: true, archiveBlocked: null } }, 2);
    const archive = [...panel.querySelectorAll("button")].find((b) => b.textContent === "Archive")!;
    expect(archive.disabled).toBe(false);
    expect(panel.querySelector("#rv-archive-blocked")).toBeNull();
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
    [...panel.querySelectorAll<HTMLButtonElement>(".rv-actions button")].find((b) => b.textContent === label);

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
    expect(panel.textContent).toContain("Rejected: it is not part of the plan");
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
    stateWords: documentListWords({ reviewState, version: 1 }),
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
      [true, "option-b-cards/ · In review"],
      [true, "option-c-lanes/ · Approved"],
      [false, "screens/ · In reviewstays in the plan"],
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
    stateWords: documentListWords({ reviewState, version: 1 }),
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
    await vi.waitFor(() => expect(panel.textContent).toContain("You chose go. Rejected: no-go and maybe."));
    expect(panel.textContent).not.toContain("ready to build");
  });

  it("says a rejected option is out of the set, with no builder", () => {
    const { panel } = mount({ ...payload(1), state: "rejected", can: can({}) }, [opt("a", "go", "rejected", true)]);
    expect(panel.textContent).toContain("Out of the set");
    expect(panel.textContent).toContain("no longer one of the set's options");
    expect(panel.textContent).not.toContain("builder");
  });
});

describe("ReviewPanel: choosing on a project's options stage", () => {
  const can = (over: Partial<ReviewPayload["can"]>): ReviewPayload["can"] => ({
    submit: false,
    review: false,
    force: false,
    reopen: false,
    archive: false,
    unarchive: false,
    ...over,
  });
  const stage = (state: string, of: "stage" | "document", actions: string[]) => ({
    of,
    label: "Directions",
    state,
    headline: state === "option" ? "Option · not chosen yet" : "Choosing · pick one of 2 directions",
    line: null,
    facts: { done: false, holder: [], working: false },
    actions,
  });
  const doc = (id: string, title: string, option: string | undefined, reviewState: string, current = false) => ({
    id,
    title,
    kind: "document" as const,
    reviewState,
    stateWords: option ? "Option · not chosen yet" : "Approved",
    path: option ?? "overview",
    ...(option ? { option } : {}),
    removed: false,
    current,
    versionNumber: 1,
    pagePath: `/d/${id}`,
  });
  function mount(review: ReviewPayload, documents: ReturnType<typeof doc>[]) {
    document.body.replaceChildren();
    const banner = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(banner, panel);
    const reviewCall = vi.fn((_body: unknown) => Promise.resolve({ review }));
    const reviewOf = vi.fn((_id: string, _body: unknown) => Promise.resolve({ review }));
    const host: ReviewHost = {
      api: { review: reviewCall, reviewOf } as unknown as Api,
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
    return { panel, reviewCall, reviewOf, rp, host };
  }
  const button = (panel: HTMLElement, label: string) =>
    [...panel.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
  const docs = [
    doc("ov", "Directions overview", undefined, "approved"),
    doc("a", "Direction A", "direction-a", "draft"),
    doc("b", "Direction B", "direction-b", "draft"),
  ];

  const overlayButton = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>(".overlay.choose button")].find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent) === label,
    );

  it("an option's page: Choose this option asks first, then chooses it; nothing is rejected", async () => {
    const pageDocs = docs.map((d) => ({ ...d, current: d.id === "a" }));
    const review: ReviewPayload = {
      ...payload(1),
      state: "draft",
      reviewers: [],
      inSet: true,
      stage: stage("option", "document", ["choose_this_option"]),
      can: can({ choose: true }),
    };
    const { panel, reviewCall, host } = mount(review, pageDocs);
    button(panel, "Choose this option")!.click();
    const dialog = document.querySelector(".overlay.choose .cmp-confirm");
    expect(dialog?.querySelector("h3")?.textContent).toBe("Choose Direction A?");
    expect(dialog?.textContent).toContain("Direction B stay in the set and read Not chosen. Nothing is rejected.");
    overlayButton("Choose Direction A")!.click();
    await vi.waitFor(() => expect(reviewCall).toHaveBeenCalled());
    expect(reviewCall.mock.calls[0][0]).toEqual({ action: "choose", versionNumber: 1, reject: [] });
    await vi.waitFor(() => expect(document.querySelector(".overlay.choose")).toBeNull());
    // The page reloads, so the set bar shows the choice too (Chosen, Not chosen), not only the Review tab.
    expect(host.loadLatest).toHaveBeenCalledTimes(1);
  });

  it("an option that is not chosen says so and offers no review: its card is the stage's own words", () => {
    const pageDocs = docs.map((d) => ({ ...d, current: d.id === "a" }));
    const review: ReviewPayload = {
      ...payload(1),
      state: "draft",
      reviewers: [],
      inSet: true,
      stage: { ...stage("not_chosen", "document", []), headline: "Not chosen", line: "direction-b was picked" },
      can: can({ submit: false }),
    };
    const { panel } = mount(review, pageDocs);
    const next = panel.querySelector<HTMLElement>(".rv-card")!;
    expect(next.querySelector("h3")?.textContent).toBe("Not chosen");
    expect(next.textContent).toContain("direction-b was picked");
    expect(panel.textContent).not.toContain("Not in review yet");
    expect(panel.textContent).not.toContain("hasn't asked for reviews");
    expect(button(panel, "Start review")).toBeUndefined();
    // The card holds the option's words: they are not repeated under it.
    expect(panel.textContent.split("direction-b was picked")).toHaveLength(2);
  });

  it("the overview: Choose an option opens the compare page, and the pick is posted to that option with its note", async () => {
    const pageDocs = docs.map((d) => ({ ...d, current: d.id === "ov" }));
    const review: ReviewPayload = {
      ...payload(1),
      state: "approved",
      inSet: true,
      stage: stage("choosing", "stage", ["choose_option", "ask_for_new_options", "stop"]),
      can: can({ choose: true, reject: true }),
    };
    const board = { by: "w", openComments: 0, excerpt: null, board: { name: "Home", width: 1280 } };
    const designDocs = pageDocs.map((d) => (d.id === "b" ? { ...d, kind: "design" as const, card: board } : d));
    const { panel, reviewOf, rp } = mount(review, designDocs as typeof pageDocs);
    expect(panel.textContent).not.toContain("Nothing to do here.");
    expect(rp.startChoose()).toBe(true);
    const page = document.querySelector<HTMLElement>(".overlay.choose")!;
    expect(page.textContent).toContain("Choosing · pick one of 2 directions");
    expect([...page.querySelectorAll(".cmp-card h3")].map((h) => h.textContent)).toEqual([
      "Direction A",
      "Direction B",
    ]);
    // A design option's card frames its first board from that option's own preview URL.
    expect(page.querySelector(".cmp-card[aria-label='Direction B'] iframe")?.getAttribute("src")).toBe(
      "/d/api/b/board-preview",
    );
    // A live refresh redraws the panel; the compare page stays open.
    rp.apply(review);
    overlayButton("Choose Direction B…")!.click();
    const note = page.querySelector<HTMLTextAreaElement>(".cmp-confirm textarea")!;
    note.value = "B reads best.";
    note.dispatchEvent(new Event("input"));
    overlayButton("Choose Direction B")!.click();
    await vi.waitFor(() => expect(reviewOf).toHaveBeenCalled());
    expect(reviewOf.mock.calls[0]).toEqual([
      "b",
      { action: "choose", versionNumber: 1, reject: [], note: "B reads best." },
    ]);
    await vi.waitFor(() => expect(panel.textContent).toContain("You chose Direction B."));
    expect(document.querySelector(".overlay.choose")).toBeNull();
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

describe("ReviewPanel: the Review tab's order", () => {
  const person = (id: string, verdict: "none" | "approved" | "changes_requested", current = true) => ({
    id,
    kind: "member" as const,
    name: id,
    verdict,
    versionNumber: verdict === "none" ? null : 2,
    note: null,
    current,
    me: false,
  });
  const sectionOrder = (panel: HTMLElement) =>
    [...panel.children].map((el) =>
      el.classList.contains("rv-card")
        ? "card"
        : el.tagName === "H3" || el.tagName === "H4"
          ? el.textContent
          : el.classList.contains("rv-section")
            ? el.querySelector("h4")?.textContent
            : null,
    );

  it("puts the next-step card first, then Reviewers, History, Routing and the owner actions", () => {
    localStorage.clear();
    const { host, panel } = setup(null);
    new ReviewPanel(
      host,
      {
        ...payload(2),
        events: [
          {
            id: "e1",
            kind: "submitted",
            actorName: "Ada",
            fromState: "draft",
            toState: "in_review",
            versionNumber: 2,
            note: null,
            createdAt: new Date().toISOString(),
          },
        ],
        stage: {
          of: "stage",
          label: "Plan",
          state: "in_review",
          headline: "In review · 0 of 1 approved",
          line: "Waiting for Ada",
          facts: { done: false, holder: ["Ada"], working: false },
          actions: ["approve", "request_changes"],
          project: { id: "p", state: "open", actions: ["park", "stop", "mark_done"], parkedUntil: null },
        },
      },
      2,
    );
    expect(sectionOrder(panel).filter(Boolean)).toEqual(["card", "Reviewers", "History", "Routing", "Owner actions"]);
    // The card has one filled button.
    expect([...panel.querySelectorAll(".rv-card button.primary")].map((b) => b.textContent)).toEqual(["Approve v2"]);
    // Everyday, then weighty: Stop is the tonal red one; every one has its icon beside its words.
    const owner = panel.querySelector(".rv-owner")!;
    expect([...owner.querySelectorAll(".rv-everyday button")].map((b) => b.textContent)).toEqual(["Park…"]);
    expect([...owner.querySelectorAll(".rv-weighty button")].map((b) => b.textContent)).toEqual([
      "Stop…",
      "Mark project done…",
    ]);
    expect(owner.querySelector(".rv-weighty button.danger")?.textContent).toBe("Stop…");
    expect([...owner.querySelectorAll("button")].every((b) => b.querySelector("svg") !== null)).toBe(true);
  });

  it("lists who owes a verdict first, five at a time, then all on Show all", () => {
    const { host, panel } = setup(null);
    const reviewers = [
      person("Done1", "approved"),
      person("Done2", "approved"),
      person("Owes1", "none"),
      person("Old", "approved", false),
      person("Done3", "approved"),
      person("Owes2", "none"),
      person("Done4", "approved"),
    ];
    new ReviewPanel(host, { ...payload(2), reviewers, progress: { approved: 4, total: 7 } }, 2);
    const names = () => [...panel.querySelectorAll(".rv-reviewers .rv-name")].map((n) => n.textContent);
    expect(names()).toEqual(["Owes1", "Old", "Owes2", "Done1", "Done2"]);
    const all = [...panel.querySelectorAll("button")].find((b) => b.textContent === "Show all 7")!;
    all.click();
    expect(names()).toEqual(["Owes1", "Old", "Owes2", "Done1", "Done2", "Done3", "Done4"]);
    expect([...panel.querySelectorAll("button")].some((b) => b.textContent?.startsWith("Show all"))).toBe(false);
    expect(document.activeElement).toBe(panel.querySelector(".rv-reviewers"));
  });

  it("folds what each verdict does behind ⓘ, remembered in this browser", () => {
    localStorage.clear();
    const first = setup(null);
    new ReviewPanel(first.host, payload(2), 2);
    const fold = first.panel.querySelector<HTMLDetailsElement>(".rv-card details.rv-explain")!;
    expect(fold.querySelector("summary")?.textContent).toBe("ⓘ What each does");
    expect(fold.open).toBe(false);
    expect(fold.textContent).toContain("Approve v2 records your approval");
    expect(fold.textContent).toContain("With no router, a verdict starts nothing on its own.");
    fold.open = true;
    fold.dispatchEvent(new Event("toggle"));
    expect(localStorage.getItem("wardby.explain.verdict")).toBe("1");
    const again = setup(null);
    new ReviewPanel(again.host, payload(2), 2);
    expect(again.panel.querySelector<HTMLDetailsElement>(".rv-card details.rv-explain")?.open).toBe(true);
    localStorage.clear();
  });
});
