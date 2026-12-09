// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { Api, DocumentPayload, ThreadView } from "./api.js";
import { CommentsUI, commentsByText, isSent } from "./comments-ui.js";
import type { AnchorSurface } from "./surface.js";
import {
  alreadyInText,
  CLOSED_OPEN_COMMENTS_TEXT,
  quotesComment,
  RESOLVE_HELP_TEXT,
  SEND_AGAIN_TEXT,
  sendAgainConfirmText,
  sendFromNextText,
  SEND_INSTRUCTION_LABEL,
  sentToAgentText,
} from "../../core/documents/input-thread-words.js";

const thread = (id: string, status = "open"): ThreadView => ({
  id,
  number: Number(id),
  status,
  sentAt: null,
  startedByMe: true,
  anchor: { type: "text", quote: `q${id}`, prefix: "", suffix: "" },
  comments: [
    {
      id: `c${id}`,
      author: { kind: "member", name: "Ana" },
      body: "Hi",
      createdAt: new Date().toISOString(),
      editedAt: null,
      mine: true,
    },
  ],
});

function setup(threads: ThreadView[]) {
  document.body.replaceChildren(); // each test reads only its own dialog
  let handlers!: Parameters<AnchorSurface["connect"]>[0];
  const surface: AnchorSurface = {
    draft: vi.fn(() => ({ anchor: { type: "text" as const, quote: "new", prefix: "", suffix: "" }, quote: "new" })),
    mark: vi.fn(),
    point: vi.fn(() => ({ x: 10, y: 10 })),
    reveal: vi.fn(),
    label: (t) => ("quote" in t ? `“${t.quote}”` : `“${(t.anchor as { quote: string }).quote}”`),
    connect: (h) => {
      handlers = h;
    },
    suspend: vi.fn(),
    emptyHint: () => "Press C to comment.",
    keysHint: () => "C: new comment",
    isMark: (target) => !!target.closest(".fake-mark"),
    located: vi.fn(() => true),
  };
  const el = () => document.body.appendChild(document.createElement("div"));
  const api = {
    mentions: async () => ({ candidates: [] }),
    load: async () => payload,
    createThread: vi.fn(),
  } as unknown as Api;
  const payload = {
    document: { canSend: false },
    me: { kind: "member", name: "Ana", access: "comment" },
    threads,
    mentionedGuests: [],
  } as unknown as DocumentPayload;
  const ui = new CommentsUI(
    { api, surface, stage: el(), page: el(), panel: el(), count: el(), onViewer: () => undefined },
    payload.me,
  );
  ui.apply(payload);
  return { ui, surface, api, payload, handlers: () => handlers };
}

describe("CommentsUI with a surface", () => {
  it("passes every thread; the surface filters", () => {
    const { surface, handlers } = setup([thread("1"), thread("2", "resolved")]);
    const last = vi.mocked(surface.mark).mock.calls.at(-1)![0];
    expect(last.threads.map((t) => t.id)).toEqual(["1", "2"]); // the surface hides resolved marks itself
    handlers().activate("1");
    expect(document.querySelector(".cpop")).not.toBeNull();
    expect(document.querySelector(".cpop")!.textContent).toContain("“q1”");
  });

  it("starts a draft from the surface and closes on Escape", () => {
    const { ui, surface } = setup([]);
    ui.startComment();
    expect(surface.draft).toHaveBeenCalled();
    expect(vi.mocked(surface.mark).mock.calls.at(-1)![0].draft).toMatchObject({ quote: "new" });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.querySelector(".cpop")).toBeNull();
  });

  it("shows the surface's reason when there is nothing to comment on", () => {
    const { ui, surface } = setup([]);
    vi.mocked(surface.draft).mockReturnValueOnce("Select some words to comment on (up to 10,000 characters).");
    ui.startComment();
    expect(document.body.textContent).toContain("Select some words");
  });

  it("suspends the surface and starts no draft while suspended", () => {
    const { ui, surface } = setup([]);
    ui.suspend(true);
    expect(surface.suspend).toHaveBeenCalledWith(true);
    ui.startComment();
    expect(surface.draft).not.toHaveBeenCalled();
    expect(document.querySelector(".cpop")).toBeNull();
    ui.suspend(false);
    expect(surface.suspend).toHaveBeenLastCalledWith(false);
  });

  it("takes the panel's how-to text and key help from the surface", () => {
    const { ui } = setup([]);
    ui.render();
    expect(document.body.textContent).toContain("No open comments. Press C to comment.");
    expect(document.body.textContent).toContain("C: new comment · J / K: next / previous · Esc: close");
    expect(document.body.textContent).not.toContain("Select some text");
  });

  it("on a replaced document, says once where to comment instead, linking the newer document (#721 RC)", () => {
    const { ui, payload } = setup([thread("1"), thread("2")]);
    const panelText = () => document.querySelectorAll(".tp-replaced");
    expect(panelText()).toHaveLength(0);
    // Replaced, but the newer document is not readable: the server sends no replacedBy, and nothing is said.
    ui.apply({ ...payload, review: { state: "replaced", replacedBy: null } } as unknown as DocumentPayload);
    expect(panelText()).toHaveLength(0);
    ui.apply({
      ...payload,
      review: { state: "replaced", replacedBy: { id: "n1", title: "Critique <b>x</b>" } },
    } as unknown as DocumentPayload);
    expect(panelText()).toHaveLength(1);
    const note = panelText()[0];
    expect(note.textContent).toBe(
      "This document was replaced by Critique <b>x</b>. Comment there: comments here stay on this document and are not sent to anyone working on it.",
    );
    expect(note.querySelector("a")?.getAttribute("href")).toBe("/d/n1");
    expect(note.querySelector("b")).toBeNull();
    // Carried into a later stage by the loop (#721 CI): its own lead and tail (its comments are listed there).
    ui.apply({
      ...payload,
      review: { state: "replaced", replacedBy: { id: "n1", title: "Critique", carried: true } },
    } as unknown as DocumentPayload);
    expect(panelText()[0].textContent).toBe(
      "This stage was carried into Critique. While it links here, open comments on this document, new ones too, are listed there under Comments on inputs, where its owner or a writer can send them to its agent.",
    );
    // Reopened (no longer replaced): gone.
    ui.apply({ ...payload, review: { state: "in_review", replacedBy: null } } as unknown as DocumentPayload);
    expect(panelText()).toHaveLength(0);
  });

  it("asks the surface whether a thread is located, never for its point, when drawing the panel", () => {
    const { surface } = setup([thread("1")]);
    expect(surface.located).toHaveBeenCalledWith("1");
    expect(surface.point).not.toHaveBeenCalled();
  });

  it("keeps the popover open on a mousedown on one of the surface's marks", () => {
    const { handlers } = setup([thread("1")]);
    handlers().activate("1");
    const mark = document.body.appendChild(document.createElement("button"));
    mark.className = "fake-mark";
    mark.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(document.querySelector(".cpop")).not.toBeNull();
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(document.querySelector(".cpop")).toBeNull();
  });

  it("offers Send to agent on a reply; ticked, the reply is posted and then the thread is sent", async () => {
    const { api, payload, ui, handlers } = setup([thread("1"), thread("2", "resolved")]);
    (payload as { document: { canSend: boolean } }).document.canSend = true;
    const calls: string[] = [];
    Object.assign(api, {
      reply: vi.fn(async (id: string) => void calls.push(`reply ${id}`)),
      send: vi.fn(async (ids: string[]) => void calls.push(`send ${ids.join(",")}`)),
    });
    ui.apply(payload);
    const sendBox = () => document.querySelector<HTMLLabelElement>(".cpop label:has(input[data-send])");
    handlers().activate("2");
    expect(sendBox()?.hidden ?? true).toBe(true); // a resolved thread is not sent
    handlers().activate("1");
    expect(sendBox()?.hidden).toBe(false);
    const pop = document.querySelector(".cpop")!;
    pop.querySelector("textarea")!.value = "Still too long";
    pop.querySelector<HTMLInputElement>("input[data-send]")!.checked = true;
    pop.querySelector<HTMLButtonElement>("button.primary")!.click();
    await vi.waitFor(() => expect(calls).toEqual(["reply 1", "send 1"]));
  });

  it("a reply without the box ticked is only a reply; an edit never offers Send to agent", async () => {
    const { api, payload, ui, handlers } = setup([thread("1")]);
    (payload as { document: { canSend: boolean } }).document.canSend = true;
    const reply = vi.fn(async () => undefined);
    const send = vi.fn(async () => undefined);
    Object.assign(api, { reply, send, editComment: vi.fn(async () => undefined) });
    ui.apply(payload);
    handlers().activate("1");
    const pop = document.querySelector(".cpop")!;
    pop.querySelector("textarea")!.value = "Thanks";
    pop.querySelector<HTMLButtonElement>("button.primary")!.click();
    await vi.waitFor(() => expect(reply).toHaveBeenCalled());
    expect(send).not.toHaveBeenCalled();
  });

  it("a sent thread reads working until the agent replies, then replied", () => {
    const sentAt = new Date(Date.now() - 60_000).toISOString();
    const waiting: ThreadView = { ...thread("1"), sentAt };
    const answered: ThreadView = {
      ...thread("2"),
      sentAt,
      comments: [
        ...thread("2").comments,
        {
          id: "c2b",
          author: { kind: "agent", name: "Agent" },
          body: "Done",
          createdAt: new Date().toISOString(),
          editedAt: null,
          mine: false,
        },
      ],
    };
    const { ui, handlers } = setup([waiting, answered]);
    ui.render();
    const chips = [...document.querySelectorAll(".chip.sent")].map((c) => c.textContent);
    expect(chips).toEqual(["✦ working", "✦ replied"]);
    handlers().activate("1");
    expect(document.querySelector(".cpop .status.sent")?.textContent).toBe("Sent to agent");
    handlers().activate("2");
    expect(document.querySelector(".cpop .status.sent")?.textContent).toBe("Agent replied");
  });

  it("@agent: the @-list offers the agent first, and picking or typing it ticks Send to agent", async () => {
    const { api, payload, ui, handlers } = setup([thread("1")]);
    Object.assign(payload.document, { canSend: true, agentName: "epic-writer" });
    Object.assign(payload.me, { access: "write" });
    ui.apply(payload);
    handlers().activate("1");
    const pop = document.querySelector(".cpop")!;
    const ta = pop.querySelector("textarea")!;
    const box = pop.querySelector<HTMLInputElement>("input[data-send]")!;
    expect(box.closest("label")!.textContent).toBe("Send to agent (or type @agent)");
    ta.value = "@ag";
    ta.setSelectionRange(3, 3);
    ta.dispatchEvent(new Event("input"));
    const first = pop.querySelector(".suggest [role=option]")!;
    expect(first.textContent).toContain("agent · send to the document's agent");
    expect(first.textContent).not.toContain("epic-writer");
    first.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(ta.value).toBe("@agent ");
    expect(box.checked).toBe(true);
    // Unticking after @agent is the person's choice; typing more does not tick it again.
    box.checked = false;
    ta.value = "@agent shorter";
    ta.dispatchEvent(new Event("input"));
    expect(box.checked).toBe(false);
    void api;
  });

  it("a typed @agent ticks the box; where sending is not possible, the comment posts with a not-sent note", async () => {
    const sendable = setup([thread("1")]);
    Object.assign(sendable.payload.document, { canSend: true });
    sendable.ui.apply(sendable.payload);
    sendable.handlers().activate("1");
    let pop = document.querySelector(".cpop")!;
    pop.querySelector("textarea")!.value = "@agent make it shorter";
    pop.querySelector("textarea")!.dispatchEvent(new Event("input"));
    expect(pop.querySelector<HTMLInputElement>("input[data-send]")!.checked).toBe(true);

    const locked = setup([thread("1")]);
    const reply = vi.fn(async () => undefined);
    const send = vi.fn(async () => undefined);
    Object.assign(locked.api, { reply, send });
    locked.handlers().activate("1");
    pop = document.querySelector(".cpop")!;
    pop.querySelector("textarea")!.value = "@agent make it shorter";
    pop.querySelector<HTMLButtonElement>("button.primary")!.click();
    await vi.waitFor(() => expect(document.querySelector(".cpop")?.textContent).toContain("not sent to the agent"));
    expect(reply).toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("finds a thread created before a failed send by its anchor, not its label", async () => {
    const element = (path: string) => ({
      type: "element" as const,
      board: "home",
      path,
      tag: "p",
      words: "Same words",
      dx: 0.5,
      dy: 0.5,
    });
    const other: ThreadView = { ...thread("1"), anchor: element("main:nth-of-type(1)>p:nth-of-type(1)") };
    const { ui, surface, api, payload } = setup([]);
    (payload as { document: { canSend: boolean } }).document.canSend = true;
    ui.apply(payload);
    const mine = element("main:nth-of-type(1)>p:nth-of-type(2)");
    vi.mocked(surface.draft).mockReturnValueOnce({ anchor: mine, quote: "Same words" });
    // Both threads have the same label; only the anchor tells them apart.
    surface.label = () => "“Same words” · Home";
    const created: ThreadView = { ...thread("2"), anchor: mine };
    vi.mocked(api.createThread).mockImplementationOnce(async () => {
      (payload as { threads: ThreadView[] }).threads = [other, created];
      const { ApiError } = await import("./api.js");
      throw new ApiError("document_agent_unavailable", 409);
    });
    ui.startComment();
    const pop = document.querySelector(".cpop")!;
    pop.querySelector("textarea")!.value = "Hello";
    pop.querySelector<HTMLInputElement>("input[data-send]")!.checked = true;
    pop.querySelector<HTMLButtonElement>("button.primary")!.click();
    await vi.waitFor(() => expect(document.querySelector(".cpop")?.textContent).toContain("#2 on"));
  });
});

describe("CommentsUI: one person's threads", () => {
  it("showBy lists only the threads holding the comments counted for that reviewer, any state, until Show all", () => {
    // Two people named Lee (or a guest shown as "Lee (guest)"): the filter goes by the counted comment ids, not names.
    const by = (id: string, name: string, status = "open"): ThreadView => {
      const t = thread(id, status);
      return { ...t, comments: t.comments.map((c) => ({ ...c, author: { kind: "member" as const, name } })) };
    };
    const { ui } = setup([by("1", "Lee"), by("2", "Sam"), by("3", "Lee", "resolved"), by("4", "Lee")]);
    ui.showBy({ name: "Lee", commentIds: ["c1", "c3"] });
    const panelText = () => document.body.textContent ?? "";
    expect(panelText()).toContain("Comments by Lee on this version");
    expect(panelText()).toContain("q1");
    expect(panelText()).toContain("q3");
    expect(panelText()).not.toContain("q2");
    expect(panelText()).not.toContain("q4");
    [...document.querySelectorAll("button")].find((b) => b.textContent === "Show all")!.click();
    expect(panelText()).not.toContain("Comments by Lee");
    expect(panelText()).toContain("q4");
    expect(panelText()).toContain("q2");
  });

  it("past the cap, says it shows the newest of them", () => {
    expect(commentsByText("Lee", 200, 250)).toBe("Comments by Lee on this version (the newest 200 of 250)");
    expect(commentsByText("Lee", 3, 3)).toBe("Comments by Lee on this version");
    const { ui } = setup([thread("1"), thread("2")]);
    ui.showBy({ name: "Lee", commentIds: ["c1"], total: 2 });
    expect(document.body.textContent).toContain("Comments by Lee on this version (the newest 1 of 2)");
  });
});

describe("CommentsUI: #721 fix round (document page)", () => {
  const writer = (threads: ThreadView[], extra: Partial<DocumentPayload> = {}) => {
    const s = setup(threads);
    const api = s.api as unknown as Record<string, unknown>;
    api.send = vi.fn(() => Promise.resolve({ runId: "r1", status: "queued" }));
    api.sendInputThreads = vi.fn(() => Promise.resolve({}));
    const payload = {
      ...s.payload,
      document: { canSend: true, title: "Critique", agentName: "loop-critic" },
      version: {
        number: 2,
        format: "markdown",
        markdown: "# Critique\n\nThe card ignores screen-reader users entirely.\n",
      },
      me: { kind: "member", name: "Ana", access: "write" },
      ...extra,
    } as unknown as DocumentPayload;
    api.load = async () => payload;
    s.ui.apply(payload);
    return {
      ...s,
      payload,
      send: api.send as ReturnType<typeof vi.fn>,
      sendInput: api.sendInputThreads as ReturnType<typeof vi.fn>,
    };
  };
  const button = (name: string | RegExp) =>
    [...document.querySelectorAll("button")].find((b) =>
      typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent ?? ""),
    );

  it("names the comment's ⋯ button by its number (E7), and says what Resolve does (D6)", () => {
    const { handlers } = setup([thread("3")]);
    handlers().activate("3");
    const menu = document.querySelector<HTMLButtonElement>('.cpop button[data-act="menu"]');
    expect(menu?.getAttribute("aria-label")).toBe("More actions for comment #3");
    const resolve = document.querySelector<HTMLButtonElement>(".cpop .resolvebtn")!;
    expect(resolve.title).toBe(RESOLVE_HELP_TEXT);
    const help = document.getElementById(resolve.getAttribute("aria-describedby")!);
    expect(help?.textContent).toBe(RESOLVE_HELP_TEXT);
  });

  it("Send selected opens a confirm with the threads and a note box; Send passes the note; then says it was sent (E1)", async () => {
    const { send } = writer([thread("1"), thread("2")]);
    // Each tick redraws the panel: ask for the boxes again.
    for (const n of [0, 1]) document.querySelectorAll<HTMLInputElement>(".tp-row input[type=checkbox]")[n].click();
    button(/^✦ Send selected to agent \(2\)$/)!.click();
    // Nothing is sent until Send.
    expect(send).not.toHaveBeenCalled();
    const confirm = document.querySelector(".tp-send-confirm")!;
    expect(confirm.querySelector("h4")?.textContent).toBe("Send 2 comments to this document's agent:");
    expect([...confirm.querySelectorAll("li")].map((l) => l.textContent)).toEqual(["#1 “q1”", "#2 “q2”"]);
    const note = confirm.querySelector("textarea")!;
    expect(note.getAttribute("aria-label")).toBe(SEND_INSTRUCTION_LABEL);
    note.value = "Keep it short";
    note.dispatchEvent(new Event("input"));
    button("Send")!.click();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith(["1", "2"], "Keep it short"));
    await vi.waitFor(() => expect(document.querySelector(".tp-sent-note")?.textContent).toBe(sentToAgentText(2)));
    expect(document.querySelector(".tp-send-confirm")).toBeNull();
  });

  it("Cancel closes the confirm and sends nothing (E1)", () => {
    const { send } = writer([thread("1")]);
    document.querySelector<HTMLInputElement>(".tp-row input[type=checkbox]")!.click();
    button(/^✦ Send selected/)!.click();
    button("Cancel")!.click();
    expect(document.querySelector(".tp-send-confirm")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("marks an input comment this document already quotes, and asks before sending it again (E13)", async () => {
    const quoted = {
      id: "it1",
      number: 4,
      createdAt: new Date().toISOString(),
      input: { id: "in1", title: "Directions overview", kind: "document" as const },
      place: "“card”",
      comments: [
        {
          id: "ic1",
          author: { kind: "member" as const, name: "Lee" },
          body: "The card ignores screen-reader users entirely.",
          createdAt: new Date().toISOString(),
          editedAt: null,
          mine: false,
        },
      ],
    };
    const fresh = {
      ...quoted,
      id: "it2",
      number: 5,
      comments: [{ ...quoted.comments[0], id: "ic2", body: "Add a map." }],
    };
    const { sendInput } = writer([], {
      inputThreads: { threads: [quoted, fresh], total: 2, sendRefused: null },
    });
    const rows = [...document.querySelectorAll<HTMLElement>(".tp-input")];
    expect(rows[0].querySelector(".tp-already-in")?.textContent).toBe(alreadyInText("Critique"));
    expect(rows[1].querySelector(".tp-already-in")).toBeNull();
    rows[0].querySelector<HTMLButtonElement>(".tp-input-acts button")!.click();
    expect(sendInput).not.toHaveBeenCalled();
    expect(document.querySelector(".tp-send-again p")?.textContent).toBe(sendAgainConfirmText("Critique"));
    button(SEND_AGAIN_TEXT)!.click();
    await vi.waitFor(() => expect(sendInput).toHaveBeenCalledWith(["it1"]));
  });

  it("a closed document with open comments says where to send them from, on the page and the comment (E6)", () => {
    const s = setup([thread("1")]);
    const closedNote = document.body.appendChild(document.createElement("div"));
    const ui = new CommentsUI(
      {
        api: s.api,
        surface: s.surface,
        stage: document.body.appendChild(document.createElement("div")),
        page: document.body.appendChild(document.createElement("div")),
        panel: document.body.appendChild(document.createElement("div")),
        count: document.body.appendChild(document.createElement("div")),
        onViewer: () => undefined,
        closedNote,
      },
      s.payload.me,
    );
    const closed = { state: "approved", replacedBy: null } as unknown as DocumentPayload["review"];
    ui.apply({ ...s.payload, review: closed, nextStage: { id: "n1", title: "Critique" } });
    expect(closedNote.hidden).toBe(false);
    expect(closedNote.textContent).toBe(`${CLOSED_OPEN_COMMENTS_TEXT} ${sendFromNextText("Critique")}`);
    expect(closedNote.querySelector("a")?.getAttribute("href")).toBe("/d/n1?tab=comments#comments-on-inputs");
    // Only open comments: all resolved, nothing to say.
    ui.apply({
      ...s.payload,
      review: closed,
      threads: [thread("1", "resolved")],
      nextStage: { id: "n1", title: "Critique" },
    });
    expect(closedNote.hidden).toBe(true);
    // An open v2 in review with open comments and a Next (#721 R8-1): not closed, so no closed banner.
    const open = { state: "in_review", replacedBy: null } as unknown as DocumentPayload["review"];
    ui.apply({ ...s.payload, review: open, nextStage: { id: "n1", title: "Critique" } });
    expect(closedNote.hidden).toBe(true);
  });
});

describe("quotesComment (#721 E13)", () => {
  it("finds the whole comment or one long sentence of it, ignoring case, spacing and Markdown marks", () => {
    const doc = "## Points\n\n> **The card ignores screen-reader users** entirely, says Lee.\n";
    expect(quotesComment(doc, "the card ignores   screen-reader users")).toBe(true);
    expect(quotesComment(doc, "Nice work. The card ignores screen-reader users entirely. Fix it?")).toBe(true);
    expect(quotesComment(doc, "Add a map.")).toBe(false);
    // Too short to tell.
    expect(quotesComment(doc, "card")).toBe(false);
  });
});

describe("CommentsUI: resolved threads say who and where, empty filters hide (#721 R16 4.4, 4.5)", () => {
  const resolved = (id: string, resolution: ThreadView["resolution"]): ThreadView => ({
    ...thread(id, "resolved"),
    resolution,
  });
  it("with nothing open: one line counting the resolved ones, and Show opens them", () => {
    setup([resolved("1", { by: "Frank Owner", usedIn: 2 }), resolved("2", { by: null, usedIn: 2 })]);
    const text = () => document.body.textContent ?? "";
    expect(text()).toContain("Nothing open · 2 resolved");
    [...document.querySelectorAll("button")].find((b) => b.textContent === "Show")!.click();
    expect(text()).toContain("Resolved by Frank Owner · used in v2");
    expect(text()).toContain("Used in v2: resolved when v2 was written");
  });
  it("no filter chip with nothing in it, Open and All aside: never 'Sent to agent 0'", () => {
    setup([thread("1"), resolved("2", { by: "Frank Owner", usedIn: null })]);
    const chips = [...document.querySelectorAll(".tp-filters button")].map((b) => b.textContent);
    expect(chips).toEqual(["Open 1", "All 2", "Resolved 1", "Mine 2"]);
    setup([thread("1")]);
    expect([...document.querySelectorAll(".tp-filters button")].map((b) => b.textContent)).toEqual([
      "Open 1",
      "All 1",
      "Mine 1",
    ]);
  });
  it("an input thread sent on from another document counts as sent (Sent to agent lists it)", () => {
    const sentOn: ThreadView = {
      ...resolved("2", { by: null, usedIn: 3 }),
      broughtInto: [{ documentId: "d2", title: "Critique", number: 2, agentName: "critic" }],
    };
    expect(isSent(sentOn)).toBe(true);
    expect(isSent(thread("1"))).toBe(false);
    setup([thread("1"), sentOn]);
    expect([...document.querySelectorAll(".tp-filters button")].map((b) => b.textContent)).toContain("Sent to agent 1");
  });
});
