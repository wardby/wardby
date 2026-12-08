// @vitest-environment jsdom
import { REOPEN_PROJECT_TEXT, WORK_STATE_OPEN_TEXT, workStateControlText } from "../../core/work/work-state-wording.js";
import { describe, expect, it, vi } from "vitest";
import { agentAcceptedText, CHANGES_REQUESTED_TEXT } from "../../core/documents/review-state.js";
import { icon } from "./icons.js";
import { docFeatureName, docLinkText, LINK_TEXT_CHARS, shortLinkText } from "../../core/work/stage-title.js";
import { ApiError, workErrorMessage, type ProjectRowView, type WorkApi, type WorkRowView } from "./work-api.js";
import {
  archiveConfirmText,
  currentRefresh,
  settleStatuses,
  startRefresh,
  keepFocus,
  docBadgeText,
  doneText,
  reasonOk,
  renderProjectRow,
  renderRow,
  rowClass,
  rowAgeText,
  waitingAgeText,
  workStateText,
  safeHttpUrl,
  trackerLink,
  trackerName,
  type RowContext,
  type WorkNav,
} from "./work-rows.js";

const nav: WorkNav = { go: () => undefined, refresh: () => undefined, now: () => Date.parse("2026-11-29T12:00:00Z") };

const row = (over: Partial<WorkRowView> = {}): WorkRowView => ({
  id: "s1",
  kind: "set",
  title: "Stories",
  issue: { provider: "jira", key: "PROJ-1", title: "Lead", url: null, workItemId: "w1" },
  agentId: "a1",
  agentName: "pm-stories",
  repository: null,
  state: {
    summary: "Draft",
    tone: "draft",
    done: false,
    archived: false,
    progress: { approved: 0, total: 1 },
    closed: 0,
    superCounts: { working: 1, waiting: 0, closed: 0, archived: 0 },
  },
  waitingOn: "",
  updatedAt: "2026-11-29T11:00:00Z",
  approvedAt: null,
  documents: [],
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

describe("tracker links", () => {
  it("links only http: and https: URLs, never javascript:, data: or relative ones", () => {
    expect(safeHttpUrl("https://acme.atlassian.net/browse/PROJ-1")).toBe("https://acme.atlassian.net/browse/PROJ-1");
    expect(safeHttpUrl("http://jira.local/browse/X-1")).toBe("http://jira.local/browse/X-1");
    for (const bad of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      " javascript:alert(1)",
      "data:text/html,x",
      "/d/x",
      "",
      null,
    ])
      expect(safeHttpUrl(bad)).toBeNull();
  });

  it("draws Open in Jira ↗ / Open in GitHub ↗, and nothing for a javascript: URL", () => {
    const jira = trackerLink({ provider: "jira", url: "https://acme.atlassian.net/browse/PROJ-1" });
    expect(jira?.textContent).toBe("Open in Jira ↗");
    expect(jira?.getAttribute("href")).toBe("https://acme.atlassian.net/browse/PROJ-1");
    expect(jira?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(trackerLink({ provider: "github", url: "https://github.com/o/r/issues/2" })?.textContent).toBe(
      "Open in GitHub ↗",
    );
    expect(trackerLink({ provider: "jira", url: "javascript:alert(1)" })).toBeNull();
    expect(trackerName("jira")).toBe("Jira");
    expect(trackerName("github")).toBe("GitHub");
  });

  it("shows the tracker's name beside the row's key; the key opens the issue view", () => {
    const el = renderRow(row(), { api: {} as never, nav, expanded: new Set() });
    expect(el.querySelector(".w-issue")?.textContent).toBe("PROJ-1");
    expect(el.querySelector(".w-issue")?.getAttribute("href")).toBe("/d/?issue=jira:PROJ-1");
    expect(el.querySelector(".w-tracker")?.textContent).toBe("Jira");
  });
});

describe("stage titles on the work index", () => {
  const ctx = () => ({ api: {} as never, nav, expanded: new Set<string>() });
  it("leads with the feature (the set name without its trailing stage word), then the stage, muted; the title links to the document", () => {
    const el = renderRow(
      row({ title: "card-on-file-checkout-build", stage: "Build", documents: [docView("spec"), docView("b")] }),
      ctx(),
    );
    // The set name reads as words (#721 D1); its tooltip keeps the stored slug.
    const link = el.querySelector<HTMLAnchorElement>("a.w-title-link")!;
    expect(link.querySelector(".w-title")?.textContent).toBe("card on file checkout");
    expect(link.querySelector(".w-title")?.getAttribute("title")).toBe(
      "Stage: Build · Set: card-on-file-checkout-build",
    );
    expect(link.querySelector(".w-set-name.muted")?.textContent).toBe("· Build");
    // A screen reader hears the visible text, then the full set name; no stage chip besides.
    expect(link.textContent).toBe("card on file checkout· Build, Set: card-on-file-checkout-build");
    // The set's first document (none asks the viewer here).
    expect(link.getAttribute("href")).toBe("/d/spec");
    // The toggle beside it shows the documents, named by the row's full title.
    expect(el.querySelector(".w-toggle")?.getAttribute("aria-label")).toBe("card-on-file-checkout-build");
    expect(el.querySelector(".w-stage-chip")).toBeNull();
  });
  it("work started from a brief: the screen reader and the tooltip name the project, never the set's slug (#721 R15 3.3)", () => {
    const el = renderRow(
      row({ title: "gift-msg-critique", stage: "Critique", feature: "Gift messages", documents: [docView("c")] }),
      ctx(),
    );
    const link = el.querySelector<HTMLAnchorElement>("a.w-title-link")!;
    expect(link.textContent).toBe("Gift messages· Critique");
    expect(link.querySelector(".w-title")?.getAttribute("title")).toBe("Stage: Critique · Project: Gift messages");
    expect(link.textContent).not.toContain("gift-msg-critique");
  });
  it("shows the stage alone when the name only repeats it, and leaves an unstaged set as it was", () => {
    const only = renderRow(row({ title: "build", stage: "Build" }), ctx());
    expect(only.querySelector(".w-title")?.textContent).toBe("Build");
    expect(only.querySelector(".w-set-name")).toBeNull();
    const plain = renderRow(row({ title: "card-on-file-checkout-spike" }), ctx());
    expect(plain.querySelector(".w-title")?.textContent).toBe("card on file checkout spike");
    expect(plain.querySelector(".w-title")?.getAttribute("title")).toBeNull();
    expect(plain.querySelector(".w-set-name")).toBeNull();
  });
  it("the issue view keeps its own stage title", () => {
    const el = renderRow(row({ title: "card-on-file-checkout-build", stage: "Build" }), {
      ...ctx(),
      stageTitles: true,
    });
    expect(el.querySelector(".w-title")?.getAttribute("title")).toBe("Set: card-on-file-checkout-build");
    // Beside the stage, the set name without the stage repeated at its end (#721 step C).
    expect(el.querySelector(".w-set-name")?.textContent).toBe("card on file checkout");
  });
  it("on a project named after its brief, a row shows its stage alone: the page already names the feature", () => {
    const el = renderRow(
      row({
        title: "round13-weekend-delivery-slots-directions",
        stage: "Directions",
        feature: "weekend delivery slots",
      }),
      { ...ctx(), stageTitles: true },
    );
    expect(el.querySelector(".w-title")?.textContent).toBe("Directions");
    expect(el.querySelector(".w-set-name")).toBeNull();
  });
});

describe("keepFocus", () => {
  it("puts focus back on the redrawn control with the same focus key", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const draw = () => {
      root.replaceChildren(renderRow(row(), { api: {} as never, nav, expanded: new Set() }));
    };
    draw();
    root.querySelector<HTMLElement>(".w-toggle")!.focus();
    const before = document.activeElement;
    keepFocus(root, draw);
    expect(document.activeElement).not.toBe(before);
    expect((document.activeElement as HTMLElement).dataset.focusKey).toBe("row:s1:toggle");
  });

  it("falls back to the row's toggle when the focused control is gone (Attach became Detach)", () => {
    const root = document.createElement("div");
    document.body.append(root);
    root.replaceChildren(renderRow(row({ issue: null }), { api: {} as never, nav, expanded: new Set() }));
    root.querySelector<HTMLElement>('[data-focus-key="row:s1:more"]')!.click();
    root.querySelector<HTMLElement>('[data-focus-key="row:s1:more-attach"]')!.focus();
    keepFocus(root, () => root.replaceChildren(renderRow(row(), { api: {} as never, nav, expanded: new Set() })));
    // The menu closed with the redraw: focus goes to its button, not the row's toggle.
    expect((document.activeElement as HTMLElement).dataset.focusKey).toBe("row:s1:more");
  });

  it("moves focus to the same control on the next row when the focused row leaves the list", () => {
    document.body.replaceChildren();
    const root = document.createElement("div");
    document.body.append(root);
    const ctx = { api: {} as never, nav, expanded: new Set<string>() };
    root.replaceChildren(renderRow(row({ id: "s1" }), ctx), renderRow(row({ id: "s2" }), ctx));
    root.querySelector<HTMLElement>('[data-focus-key="row:s1:toggle"]')!.focus();
    keepFocus(root, () => root.replaceChildren(renderRow(row({ id: "s2" }), ctx)));
    expect((document.activeElement as HTMLElement).dataset.focusKey).toBe("row:s2:toggle");
  });

  it("moves focus to the next row's toggle, not its hidden menu item, when a row with an open menu leaves", () => {
    document.body.replaceChildren();
    const root = document.createElement("div");
    document.body.append(root);
    const ctx = { api: {} as never, nav, expanded: new Set<string>() };
    root.replaceChildren(
      renderRow(row({ id: "s1", issue: null }), ctx),
      renderRow(row({ id: "s2", issue: null }), ctx),
    );
    // The menu module remembers an open menu across redraws, so an earlier test's s1 menu may already be drawn open.
    const more = root.querySelector<HTMLElement>('[data-focus-key="row:s1:more"]')!;
    if (more.getAttribute("aria-expanded") !== "true") more.click();
    root.querySelector<HTMLElement>('[data-focus-key="row:s1:more-attach"]')!.focus();
    expect((document.activeElement as HTMLElement).dataset.focusKey).toBe("row:s1:more-attach");
    keepFocus(root, () => root.replaceChildren(renderRow(row({ id: "s2", issue: null }), ctx)));
    expect((document.activeElement as HTMLElement).dataset.focusKey).toBe("row:s2:toggle");
  });

  it("moves focus to the selected tab when the list is left empty", () => {
    document.body.replaceChildren();
    const tab = document.createElement("button");
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", "true");
    const root = document.createElement("div");
    document.body.append(tab, root);
    root.replaceChildren(renderRow(row(), { api: {} as never, nav, expanded: new Set() }));
    root.querySelector<HTMLElement>(".w-toggle")!.focus();
    keepFocus(root, () => root.replaceChildren());
    expect(document.activeElement).toBe(tab);
    tab.remove();
  });
});

type DocView = WorkRowView["documents"][number];
const docView = (id: string, over: Partial<DocView> = {}): DocView => ({
  id,
  title: `Doc ${id}`,
  kind: "document",
  state: "in_review",
  option: null,
  version: 3,
  label: null,
  superState: "waiting",
  outcome: null,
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
/** A document no one is asked about (a draft): Archive is not held back for it. */
const idle = (id: string, over: Partial<DocView> = {}) =>
  docView(id, { state: "draft", superState: "working", ...over });
const flush = () => new Promise((r) => setTimeout(r, 0));

/** A row drawn in a host the way the index draws it: redrawn on refresh, with its state kept in the context. */
function mount(start: WorkRowView, over: Partial<RowContext> = {}, api: Partial<Record<keyof WorkApi, unknown>> = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  let current = start;
  const refresh = vi.fn(() => draw());
  const ctx: RowContext = {
    api: api as unknown as WorkApi,
    nav: { ...nav, refresh },
    expanded: new Set([start.id]),
    confirming: new Set(),
    status: new Map(),
    ...over,
  };
  const draw = () => keepFocus(host, () => host.replaceChildren(renderRow(current, ctx)));
  draw();
  return {
    host,
    ctx,
    refresh,
    redraw: (next: WorkRowView) => {
      current = next;
      draw();
    },
  };
}
const texts = (el: ParentNode, sel: string) => [...el.querySelectorAll(sel)].map((x) => x.textContent);

describe("row actions: per document", () => {
  it("offers Approve v<n> only where the row says the viewer may, and Open to review to the Review tab", () => {
    const { host } = mount(
      row({
        documents: [
          docView("a", { canApprove: true, canOpenReview: true }),
          docView("b", { canOpenReview: true, version: 2 }),
          docView("c"),
        ],
      }),
    );
    const items = host.querySelectorAll(".w-docs li");
    expect(texts(items[0], "button")).toEqual(["Approve v3"]);
    expect(items[0].querySelector<HTMLAnchorElement>("a.w-open-review")?.getAttribute("href")).toBe("/d/a?tab=review");
    // Reading first (#721): Open to review is the primary action and comes first; Approve is the secondary one.
    const pair = [...items[0].querySelectorAll<HTMLElement>(".w-doc-actions > *")];
    expect(pair.map((x) => x.textContent)).toEqual(["Open to review", "Approve v3"]);
    expect(pair[0].classList.contains("primary")).toBe(true);
    expect(pair[1].classList.contains("neutral")).toBe(true);
    // The one-click Approve says it sends no note (#721 RW).
    expect(pair[1].getAttribute("title")).toBe("Approve v3 without a note");
    expect(texts(items[1], "button")).toEqual([]);
    expect(items[1].querySelector("a.w-open-review")?.textContent).toBe("Open to review");
    expect(items[2].querySelector("button, a.w-open-review")).toBeNull();
    // A finished document has no review work: its title link is enough.
    for (const state of ["approved", "rejected", "archived", "finished", "replaced"] as const) {
      const closed = mount(row({ documents: [docView("d", { canOpenReview: true, state })] }));
      expect(closed.host.querySelector("a.w-open-review"), state).toBeNull();
    }
    const changes = mount(row({ documents: [docView("d", { canOpenReview: true, state: "changes_requested" })] }));
    expect(changes.host.querySelector("a.w-open-review")).not.toBeNull();
    // Never an "Approve all" on the set row.
    expect(texts(host.querySelector(".w-actions")!, "button").some((t) => /approve/i.test(t ?? ""))).toBe(false);
  });

  it("the last reviewer on a routed document: Approve v<n>… opens the document's last-reviewer step (#721 LN)", () => {
    const approve = vi.fn();
    const { host } = mount(
      row({ documents: [docView("a", { canApprove: true, approveHandsTo: "feature-router" })] }),
      {},
      { approve },
    );
    const link = host.querySelector<HTMLAnchorElement>(".w-docs a.w-approve")!;
    expect(link.textContent).toBe("Approve v3…");
    expect(link.getAttribute("href")).toBe("/d/a?step=approve");
    expect(link.title).toBe("Your approval sends this on. Add anything the next step should know first.");
    expect(host.querySelector(".w-docs button.w-approve")).toBeNull();
    expect(approve).not.toHaveBeenCalled();
  });

  it("Approve posts the version the row carries, then refreshes", async () => {
    const approve = vi.fn().mockResolvedValue({});
    const { host, refresh } = mount(row({ documents: [docView("a", { canApprove: true })] }), {}, { approve });
    host.querySelector<HTMLButtonElement>(".w-docs button")!.click();
    await flush();
    expect(approve).toHaveBeenCalledWith("a", 3);
    expect(refresh).toHaveBeenCalled();
  });

  it("a newer version published first: the page's race wording and an Open link, once the refetch has it", async () => {
    const approve = vi.fn().mockRejectedValue(new ApiError("document_version_conflict", 409));
    const m = mount(row({ documents: [docView("a", { canApprove: true })] }), {}, { approve });
    m.host.querySelector<HTMLButtonElement>(".w-docs button")!.click();
    await flush();
    expect(m.refresh).toHaveBeenCalled();
    m.redraw(row({ documents: [docView("a", { canApprove: true, version: 4 })] }));
    const status = m.host.querySelector(".w-line [role=status]")!;
    expect(status.textContent).toContain(
      "v4 was published just before your approval, so it wasn't recorded. Here's what changed.",
    );
    expect(status.querySelector("a")?.getAttribute("href")).toBe("/d/a");
    expect(status.querySelector("a")?.textContent).toBe("Open");
  });
});

describe("row actions: Choose…", () => {
  const choosing = {
    summary: "Choosing A · B",
    tone: "choose",
    done: false,
    archived: false,
    progress: { approved: 0, total: 2 },
  };
  it("links the first option the viewer may choose, with the choice step asked for", () => {
    const { host } = mount(
      row({
        state: choosing as WorkRowView["state"],
        documents: [docView("x"), docView("a", { canChoose: true }), docView("b", { canChoose: true })],
      }),
    );
    const link = host.querySelector<HTMLAnchorElement>('.w-actions a[data-focus-key="row:s1:choose"]');
    expect(link?.textContent).toBe("Choose…");
    expect(link?.getAttribute("href")).toBe("/d/a?step=choose");
  });

  it("is not offered when the viewer may not choose, or the row is not choosing", () => {
    const none = mount(row({ state: choosing as WorkRowView["state"], documents: [docView("a")] }));
    expect(none.host.querySelector('[data-focus-key="row:s1:choose"]')).toBeNull();
    const review = mount(row({ documents: [docView("a", { canChoose: true })] }));
    expect(review.host.querySelector('[data-focus-key="row:s1:choose"]')).toBeNull();
  });
});

describe("row actions: Archive with an in-page confirm", () => {
  it("says how many documents leave the index, singular and plural", () => {
    expect(archiveConfirmText(1)).toBe("Archive 1 document? It leaves the index. You can unarchive it from its page.");
    expect(archiveConfirmText(3)).toBe(
      "Archive 3 documents? They leave the index. You can unarchive them from each document's page.",
    );
  });

  it("is offered on Active and Gone quiet rows only when the viewer may archive every document", () => {
    const docs = [idle("a"), idle("b")];
    const ids = ["a", "b"];
    expect(
      mount(row({ documents: docs, canArchive: true, archiveIds: ids }), { archive: true }).host.textContent,
    ).toContain("Archive");
    expect(
      mount(row({ documents: docs, canArchive: false, archiveIds: ids }), { archive: true }).host.querySelector(
        '[data-focus-key="row:s1:more-archive"]',
      ),
    ).toBeNull();
    expect(
      mount(row({ documents: docs, canArchive: false, archiveIds: ids }), { quiet: true }).host.querySelector(
        '[data-focus-key="row:s1:more-archive"]',
      ),
    ).toBeNull();
    // Waiting for me (no archive context): never.
    expect(
      mount(row({ documents: docs, canArchive: true, archiveIds: ids })).host.querySelector(
        '[data-focus-key="row:s1:more-archive"]',
      ),
    ).toBeNull();
  });

  it("asks in the row: Cancel and Escape put the actions back and focus the ⋯ button; no browser dialog", () => {
    const confirmSpy = vi.spyOn(window, "confirm");
    const { host } = mount(
      row({
        documents: [idle("a"), idle("b"), docView("z", { state: "archived", superState: "archived" })],
        canArchive: true,
        archiveIds: ["a", "b"],
      }),
      { archive: true },
    );
    host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:more-archive"]')!.click();
    const actions = host.querySelector(".w-actions")!;
    expect(actions.textContent).toContain(
      "Archive 2 documents? They leave the index. You can unarchive them from each document's page.",
    );
    expect(texts(actions, "button")).toEqual(["Archive", "Cancel"]);
    expect(actions.querySelector("button.primary")?.textContent).toBe("Archive");
    expect((document.activeElement as HTMLElement).dataset.focusKey).toBe("row:s1:archive-cancel");
    (document.activeElement as HTMLElement).click();
    expect(host.querySelector(".w-confirm")).toBeNull();
    expect((document.activeElement as HTMLElement).dataset.focusKey).toBe("row:s1:more");

    host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:more-archive"]')!.click();
    host.querySelector(".w-confirm")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(host.querySelector(".w-confirm")).toBeNull();
    expect((document.activeElement as HTMLElement).dataset.focusKey).toBe("row:s1:more");
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("Archive archives exactly the row's archiveIds (a rejected option too), then refreshes; a failure shows and refreshes", async () => {
    const archive = vi.fn().mockResolvedValue({});
    // The rejected option r is not listed in documents, but Archive takes it.
    const ok = mount(
      row({
        documents: [idle("a"), docView("z", { state: "archived", superState: "archived" })],
        rejectedCount: 1,
        canArchive: true,
        archiveIds: ["a", "r"],
      }),
      { archive: true },
      { archive },
    );
    ok.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:more-archive"]')!.click();
    expect(ok.host.querySelector(".w-actions")?.textContent).toContain(
      "Archive 2 documents? They leave the index. You can unarchive them from each document's page.",
    );
    ok.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:archive-confirm"]')!.click();
    await flush();
    expect(archive.mock.calls).toEqual([["a"], ["r"]]);
    expect(ok.refresh).toHaveBeenCalled();

    const failing = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new ApiError("document_access_denied", 403));
    const bad = mount(
      row({ documents: [idle("a"), idle("b")], canArchive: true, archiveIds: ["a", "b"] }),
      { archive: true },
      {
        archive: failing,
      },
    );
    bad.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:more-archive"]')!.click();
    bad.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:archive-confirm"]')!.click();
    await flush();
    await flush();
    expect(failing).toHaveBeenCalledTimes(2);
    expect(bad.refresh).toHaveBeenCalled();
    expect(bad.host.querySelector(".w-line [role=status]")?.textContent).not.toBe("");
    expect(bad.host.querySelector(".w-confirm")).toBeNull();
  });
});

describe("Waiting for me: the row leads with the viewer's task", () => {
  const waitingRow = () =>
    row({
      ask: "review",
      waitingDays: 9,
      documents: [
        idle("a", { title: "Vault API contract" }),
        docView("b", { title: "Checkout UI build notes", asksYou: true, waitingDays: 9, canApprove: true }),
        idle("c", { title: "Design A", state: "approved", superState: "closed" }),
      ],
    });

  it("puts the viewer's documents first with Needs you; the rest fold under N more in this set", () => {
    const { host } = mount(waitingRow(), { mine: true, expanded: new Set() });
    const docs = host.querySelector<HTMLElement>(".w-docs")!;
    expect(docs.hidden).toBe(false);
    const items = [...docs.querySelectorAll<HTMLLIElement>(":scope > li")];
    expect(items[0].classList.contains("needs-you")).toBe(true);
    expect(items[0].querySelector(".w-needs-you")?.textContent).toBe("Needs you");
    // The link leads with the set's name (#721 FN).
    expect(items[0].querySelector("a")?.textContent).toBe("Stories · Checkout UI build notes");
    expect(items.slice(1, 3).map((li) => li.hidden)).toEqual([true, true]);
    const more = host.querySelector<HTMLButtonElement>(".w-more-docs")!;
    expect(more.textContent).toBe("2 more in this set");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    more.click();
    expect(items.slice(1, 3).map((li) => li.hidden)).toEqual([false, false]);
    expect(host.querySelector(".w-toggle")?.getAttribute("aria-expanded")).toBe("true");
    // The row's toggle folds them again.
    host.querySelector<HTMLButtonElement>(".w-toggle")!.click();
    expect(items[1].hidden).toBe(true);
    expect(more.hidden).toBe(false);
  });

  it("review order: a row written from another waiting row's document links to it, Do this after <it> (#721 E3)", () => {
    const after = { rowId: "s0", documentId: "in1", title: "Directions overview", pagePath: "/d/in1" };
    const { host } = mount({ ...waitingRow(), after }, { mine: true });
    const link = host.querySelector<HTMLAnchorElement>(".w-flag-after a")!;
    expect(link.textContent).toBe("Do this after Directions overview.");
    expect(link.getAttribute("href")).toBe("/d/in1");
    // Elsewhere (not Waiting for me) the line is not drawn.
    expect(mount({ ...waitingRow(), after }).host.querySelector(".w-flag-after")).toBeNull();
  });

  it("a document back because a person reopened it says who and where the viewer's approval is (#721 E-5)", () => {
    const r = waitingRow();
    const docs = r.documents.map((d) => (d.asksYou ? { ...d, reopened: { by: "Charli", approvedVersion: 1 } } : d));
    const { host } = mount({ ...r, documents: docs }, { mine: true });
    expect(texts(host, ".w-flag-reopened")).toEqual(["Reopened by Charli. Your approval is on v1."]);
  });

  it("a brief handed to its router: its badge's detail is what the hand-off did, not Finished's (#721 E-3)", () => {
    const brief = docView("br", {
      state: "finished",
      superState: "closed",
      stateLabel: "Sent on",
      stateDetail: "Choosing what starts next…",
    });
    const { host } = mount(row({ kind: "document", documents: [brief] }), { expanded: new Set(["Row"]) });
    const badge = host.querySelector<HTMLElement>(".w-doc-state")!;
    expect(badge.dataset.tip).toBe("Choosing what starts next…");
    expect(badge.textContent).not.toContain("didn't go through review");
  });

  it("the summary is the viewer's task with its age, before the set's state badge", () => {
    const { host } = mount(waitingRow(), { mine: true });
    const head = host.querySelector(".w-head")!;
    expect(head.querySelector(".w-task")?.textContent).toBe("Your review · Checkout UI build notes · 9 days");
    // The task opens the document it names (#721 R7-5).
    expect(head.querySelector<HTMLAnchorElement>(".w-task a.w-task-link")?.getAttribute("href")).toMatch(/^\/d\//u);
    const order = [...head.children].map((c) => c.className.split(" ")[0]);
    expect(order.indexOf("w-task")).toBeLessThan(order.indexOf("w-state"));
    // The task carries the age: no second age slot.
    expect(host.querySelector(".w-line > .w-age")).toBeNull();
  });

  it("other tabs keep the set's own order and no task line", () => {
    const { host } = mount(waitingRow());
    expect(host.querySelector(".w-task")).toBeNull();
    expect([...host.querySelectorAll(".w-docs > li > a")].map((a) => a.textContent)).toEqual([
      "Stories · Vault API contract",
      "Stories · Checkout UI build notes",
      "Stories · Design A",
    ]);
  });

  it("a document link names its feature once (#721 FN): the set name less its stage, never twice", () => {
    expect(
      docLinkText(docFeatureName({ kind: "set", title: "ux1-order-notes-critique", stage: "Critique" }), "Critique"),
    ).toBe("ux1-order-notes · Critique");
    // A title that already holds the feature, a set named only by its stage, and a lone document: the title alone.
    expect(docLinkText("ux1-order-notes", "ux1 order notes: directions overview")).toBe(
      "ux1 order notes: directions overview",
    );
    expect(docFeatureName({ kind: "set", title: "Critique", stage: "Critique" })).toBeNull();
    expect(docFeatureName({ kind: "document", title: "Notes", stage: null })).toBeNull();
    // The issue view (stage titles) keeps the title alone: its rows share the feature.
    const { host } = mount(waitingRow(), { stageTitles: true });
    expect(host.querySelector(".w-docs > li > a")?.textContent).not.toContain("Stories ·");
  });

  it("cuts a long document link to 80 characters; the whole text is its tooltip and label (#721 FN)", () => {
    const long = "x".repeat(120);
    expect(shortLinkText(long)).toHaveLength(LINK_TEXT_CHARS);
    expect(shortLinkText("short")).toBe("short");
    // Cut by code points: an emoji at the cut is kept whole, never half of a surrogate pair.
    const emoji = `${"x".repeat(78)}🙂🙂🙂`;
    const cut = shortLinkText(emoji);
    expect(Array.from(cut)).toHaveLength(LINK_TEXT_CHARS);
    expect(cut).toBe(`${"x".repeat(78)}🙂…`);
    expect(shortLinkText(`${"x".repeat(79)}🙂`)).toBe(`${"x".repeat(79)}🙂`);
    const title = "A very long document title that keeps going ".repeat(3).trim();
    const { host } = mount(row({ documents: [idle("a", { title })] }));
    const a = host.querySelector(".w-docs > li > a")!;
    expect(a.textContent.length).toBeLessThanOrEqual(LINK_TEXT_CHARS);
    expect(a.getAttribute("aria-label")).toContain(title);
    expect(a.getAttribute("title")).toContain(title);
  });
});

describe("row actions: the ⋯ menu", () => {
  const key = (e: Element | null) => (e as HTMLElement | null)?.dataset.focusKey;
  const press = (el: Element, k: string) =>
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));

  it("holds Detach (destructive) and Archive (last), never inline; Park… and Stop… stay inline", () => {
    const { host } = mount(row({ documents: [idle("a")], canArchive: true, archiveIds: ["a"] }), { archive: true });
    const button = host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:more"]')!;
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-label")).toBe("More actions");
    const menu = host.querySelector('[role="menu"]')!;
    expect(texts(menu, '[role="menuitem"]')).toEqual(["Detach", "Archive"]);
    expect(menu.querySelector('[data-focus-key="row:s1:more-detach"]')?.classList.contains("danger")).toBe(true);
    // Nothing of the menu's is inline, and the menu is the line's last control.
    const inline = [
      ...host.querySelectorAll(".w-actions > button, .w-actions > a, .w-actions > .w-work-control > button"),
    ].map((b) => b.textContent);
    expect(inline).toEqual(["Park…", "Stop…"]);
    // Each with its short line under it (#721 D3).
    expect([...host.querySelectorAll(".w-actions .w-control-note")].map((n) => n.textContent)).toEqual([
      "Pauses it: nothing new starts, no one is asked. Unpark to resume.",
      "Ends it: running agents stop, no one is asked. Reopen to undo.",
    ]);
    expect(host.querySelector(".w-actions")!.lastElementChild?.classList.contains("w-overflow")).toBe(true);
  });

  it("Park… and Stop… are last before the ⋯ on every row, Mark done before them; no ⋯ keeps its place (#721 R16 P1)", () => {
    const order = (host: HTMLElement) =>
      [...host.querySelector(".w-actions")!.children].map((c) =>
        c.classList.contains("w-overflow-none")
          ? "(⋯ place)"
          : c.classList.contains("w-overflow")
            ? "⋯"
            : (c.querySelector(".w-btn-label")?.textContent ?? c.textContent?.trim()),
      );
    const done = mount(row({ documents: [idle("a")], canComplete: true }));
    expect(order(done.host)).toEqual(["Mark done", "Park…", "Stop…", "⋯"]);
    done.host.remove();
    // An issue row with no work item: nothing for the menu, so a still place where it would be.
    const bare = mount(
      row({ documents: [idle("a")], issue: { provider: "jira", key: "K-1", title: null, url: null } }),
    );
    expect(order(bare.host)).toEqual(["Park…", "Stop…", "(⋯ place)"]);
    expect(bare.host.querySelector(".w-overflow-none")?.getAttribute("aria-hidden")).toBe("true");
    bare.host.remove();
  });

  it("offers Attach to issue… when the row has no issue", () => {
    const { host } = mount(row({ issue: null }));
    expect(texts(host, '[role="menuitem"]')).toEqual(["Attach to issue…"]);
  });

  it("hides Archive while a document is Waiting or the last run failed", () => {
    const waiting = mount(row({ documents: [docView("a")], canArchive: true, archiveIds: ["a"] }), { archive: true });
    expect(waiting.host.querySelector('[data-focus-key="row:s1:more-archive"]')).toBeNull();
    const failed = mount(
      row({
        documents: [idle("a")],
        canArchive: true,
        archiveIds: ["a"],
        runFailed: { runId: "r", agentId: "g", status: "failed" },
      }),
      { archive: true },
    );
    expect(failed.host.querySelector('[data-focus-key="row:s1:more-archive"]')).toBeNull();
  });

  it("opens on click with focus on the first item; arrows, Home and End move; Escape closes and focuses the button", () => {
    const { host } = mount(row({ documents: [idle("a")], canArchive: true, archiveIds: ["a"] }), { archive: true });
    const button = host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:more"]')!;
    const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.hidden).toBe(true);
    button.click();
    expect(menu.hidden).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(key(document.activeElement)).toBe("row:s1:more-detach");
    press(menu, "ArrowDown");
    expect(key(document.activeElement)).toBe("row:s1:more-archive");
    press(menu, "ArrowDown");
    expect(key(document.activeElement)).toBe("row:s1:more-detach");
    press(menu, "End");
    expect(key(document.activeElement)).toBe("row:s1:more-archive");
    press(menu, "Home");
    expect(key(document.activeElement)).toBe("row:s1:more-detach");
    press(menu, "ArrowUp");
    expect(key(document.activeElement)).toBe("row:s1:more-archive");
    press(menu, "Escape");
    expect(menu.hidden).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
    // ArrowUp on the button opens it on the last item.
    press(button, "ArrowUp");
    expect(key(document.activeElement)).toBe("row:s1:more-archive");
    // A click outside closes it.
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(menu.hidden).toBe(true);
  });
});

describe("row looks", () => {
  it("row actions are filled pills; state and version badges are not", () => {
    const choosing = {
      summary: "Choosing A · B",
      tone: "choose",
      done: false,
      archived: false,
      progress: { approved: 0, total: 2 },
    };
    const { host } = mount(
      row({
        state: choosing as WorkRowView["state"],
        documents: [
          docView("a", {
            canApprove: true,
            canOpenReview: true,
            canChoose: true,
            state: "changes_requested",
            superState: "working",
          }),
        ],
        canArchive: true,
        archiveIds: ["a"],
      }),
      { quiet: true },
    );
    const actions = [
      ...host.querySelectorAll<HTMLElement>(".w-approve, .w-open-review, [data-focus-key='row:s1:choose']"),
    ];
    expect(actions).toHaveLength(3);
    // Gone quiet has no extra Open (#721 E2): the title opens the document.
    expect(host.querySelector("[data-focus-key='row:s1:open']")).toBeNull();
    for (const a of actions) expect(a.classList.contains("pill")).toBe(true);
    host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:more-archive"]')!.click();
    for (const b of host.querySelectorAll(".w-confirm button")) expect(b.classList.contains("pill")).toBe(true);
    for (const badge of host.querySelectorAll(".badge, .w-doc-state, .w-state"))
      expect(badge.classList.contains("pill")).toBe(false);
  });
});

describe("row status lines", () => {
  const rows = (version: number) => [row({ documents: [docView("a", { version })] })];
  type St = import("./work-rows.js").RowStatus;

  it("an error line clears only on a refresh that started after it was set, not on one already in flight", () => {
    // A live-event refetch is already in flight when the action's error is shown.
    const inFlight = startRefresh();
    const status = new Map<string, St>([["s1", { text: "Nope", setAt: currentRefresh() }]]);
    settleStatuses(status, rows(3), inFlight);
    expect(status.has("s1")).toBe(true);
    // The next refresh, started after the line was set, clears it.
    const next = startRefresh();
    settleStatuses(status, rows(3), next);
    expect(status.has("s1")).toBe(false);
  });

  it("a race note stays while its document shows a newer version than the one approved, else clears", () => {
    const status = new Map<string, St>([["s1", { race: { documentId: "a", read: 3 }, setAt: currentRefresh() }]]);
    settleStatuses(status, rows(4), startRefresh());
    settleStatuses(status, rows(4), startRefresh());
    expect(status.has("s1")).toBe(true);
    settleStatuses(status, rows(3), startRefresh());
    expect(status.has("s1")).toBe(false);
    // A row that is gone takes its line with it, whenever its refresh started.
    status.set("gone", { text: "x", setAt: currentRefresh() });
    settleStatuses(status, rows(4), currentRefresh());
    expect(status.has("gone")).toBe(false);
  });

  it("an action's error is set after the refresh it asks for starts, so that refresh keeps it", async () => {
    const archive = vi.fn().mockRejectedValue(new ApiError("document_access_denied", 403));
    let started = -1;
    const m = mount(
      row({ documents: [idle("a")], canArchive: true, archiveIds: ["a"] }),
      {
        archive: true,
        nav: {
          ...nav,
          refresh: () => {
            started = startRefresh();
          },
        },
      },
      { archive },
    );
    m.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:more-archive"]')!.click();
    m.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:archive-confirm"]')!.click();
    await flush();
    await flush();
    const st = m.ctx.status!.get("s1")!;
    expect(st.setAt).toBeGreaterThanOrEqual(started);
    settleStatuses(m.ctx.status!, [row({ documents: [idle("a")] })], started);
    expect(m.ctx.status!.has("s1")).toBe(true);
  });
});

describe("review states on a row", () => {
  it("overdue_row_has_highlight_class", () => {
    expect(rowClass(row({ overdue: true }))).toContain("overdue");
    expect(rowClass(row({ overdue: false }))).toBe("w-row");
    const waiting = { ...row().state, summary: "Waiting 1", tone: "review" as const };
    const { host } = mount(row({ state: waiting, overdue: true, waitingDays: 6, waitingThresholdDays: 5 }));
    expect(host.querySelector("li.w-row")?.classList.contains("overdue")).toBe(true);
    expect(host.querySelector(".w-age")?.textContent).toBe("Waiting · 6 days");
    expect(host.querySelector(".w-age")?.classList.contains("overdue")).toBe(true);
    // Under its threshold: the age is shown, the row is not highlighted.
    const calm = mount(row({ waitingDays: 2, waitingThresholdDays: 5 }));
    expect(calm.host.querySelector("li.w-row")?.classList.contains("overdue")).toBe(false);
    expect(calm.host.querySelector(".w-age")?.classList.contains("overdue")).toBe(false);
  });

  it("says what Waiting 1 counts, and shows one time under a day (#721 RW)", () => {
    const waiting = { ...row().state, summary: "Waiting 1", detail: "1 in review", tone: "review" as const };
    const { host } = mount(row({ state: waiting, waitingDays: 0 }));
    expect(host.querySelector(".w-state")?.getAttribute("title")).toBe("1 in review");

    // Waiting under a day: the meta line's last-change time is the card's one time, no "today" beside it.
    expect(host.querySelector(".w-age")).toBeNull();
    expect(host.textContent).not.toContain("today");
    expect(mount(row()).host.querySelector(".w-state")?.hasAttribute("title")).toBe(false);
  });

  it("a stopped or parked row's chip is muted, never the in-review blue; a row marked done reads approved (Impeccable b1)", () => {
    const chip = (over: Partial<WorkRowView>) => mount(row(over)).host.querySelector(".w-state")!.className;
    expect(chip({ workState: "stopped", workStateReason: "x" })).toBe("w-state tone-ended");
    expect(chip({ workState: "parked", workStateReason: "x" })).toBe("w-state tone-ended");
    expect(chip({ workState: "completed", workStateReason: null })).toBe("w-state tone-approved");
  });

  it("a Working row names the documents its age counts, never Waiting; parked work has no age", () => {
    const doc = (id: string, waitingDays: number | null) => ({
      id,
      title: id,
      kind: "document" as const,
      state: (waitingDays === null ? "changes_requested" : "in_review") as "in_review",
      option: null,
      label: null,
      superState: (waitingDays === null ? "working" : "waiting") as "waiting",
      outcome: null,
      version: 1,
      pagePath: `/d/${id}`,
      canApprove: false,
      canOpenReview: false,
      canChoose: false,
      waitingDays,
      waitingSince: waitingDays === null ? null : "2026-11-16T09:00:00Z",
      inputChanged: false,
      inputChangeCount: 0,
      statusPage: false,
      acceptedByAgent: null,
    });
    const working = row({
      state: { ...row().state, summary: "Working · changes requested", tone: "changes" },
      documents: [doc("a", 9), doc("b", null)],
      waitingDays: 9,
      waitingThresholdDays: 5,
      overdue: true,
    });
    expect(rowAgeText(working)).toBe("1 waiting · 9 days");
    const { host } = mount({ ...working, waitingSince: "2026-11-16T09:00:00Z" });
    expect(host.querySelector(".w-age")?.textContent).toBe("1 waiting · 9 days");
    // The age is in working days: its hover gives the date the wait started.
    const age = host.querySelector("time.w-age")!;
    expect(age.getAttribute("datetime")).toBe("2026-11-16T09:00:00.000Z");
    expect(age.getAttribute("title")).toMatch(/^Waiting since .+/);
    // The highlight still says a document inside has waited past the threshold.
    expect(host.querySelector(".w-age")?.classList.contains("overdue")).toBe(true);
    expect(waitingAgeText(3, { waiting: false, waitingDocs: 2 })).toBe("2 waiting · 3 days");
    expect(rowAgeText({ ...working, workState: "parked" })).toBeNull();
  });

  it("a parked or stopped set's state badge reads Parked or Stopped, and it waits on no one", () => {
    const parked = row({
      state: { ...row().state, summary: "Parked" },
      workState: "parked",
      workStateReason: "hold",
    });
    const { host } = mount(parked);
    expect(host.querySelector(".w-state")?.textContent).toBe("Parked");
    expect(host.querySelector(".w-meta")?.textContent).not.toContain("waiting on");
  });

  it("the last change is a <time> with the exact time on hover", () => {
    const { host } = mount(row({ updatedAt: "2026-11-29T11:00:00Z" }));
    const t = host.querySelector(".w-meta time")!;
    expect(t.textContent).toBe("1h");
    expect(t.getAttribute("datetime")).toBe("2026-11-29T11:00:00.000Z");
    expect(t.getAttribute("title")).not.toBe("");
  });

  it("leads with the people the work waits on and names its own agent once, at the end", () => {
    const meta = (over: Partial<WorkRowView>) => mount(row(over)).host.querySelector(".w-meta")!.textContent;
    // A send-back to the row's own agent: who asked, and the agent once, quietly, at the end.
    const sentBack = meta({
      waitingOn: "With pm-stories · changes requested by Sam",
      waitingFor: { on: "author", who: "pm-stories", changesRequested: true, requestedBy: ["Sam"] },
    });
    expect(sentBack).toMatch(/^Changes requested by Sam · .*by pm-stories · /);
    expect(sentBack).not.toContain("With pm-stories");
    expect(sentBack.match(/pm-stories/g)).toHaveLength(1);
    // Reviewers first.
    expect(meta({ waitingOn: "Waiting for Dana and Sam", waitingFor: { on: "review", who: ["Dana", "Sam"] } })).toMatch(
      /^Waiting for Dana and Sam · .*by pm-stories/,
    );
    // Work with someone else than the row's agent keeps the "With …".
    expect(meta({ waitingFor: { on: "author", who: "Dana", changesRequested: false } })).toMatch(/^With Dana · /);
    // A row without the structure prints core's line as it is.
    expect(meta({ waitingOn: "Waiting for children · 1 of 3 merged" })).toMatch(
      /^Waiting for children · 1 of 3 merged/,
    );
  });

  it("a waiting age keeps counting while the page stays open (#721 R16 P9)", async () => {
    const { refreshLiveTimes } = await import("./time.js");
    // Read on Wednesday 2 December 2026 at noon, waiting 3 working days.
    const read = Date.parse("2026-12-02T12:00:00");
    const waiting = row({
      state: { ...row().state, tone: "review", summary: "In review" },
      waitingDays: 3,
      waitingSince: "2026-11-27T09:00:00Z",
      documents: [idle("a", { waitingDays: 3 })],
    });
    const { host } = mount(waiting, { nav: { ...nav, now: () => read } });
    const age = () => host.querySelector(".w-age")?.textContent;
    expect(age()).toBe("Waiting · 3 days");
    // Thursday morning, the page still open.
    refreshLiveTimes(Date.parse("2026-12-03T09:00:00"));
    expect(age()).toBe("Waiting · 4 days");
    host.remove();
    refreshLiveTimes();
  });

  it("words the waiting age and the progress", () => {
    expect(waitingAgeText(null)).toBeNull();
    expect(waitingAgeText(0)).toBe("Waiting · today");
    expect(waitingAgeText(1)).toBe("Waiting · 1 day");
    expect(waitingAgeText(3)).toBe("Waiting · 3 days");
    // The strip's count is Closed documents, said as done, never as approved.
    expect(doneText({ progress: { approved: 2, total: 3 } })).toBe("2 of 3 done");
    // No zero count beside the state.
    expect(doneText({ progress: { approved: 0, total: 1 } })).toBeNull();
    expect(doneText({ progress: { approved: 0, total: 0 } })).toBeNull();
    expect(
      texts(mount(row({ state: { ...row().state, progress: { approved: 1, total: 2 } } })).host, ".w-meta")[0],
    ).toContain("1 of 2 done");
  });

  it("badges a document with core's wording and its label, and a status page as Status", () => {
    const d = (over: object) => docBadgeText({ state: "draft", label: null, statusPage: false, ...over });
    expect(d({})).toBe("Working");
    // A draft whose set has moved on (#721 AA): what it is part of, not "Working".
    expect(d({ partOf: "Directions overview" })).toBe("Part of Directions overview");
    expect(d({ state: "finished", label: "QA: Fail" })).toBe("Finished by author · QA: Fail");
    expect(d({ state: "in_review" })).toBe("Waiting");
    expect(d({ state: "changes_requested", label: "Needs work" })).toBe(`${CHANGES_REQUESTED_TEXT} · Needs work`);
    // Nobody works on it yet (#721 WS): Waiting, never Working.
    expect(d({ state: "changes_requested", changesWaiting: true })).toBe("Waiting · changes requested");
    expect(d({ state: "replaced" })).toBe("Done · Replaced");
    // A stage the loop carried into a later one (#721 FR1): the list words, never "Replaced".
    expect(d({ state: "replaced", carried: true })).toBe("Carried forward");
    expect(d({ statusPage: true, state: "draft" })).toBe("Status");
    // An agent's close reads as the agent's (core's agentAcceptedText), never a plain "Accepted".
    expect(d({ state: "approved", acceptedByAgent: { agentName: "judge", level: 3, tier: 2 } })).toBe(
      `Done · ${agentAcceptedText("judge")}`,
    );
    expect(agentAcceptedText("judge")).toBe("Accepted by agent judge");
    // Level and tier are the badge's tooltip and accessible description, not its text.
    const agentRow = mount(
      row({
        documents: [
          docView("g", {
            state: "approved",
            superState: "closed",
            acceptedByAgent: { agentName: "judge", level: 3, tier: 2 },
          }),
        ],
      }),
    );
    const badge = agentRow.host.querySelector(".w-doc-state")!;
    // The visible text leads (it is what a screen reader names it by); level and tier follow for screen readers and
    // show on hover. No title: on a span it would replace the visible text as the accessible name.
    expect(badge.textContent).toBe("Done · Accepted by agent judge, Agent level 3, gate tier 2");
    expect(badge.querySelector(".sr-only")?.textContent).toBe(", Agent level 3, gate tier 2");
    expect(badge.getAttribute("data-tip")).toBe("Agent level 3, gate tier 2");
    expect(badge.hasAttribute("title")).toBe(false);
    expect(d({ state: "approved" })).toBe("Done · Accepted");
    const { host } = mount(row({ documents: [docView("a", { statusPage: true, state: "draft" })] }));
    expect(host.querySelector(".w-doc-state")?.textContent).toBe("Status");
  });

  it("shows Parked with the issue's key and reason when the issue parked the set", () => {
    expect(
      workStateText({
        workState: "parked",
        workStateReason: null,
        parkedWith: { workItemId: "w1", provider: "jira", key: "PROJ-9", reason: "Waiting on legal" },
      }),
    ).toEqual({ head: "Parked with PROJ-9", reason: "Waiting on legal" });
    expect(workStateText({ workState: "stopped", workStateReason: "Wrong brief", parkedWith: null })).toEqual({
      head: "Stopped",
      reason: "Wrong brief",
    });
    expect(workStateText({ workState: null, workStateReason: null, parkedWith: null })).toBeNull();
    const { host } = mount(
      row({
        workState: "parked",
        parkedWith: { workItemId: "w1", provider: "jira", key: "PROJ-9", reason: "Waiting on legal" },
      }),
    );
    expect(host.querySelector(".w-flag-parked")?.textContent).toBe("Parked with PROJ-9: Waiting on legal");
  });

  it("a done or stopped row says its end once: the chip, then one line with who and why (#721 D-R16-4)", () => {
    const done = mount(
      row({
        workState: "completed",
        workStateBy: "Dana Owner",
        workStateReason: "Happy path: shipped",
        decision: "Marked done by Dana Owner.",
      }),
    ).host;
    expect(done.querySelector(".w-flag-completed")).toBeNull();
    expect([...done.querySelectorAll(".w-decision")].map((e) => e.textContent)).toEqual([
      "Marked done by Dana Owner: Happy path: shipped.",
    ]);
    const stopped = mount(
      row({ workState: "stopped", workStateBy: "Frank Owner", workStateReason: "Wrong brief", decision: "Stopped." }),
    ).host;
    expect(stopped.querySelector(".w-flag-stopped")).toBeNull();
    expect([...stopped.querySelectorAll(".w-decision")].map((e) => e.textContent)).toEqual([
      "Stopped by Frank Owner: Wrong brief. No one is asked any more.",
    ]);
    // Nothing to add to the chip: no line at all.
    const bare = mount(row({ workState: "stopped", workStateBy: null, workStateReason: null })).host;
    expect(bare.querySelector(".w-decision")).toBeNull();
    // Parked keeps its flag, with ":" before the reason, never " — ".
    const parked = mount(row({ workState: "parked", workStateReason: "Waiting on legal" })).host;
    expect(parked.querySelector(".w-flag-parked")?.textContent).toBe("Parked: Waiting on legal");
  });

  it("sets reasons, labels and titles as text, never as markup", () => {
    const evil = '<img src=x onerror="window.pwned=1">';
    const { host } = mount(
      row({
        workState: "stopped",
        workStateReason: evil,
        documents: [docView("a", { label: evil, title: evil, state: "finished" })],
      }),
    );
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector(".w-decision")?.textContent).toBe(`Stopped: ${evil}. No one is asked any more.`);
    // The badge's text, then its detail for screen readers (detailBadge's sr-only span).
    expect(host.querySelector(".w-doc-state")?.textContent).toBe(
      `Finished by author · ${evil}, Its author finished it without asking for review.`,
    );
  });

  it("checks a reason: required, 500 characters at most", () => {
    expect(reasonOk("")).toBe(false);
    expect(reasonOk("   ")).toBe(false);
    expect(reasonOk("x".repeat(500))).toBe(true);
    expect(reasonOk("x".repeat(501))).toBe(false);
  });

  it("offers Park and Stop on active sets as an icon with its label and a tooltip, only Unpark on a parked one and Reopen on a stopped one", () => {
    const active = mount(row());
    const names = (el: ParentNode) =>
      [...el.querySelectorAll(".w-actions button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(names(active.host)).toEqual(expect.arrayContaining(["Park…", "Stop…"]));
    for (const [control, state] of [
      ["park", "parked"],
      ["stop", "stopped"],
    ] as const) {
      const b = active.host.querySelector<HTMLButtonElement>(`[data-focus-key="row:s1:${control}"]`)!;
      const { label, help } = workStateControlText("set", state);
      expect(b.type).toBe("button");
      expect(b.classList.contains("w-icon-btn")).toBe(true);
      expect(b.getAttribute("aria-label")).toBe(label);
      expect(b.textContent).toBe(label);
      expect(b.title).toBe(help);
      expect(b.getAttribute("aria-description")).toBe(help);
      expect(b.querySelector("svg.icon")).not.toBeNull();
    }
    // Detach stays text.
    expect(texts(active.host, ".w-actions button")).toContain("Detach");
    // Someone who may not park or stop the set (a reviewer with comment access) is offered neither (#721).
    const reviewer = mount(row({ canHold: false }));
    expect(names(reviewer.host)).not.toContain("Park…");
    expect(names(reviewer.host)).not.toContain("Stop…");
    expect(names(mount(row({ canHold: false, workState: "parked", workStateReason: "Later" })).host)).not.toContain(
      "Unpark",
    );
    const parked = mount(row({ workState: "parked", workStateReason: "Later" }));
    const labels = names(parked.host);
    expect(labels).toContain("Unpark");
    expect(labels).not.toContain("Reopen");
    expect(labels).not.toContain("Park…");
    const unpark = parked.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:work-reopen"]')!;
    expect(unpark.className).toBe("pill neutral");
    expect(unpark.title).toBe(WORK_STATE_OPEN_TEXT.parked.help);
    expect(unpark.getAttribute("aria-description")).toBe(WORK_STATE_OPEN_TEXT.parked.help);
    expect(unpark.querySelector("svg.icon")).not.toBeNull();
    // Stopped work keeps Reopen, a quiet pill in a list (critic round 14: one filled primary per view, not per row).
    const stopped = mount(row({ workState: "stopped", workStateReason: "Done" }));
    const reopen = stopped.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:work-reopen"]')!;
    expect(reopen.textContent).toBe("Reopen");
    expect(reopen.className).toBe("pill");
    // A stage a redo stopped, once its new copy is written: a link to the copy, never Reopen (critic round 13).
    const rebuilt = mount(
      row({
        workState: "stopped",
        workStateReason: "Built again from a new version of its brief",
        rebuiltInto: { documentId: "n1", title: "Critique", pagePath: "/d/n1" },
      }),
    );
    expect(names(rebuilt.host)).not.toContain("Reopen");
    const link = rebuilt.host.querySelector<HTMLAnchorElement>('[data-focus-key="row:s1:rebuilt-into"]')!;
    expect(link.getAttribute("href")).toBe("/d/n1");
    expect(link.textContent).toBe("Open the new Critique");
    // A long title is cut on a narrow row; the whole text is the tooltip (#721 4f).
    expect(link.getAttribute("title")).toBe("Open the new Critique");
  });

  it("pin_toggle: an outline Pin, or a filled pressed Unpin, from the page's pins; each posts its change", async () => {
    const pin = vi.fn().mockResolvedValue({});
    const doc = docView("a", { state: "draft" });
    const off = mount(row({ documents: [doc] }), { pin: { workItemId: "w1", pinned: new Set() } }, { pin });
    const b = off.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:pin-a"]')!;
    expect(b.type).toBe("button");
    expect(b.getAttribute("aria-label")).toBe("Pin");
    expect(b.title).toBe("Pin");
    expect(b.getAttribute("aria-pressed")).toBe("false");
    expect(b.querySelector("svg")?.getAttribute("fill")).toBe("none");
    b.click();
    await flush();
    expect(pin).toHaveBeenCalledWith("a", "w1", true);
    const on = mount(row({ documents: [doc] }), { pin: { workItemId: "w1", pinned: new Set(["a"]) } }, { pin });
    const u = on.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:pin-a"]')!;
    expect(u.getAttribute("aria-label")).toBe("Unpin");
    expect(u.title).toBe("Unpin");
    expect(u.getAttribute("aria-pressed")).toBe("true");
    expect(u.querySelector("svg")?.getAttribute("fill")).toBe("currentColor");
    u.click();
    await flush();
    expect(pin).toHaveBeenCalledWith("a", "w1", false);
    // No issue to pin to: no button.
    expect(mount(row({ documents: [doc] })).host.querySelector('[data-focus-key="row:s1:pin-a"]')).toBeNull();
  });

  it("resume_stage_button: Resume stage only when the row says so, then refreshes; a coding run's refusal is plain", async () => {
    const failed = { runId: "r1", agentId: "a1", status: "failed" };
    expect(mount(row({ runFailed: failed })).host.querySelector('[data-focus-key="row:s1:resume"]')).toBeNull();
    const resume = vi.fn().mockResolvedValue({ runId: "r2" });
    const m = mount(row({ runFailed: failed, canResume: true }), {}, { resume });
    expect(m.host.querySelector(".w-flag-failed")?.textContent).toContain("Run failed");
    m.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:resume"]')!.click();
    await flush();
    expect(resume).toHaveBeenCalledWith("s1");
    expect(m.refresh).toHaveBeenCalled();
    const refused = vi.fn().mockRejectedValue(new ApiError("resume_coding_unsupported", 409));
    const m2 = mount(row({ runFailed: failed, canResume: true }), {}, { resume: refused });
    m2.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:resume"]')!.click();
    await flush();
    await flush();
    expect(m2.host.querySelector(".w-error")?.textContent).toMatch(/can't be resumed/);
  });

  it("Input changed is a chip with its count; Dismiss flag is in the document's popover footer, not on the row", async () => {
    const clearInputChange = vi.fn().mockResolvedValue({});
    // Opening the popover loads its list; an empty one is enough here.
    const inputChanges = vi.fn().mockResolvedValue({ groups: [] });
    const m = mount(
      row({
        inputChanged: true,
        inputChangeCount: 2,
        documents: [docView("a", { inputChanged: true, inputChangeCount: 2 })],
      }),
      {},
      { clearInputChange, inputChanges },
    );
    const rowChip = m.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:inputs"]')!;
    expect(rowChip.textContent).toBe("Input changed · 2");
    // No standalone Dismiss flag on the row.
    expect([...m.host.querySelectorAll("li > button, .w-flag-input > button")].map((b) => b.textContent)).not.toContain(
      "Dismiss flag",
    );
    // The set's footer says where to dismiss.
    expect(rowChip.parentElement?.querySelector(".ic-foot")?.textContent).toBe("Dismiss it on each document below.");
    const docChip = m.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:inputs-a"]')!;
    expect(docChip.textContent).toBe("Input changed · 2");
    docChip.click();
    const dismiss = docChip.parentElement!.querySelector<HTMLButtonElement>(".ic-foot button")!;
    expect(dismiss.textContent).toBe("Dismiss flag");
    dismiss.click();
    await flush();
    expect(clearInputChange).toHaveBeenCalledWith("a");
  });

  it("spot check: Agree marks it OK, Reopen reopens the document", async () => {
    const spotCheckOk = vi.fn().mockResolvedValue({ ok: true });
    const reopen = vi.fn().mockResolvedValue({});
    const r = row({
      ask: "spot_check",
      spotChecks: [{ id: "sc1", documentId: "a" }],
      documents: [docView("a", { state: "approved" })],
    });
    const m = mount(r, {}, { spotCheckOk, reopen });
    expect(m.host.querySelector(".w-spot")?.textContent).toContain("Spot check");
    m.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:spot-ok-sc1"]')!.click();
    await flush();
    expect(spotCheckOk).toHaveBeenCalledWith("sc1");
    const m2 = mount(r, {}, { spotCheckOk, reopen });
    m2.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:spot-reopen-sc1"]')!.click();
    await flush();
    expect(reopen).toHaveBeenCalledWith("a");
  });

  it("shows a gate's lock and tier", () => {
    expect(mount(row({ gate: true, gateTier: 2 })).host.querySelector(".w-gate")?.textContent).toBe("Gate · tier 2");
    expect(mount(row({ gate: true })).host.querySelector(".w-gate")?.textContent).toBe("Gate");
    expect(mount(row()).host.querySelector(".w-gate")).toBeNull();
  });

  it("a refused Resume says why in its own words: the router's start limit", async () => {
    const failed = { runId: "r1", agentId: "a1", status: "failed" };
    const resume = vi.fn().mockRejectedValue(new ApiError("review_route_limit", 409));
    const m = mount(row({ runFailed: failed, canResume: true }), {}, { resume });
    m.host.querySelector<HTMLButtonElement>('[data-focus-key="row:s1:resume"]')!.click();
    await flush();
    await flush();
    expect(m.host.querySelector(".w-error")?.textContent).toMatch(/most agents its router allows/);
    expect(workErrorMessage(new ApiError("run_failed", 502))).not.toBe(
      workErrorMessage(new ApiError("run_refused", 409)),
    );
  });
});

describe("kind icons (#721)", () => {
  const svgOf = (name: "page" | "design") => icon(name).outerHTML;
  const kindSvg = (el: Element | null) => el?.querySelector(".plan-kind")?.innerHTML;

  it("gives a lone design row the design icon and a lone document row the page icon", () => {
    const design = mount(row({ kind: "document", title: "Mock", documents: [docView("d", { kind: "design" })] }));
    const doc = mount(row({ kind: "document", title: "Note", documents: [docView("n")] }));
    expect(kindSvg(design.host.querySelector(".w-toggle"))).toBe(svgOf("design"));
    expect(kindSvg(doc.host.querySelector(".w-toggle"))).toBe(svgOf("page"));
    expect(design.host.querySelector(".plan-kind")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("marks each document in a set's list by kind, and leaves the set's own name bare", () => {
    const m = mount(
      row({ documents: [docView("a", { kind: "design" }), docView("b")], canArchive: false, archiveIds: [] }),
    );
    expect(m.host.querySelector(".w-toggle .plan-kind")).toBeNull();
    const items = [...m.host.querySelectorAll(".w-docs li")];
    expect(kindSvg(items[0])).toBe(svgOf("design"));
    expect(kindSvg(items[1])).toBe(svgOf("page"));
    // The tooltip is the whole link text (#721 FN): "<feature> · <title>".
    expect(items[0].querySelector("a")?.getAttribute("title")).toBe("Stories · Doc a (design)");
  });
});

describe("a Done projects row offers Reopen where its project page does (critic round 10)", () => {
  const project = (over: Partial<ProjectRowView> = {}): ProjectRowView => ({
    id: "chain-1",
    name: "order notes",
    issue: null,
    strip: { stages: [], children: [], done: true, here: null },
    waitingOn: "",
    updatedAt: "2026-11-29T11:00:00Z",
    href: "/d/?project=chain-1",
    ...over,
  });

  it("Reopen on an ended project's row reopens it and refreshes the list", async () => {
    const workState = vi.fn(() => Promise.resolve({}));
    const refresh = vi.fn();
    const li = renderProjectRow(project({ canReopen: true }), { ...nav, refresh }, { workState } as unknown as WorkApi);
    // Reopen project, as on its project page: the one reopen of an ended project (#721 R15 1.4, D7).
    const button = [...li.querySelectorAll("button")].find((b) => b.textContent === REOPEN_PROJECT_TEXT);
    expect(button).toBeDefined();
    expect(button!.className).toBe("pill");
    // Top right of the row, on the name's line (as on the project page and the Done tab), not a line of its own.
    expect(button!.closest(".p-head")).not.toBeNull();
    button!.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(workState).toHaveBeenCalledWith({ work: "chain-1" }, "open");
    expect(refresh).toHaveBeenCalled();
  });

  it("no Reopen on a project still open, or without an api (a share link)", () => {
    const label = REOPEN_PROJECT_TEXT;
    const has = (li: HTMLLIElement) => [...li.querySelectorAll("button")].some((b) => b.textContent === label);
    expect(has(renderProjectRow(project(), nav, {} as WorkApi))).toBe(false);
    expect(has(renderProjectRow(project({ canReopen: true }), nav))).toBe(false);
  });

  it("a project's name reads as words, as on its project page; an issue's title is kept as written", () => {
    const name = (li: HTMLLIElement) => li.querySelector(".p-name")?.textContent;
    expect(name(renderProjectRow(project({ name: "round15-loyalty-points-directions" }), nav))).toBe(
      "round15 loyalty points directions",
    );
    expect(
      name(
        renderProjectRow(
          project({ name: "Lead-to-cash", issue: { key: "PROJ-1", provider: "jira" } as ProjectRowView["issue"] }),
          nav,
        ),
      ),
    ).toBe("Lead-to-cash");
  });
});

describe("rowDisplayName (#721 step C)", () => {
  it("names a row as the Work index does: the feature and stage, else the set name in words", async () => {
    const { rowDisplayName } = await import("./work-rows.js");
    expect(rowDisplayName(row({ title: "r-critique", stage: "Critique", feature: "saved card reminders" }))).toBe(
      "saved card reminders · Critique",
    );
    expect(rowDisplayName(row({ title: "card-on-file-checkout", stage: null }))).toBe("card on file checkout");
  });
});

describe("markDoneButton weight (#721 step C)", () => {
  it("is a whole pill only at the project page's head; on rows and cards it stays quiet", async () => {
    const { markDoneButton } = await import("./work-rows.js");
    expect(markDoneButton("chain", "k", () => undefined).className).not.toContain("pill");
    expect(markDoneButton("chain", "k", () => undefined, true).className).toContain("pill neutral");
  });
});

describe("Park and Stop dialogs (#721 step C)", () => {
  it("Park confirms in the primary style (Unpark undoes it); Stop in red", async () => {
    const { workStateDialog } = await import("./work-rows.js");
    // jsdom has no modal dialogs: open it as a plain one.
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    document.body.replaceChildren();
    workStateDialog({} as never, { setId: "s" }, "parked", "gift wrap · Directions", () => undefined);
    expect(document.querySelector("button[type=submit]")?.className).toBe("pill primary");
    document.body.replaceChildren();
    workStateDialog({} as never, { setId: "s" }, "stopped", "gift wrap · Directions", () => undefined);
    expect(document.querySelector("button[type=submit]")?.className).toBe("pill danger");
    document.body.replaceChildren();
  });

  it("Stop on the last open stage, or an issue, says it ends the project; otherwise it moves to Stopped (#721 R15 1.4, D7)", async () => {
    const { workStateDialog } = await import("./work-rows.js");
    const { stopDialogText } = await import("../../core/work/work-state-wording.js");
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    const said = () => document.querySelector("dialog")?.textContent ?? "";
    for (const [target, ends, expected] of [
      [{ setId: "s" }, false, stopDialogText(false)],
      [{ setId: "s" }, true, stopDialogText(true)],
      [{ workItemId: "w" }, false, stopDialogText(true)],
    ] as const) {
      document.body.replaceChildren();
      workStateDialog({} as never, target, "stopped", "gift wrap · Critique", () => undefined, ends);
      expect(said()).toContain(expected);
      expect(said()).not.toContain("It moves to Done until");
    }
    document.body.replaceChildren();
  });
});

describe("one reopen on an ended project (#721 R15 1.4, D7)", () => {
  it("the project page's stage rows offer no Reopen of their own; Unpark stays", () => {
    const names = (el: HTMLElement) =>
      [...el.querySelectorAll(".w-actions button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    const stopped = mount(row({ workState: "stopped", workStateReason: "Not needed" }), { projectReopen: true });
    expect(names(stopped.host)).not.toContain("Reopen");
    expect(names(stopped.host)).not.toContain("Stop…");
    const parked = mount(row({ workState: "parked", workStateReason: "Later" }), { projectReopen: true });
    expect(names(parked.host)).toContain("Unpark");
  });
});
