/**
 * "Parts of this feature": the one list left of the document page (and atop the design viewer's left panel). For a
 * document in a project's stage (DocumentPayload.parts), each stage in order: its mark (✓ done, ● current, ○ not
 * run), label, "(optional)" when its stage list says so, and the state model's words for it on a second line, with
 * the documents of its set nested under it. The current stage is open, the others folded (a disclosure each, kept for
 * this page only). For a set in no project ("Documents in this set"), its documents the same way, with no stages.
 *
 * Each document row is one link: its kind (Document or Design), title and, on a second line, its review state
 * (the server's, from states/words.ts); removed ones (rejected, archived, taken out of a plan) are struck through and listed last; an
 * option chosen or rejected carries a mark. The page's own row is `aria-current="page"`. The links carry the side
 * panel's open tab (`?tab=`), so moving between documents keeps the reviewer on Review (or whichever tab they were
 * on). "Inputs · not counted" lists what the work was based on: the set's inputs (set-inputs.ts, opened with
 * `?set=<id>` so the input's page shows the list read-only, `asInput`) and the project's issue.
 *
 * A plan's groups of alternatives keep "Pick an option…" (the plan's pick step, here); an options stage that is
 * choosing links "Pick an option…" to its choose step (`?step=choose`). On a phone the list opens as a sheet from
 * partsSheetButton. Every string is set as text (dom.ts h()).
 */
import type { PartsDocument, PartsStage, PlanSetPayload, ProjectParts } from "../../core/plans/page-payload.js";
import { clear, h } from "./dom.js";
import { alternativeSets, choiceResult, chooseCandidates, optionSetWords, type SetKind } from "./review-model.js";
import { errorMessage, type ReviewAction } from "./api.js";
import { chooseStep, type ChooseStepState } from "./choose-ui.js";
import { icon } from "./icons.js";
import { workingText } from "./work-strip.js";

/** The plan each bar last rendered, for the Review tab's "Choose this option" checklist. */
const shown = new WeakMap<HTMLElement, PlanSetPayload | undefined>();

/** Posts a review action to another document of the plan (Api.reviewOf), for "Pick an option". */
export type PlanChooser = (documentId: string, body: ReviewAction) => Promise<unknown>;

interface PickState {
  /** The option set whose pick step is open (its family, as "layout-"), or none. */
  set: string | null;
  chosenId: string | null;
  step: ChooseStepState;
  busy: boolean;
  error: string;
  /** What the last choice did, shown under the bar until dismissed. */
  result: string | null;
}
const choosers = new WeakMap<HTMLElement, PlanChooser>();
const emptyPick = (): PickState => ({
  set: null,
  chosenId: null,
  step: { ticks: new Set(), note: "" },
  busy: false,
  error: "",
  result: null,
});
const picks = new WeakMap<HTMLElement, PickState>();

/** The parts list each host last rendered (the project's stages), for re-renders from inside the list. */
const partsShown = new WeakMap<HTMLElement, ProjectParts | null>();

/** Which stages are open, by stage key, per list: kept across live re-renders of this page only (never stored). */
const folds = new WeakMap<HTMLElement, Map<string, boolean>>();

/** The phone's "Parts of this feature ▸" button of each list (partsSheetButton). */
const sheetButtons = new WeakMap<HTMLElement, HTMLButtonElement>();

const rerender = (host: HTMLElement) => renderPlanBar(host, shown.get(host), partsShown.get(host) ?? null);

/** Turns on "Pick an option" in this bar (members only: a guest's bar never shows it). */
export function setPlanBarChooser(host: HTMLElement, chooser: PlanChooser): void {
  choosers.set(host, chooser);
  rerender(host);
}

const OPEN = new Set(["in_review", "changes_requested", "approved"]);

const kindOf = (plan: PlanSetPayload | undefined): SetKind => (plan?.kind === "options" ? "options" : "plan");

/** The documents a pick can choose between: still in the set, not plan.md, undecided or approved. */
function pickable(plan: PlanSetPayload): PlanSetPayload["documents"] {
  const options = kindOf(plan) === "options";
  return plan.documents.filter(
    (d) => !d.removed && (options || d.path !== "plan.md") && OPEN.has(d.reviewState) && d.versionNumber !== undefined,
  );
}

/** The option sets a pick can choose in (two or more of a set still open). */
const pickableSets = (plan: PlanSetPayload) => alternativeSets(pickable(plan), kindOf(plan));

/** The rail's pick step for one option set: which of the set to build, then the shared choose step for it. */
function pickPanel(
  host: HTMLElement,
  plan: PlanSetPayload,
  pick: PickState,
  chooser: PlanChooser,
  family: string,
): HTMLElement {
  const redraw = () => rerender(host);
  const kind = kindOf(plan);
  const choices = pickableSets(plan).find((s) => s.family === family)?.docs ?? [];
  const words = optionSetWords(family);
  const verb = kind === "options" ? "kept" : "built";
  const panel = h(
    "div",
    { class: "plan-pick rv-form", role: "group", aria: { label: words.pick } },
    h("h3", {}, `Which ${words.noun} should be ${verb}?`),
  );
  const radios = h("fieldset", { class: "rv-choose" }, h("legend", {}, kind === "options" ? "Keep" : "Build"));
  for (const d of choices) {
    const radio = h("input", {
      type: "radio",
      attrs: { name: `plan-pick-${family}` },
      onChange: () => {
        pick.chosenId = d.id;
        const asChosen = plan.documents.map((x) => ({ ...x, current: x.id === d.id }));
        pick.step = {
          ticks: new Set(
            chooseCandidates(asChosen, kind)
              .filter((c) => c.ticked)
              .map((c) => c.id),
          ),
          note: "",
        };
        redraw();
      },
    });
    radio.checked = pick.chosenId === d.id;
    radios.append(
      h(
        "label",
        { class: "rv-pick" },
        radio,
        h("span", {}, d.path),
        h("span", { class: "muted" }, ` · ${d.stateWords}`),
      ),
    );
  }
  panel.append(radios);
  const chosen = choices.find((d) => d.id === pick.chosenId);
  if (pick.error) panel.append(h("div", { class: "err", role: "alert" }, pick.error));
  const cancel = () => {
    picks.set(host, emptyPick());
    redraw();
  };

  if (!chosen) {
    panel.append(
      h(
        "p",
        { class: "muted" },
        `Pick the ${words.noun} to ${kind === "options" ? "keep" : "build"}; the others can then be rejected in the same step.`,
      ),
      h("div", { class: "rv-actions" }, h("button", { type: "button", class: "neutral", onClick: cancel }, "Cancel")),
    );
    return panel;
  }
  const asChosen = plan.documents.map((x) => ({ ...x, current: x.id === chosen.id }));
  const chosenApproved = chosen.reviewState === "approved";
  panel.append(
    chooseStep({
      chosenPath: chosen.path,
      chosenApproved,
      candidates: chooseCandidates(asChosen, kind),
      // Whether the chosen option's own approval completes it is not known here (its other reviewers). An option
      // set is never built, so there is no "ready to build" to say.
      readyAfter: (rejectIds) =>
        chosenApproved && kind === "plan"
          ? plan.documents.every((d) => d.removed || rejectIds.has(d.id) || d.reviewState === "approved")
          : null,
      ...(kind === "options" ? { keepText: "stays in the set" } : {}),
      state: pick.step,
      busy: pick.busy,
      onConfirm: (reject, note) => {
        pick.busy = true;
        pick.error = "";
        redraw();
        const ids = new Set(reject);
        chooser(chosen.id, {
          action: "choose",
          versionNumber: chosen.versionNumber!,
          reject,
          ...(note ? { note } : {}),
        }).then(
          // Say what happened here, in the bar; the chips update live from the documents' events.
          (out) => {
            const state = (out as { review?: { state?: string } } | undefined)?.review?.state;
            picks.set(host, {
              ...emptyPick(),
              result: choiceResult({
                chosenPath: chosen.path,
                chosenApproved: state === "approved",
                rejectedPaths: plan.documents.filter((d) => ids.has(d.id)).map((d) => d.path),
                waitingPaths: plan.documents
                  .filter((d) => d.id !== chosen.id && !d.removed && !ids.has(d.id) && d.reviewState !== "approved")
                  .map((d) => d.path),
                kind,
              }),
            });
            redraw();
          },
          (err: unknown) => {
            pick.busy = false;
            pick.error = errorMessage(err);
            redraw();
          },
        );
      },
      onCancel: cancel,
    }),
  );
  return panel;
}

/** The documents of the plan `host` shows now (empty when the page is not in a plan set). */
export function planDocumentsOf(host: HTMLElement): PlanSetPayload["documents"] {
  const plan = shown.get(host);
  // An input's page shows a set it is not in: none of its documents are this page's siblings.
  return plan && !plan.asInput ? plan.documents : [];
}

/** The kind of set `host` shows now: "options" for a native option set, else "plan". */
export function planKindOf(host: HTMLElement): SetKind {
  return kindOf(shown.get(host));
}

/** The list's name: a project's parts, or the documents of a set in no project. */
const listLabel = (project: boolean) => (project ? "Parts of this feature" : "Documents in this set");

/** A tracker's name as people write it. */
const TRACKER: Record<string, string> = { jira: "Jira", github: "GitHub" };

/** What a row in the list shows: one document. */
interface Row {
  title: string;
  kind: "document" | "design";
  /** Its state words, as the server wrote them (states/words.ts documentListWords); empty for none. */
  state: string;
  stateClass: string;
  removed: boolean;
  current: boolean;
  /** The page; empty for a guest (member routes): the row has no link. */
  pagePath: string;
  /** An option's mark: ✓ chosen, ✕ rejected. */
  mark?: "chosen" | "rejected";
  /** Opens with `?tab=` (the side panel's tab now): false for an input's link, which carries `?set=`. */
  keepTab?: boolean;
  /** A live run is writing it (PartsDocument.writing): the row pulses. */
  writing?: boolean;
}

/** An option's mark; its name is the row's state words, as the server wrote them. */
const MARK: Record<NonNullable<Row["mark"]>, string> = { chosen: "✓", rejected: "✕" };

/** One document: its kind (Document or Design), title and, on a second line, its state. The whole row is the link. */
function docRow(host: HTMLElement, r: Row): HTMLElement {
  const kind = h(
    "span",
    { class: "plan-kind", attrs: { role: "img" }, aria: { label: r.kind === "design" ? "Design" : "Document" } },
    icon(r.kind === "design" ? "design" : "page"),
  );
  const title = h(r.removed ? "s" : "span", { class: "plan-title" }, r.title);
  const mark = r.mark
    ? h("span", { class: `parts-opt-mark ${r.mark}`, title: r.state, aria: { label: r.state } }, MARK[r.mark])
    : null;
  const keep = r.keepTab !== false;
  const link = h(
    r.pagePath ? "a" : "span",
    {
      class: "plan-chip",
      attrs: {
        ...(r.pagePath ? { href: keep ? withTab(r.pagePath, host.dataset.sideTab) : r.pagePath } : {}),
        ...(r.current ? { "aria-current": "page" } : {}),
      },
      data: r.pagePath && keep ? { path: r.pagePath } : {},
    },
    h(
      "span",
      { class: "parts-doc-line" },
      kind,
      mark,
      title,
      // Decorative: the stage's working marker names who is writing.
      r.writing ? h("span", { class: "parts-doc-dot", aria: { hidden: "true" } }) : null,
    ),
    r.state ? h("span", { class: `plan-state ${r.stateClass}` }, r.state) : null,
  );
  const classes = `parts-doc${r.removed ? " removed" : ""}${r.current ? " current" : ""}${r.writing ? " writing" : ""}`;
  return h("li", { class: classes }, link);
}

/** Out of the set: taken out of it (a plan's removed document, a rejected option), or rejected or archived. */
const gone = (d: PlanSetPayload["documents"][number]) =>
  d.removed || d.reviewState === "rejected" || d.reviewState === "archived";

/** A plan bar document as a row: Rejected, Removed (taken out of the plan) or its review state. */
function setRow(d: PlanSetPayload["documents"][number], kind: SetKind, writing: ReadonlySet<string>): Row {
  const removed = gone(d);
  return {
    writing: writing.has(d.id),
    title: kind === "options" ? d.path : d.title,
    kind: d.kind,
    state: d.stateWords,
    stateClass: `state-${removed ? "removed" : d.reviewState}`,
    removed,
    current: d.current,
    pagePath: d.pagePath,
    ...(d.reviewState === "rejected" && d.option ? { mark: "rejected" as const } : {}),
  };
}

/** A project stage's document as a row. */
function partRow(d: PartsDocument): Row {
  return {
    title: d.option ?? d.title,
    kind: d.kind,
    state: d.stateWords,
    stateClass: `state-${d.removed ? "removed" : d.state}`,
    removed: d.removed,
    current: d.current,
    pagePath: d.pagePath,
    writing: d.writing,
    ...(d.chosen
      ? { mark: "chosen" as const }
      : d.option && d.state === "rejected"
        ? { mark: "rejected" as const }
        : {}),
  };
}

/**
 * The documents of the page's own set: plan.md first, each group of alternatives under its heading (with its Pick
 * button's slot), the other documents, then what left the set, struck through.
 */
function setDocs(
  host: HTMLElement,
  plan: PlanSetPayload,
  pickSlots: Map<string, HTMLElement>,
  writing: ReadonlySet<string> = new Set(),
): HTMLElement {
  const kind = kindOf(plan);
  const isPlanMd = (d: PlanSetPayload["documents"][number]) => kind === "plan" && d.path === "plan.md";
  const live = plan.documents.filter((d) => !gone(d));
  const sets = alternativeSets(
    live.filter((d) => !isPlanMd(d)),
    kind,
  );
  const inSets = new Set(sets.flatMap((s) => s.docs.map((d) => d.id)));
  const list = (docs: PlanSetPayload["documents"]) =>
    h("ul", { class: "plan-chips parts-docs" }, ...docs.map((d) => docRow(host, setRow(d, kind, writing))));
  const out = h("div", { class: "parts-set" });
  const planMd = live.filter(isPlanMd);
  if (planMd.length) out.append(list(planMd));
  for (const s of sets) {
    const slot = h("span", { class: "plan-pick-slot" });
    pickSlots.set(s.family, slot);
    out.append(
      h(
        "div",
        { class: "plan-group" },
        h("div", { class: "plan-group-head" }, h("h3", {}, optionSetWords(s.family).title), slot),
        list(s.docs),
      ),
    );
  }
  const others = live.filter((d) => !isPlanMd(d) && !inSets.has(d.id));
  const removed = plan.documents.filter(gone);
  // What left the set comes last, struck through (no fold: "you are here" is never hidden): under the last group of
  // alternatives when there is nothing else, so a rejected option sits after its siblings.
  const lastList = out.querySelector<HTMLElement>(".plan-group:last-child .parts-docs");
  if (!others.length && removed.length && sets.length && lastList) {
    lastList.append(...removed.map((d) => docRow(host, setRow(d, kind, writing))));
  } else if (others.length || removed.length) {
    const rest = list([...others, ...removed]);
    out.append(
      sets.length
        ? h(
            "div",
            { class: "plan-group" },
            h("div", { class: "plan-group-head" }, h("h3", {}, "Other documents")),
            rest,
          )
        : rest,
    );
  }
  return out;
}

const MARK_GLYPH: Record<PartsStage["mark"], string> = { done: "✓", progress: "●", partial: "◐", todo: "○" };

/** One stage: its mark, label and state words, with its documents nested under it (folded unless it is open). */
function stageRow(
  host: HTMLElement,
  st: PartsStage,
  n: number,
  plan: PlanSetPayload | undefined,
  pickSlots: Map<string, HTMLElement>,
): HTMLElement {
  const here = st.documents.some((d) => d.current);
  // The page's own stage lists its set as the plan bar knows it (removed documents, picks); others from the project.
  const writing = new Set(st.documents.filter((d) => d.writing).map((d) => d.id));
  const own = here && plan && !plan.asInput ? setDocs(host, plan, pickSlots, writing) : null;
  // What left the set is listed last, struck through.
  const ordered = [...st.documents.filter((d) => !d.removed), ...st.documents.filter((d) => d.removed)];
  const docs = own ?? h("ul", { class: "plan-chips parts-docs" }, ...ordered.map((d) => docRow(host, partRow(d))));
  const hasDocs = own !== null || st.documents.length > 0;
  const open = folds.get(host)?.get(st.key) ?? (st.here || here);
  const id = `parts-stage-${n}`;
  docs.id = id;
  docs.hidden = !open;
  const label = h(
    "span",
    { class: "parts-stage-label", title: st.label ?? "" },
    st.label ?? `Stage ${n + 1}`,
    st.optional ? h("span", { class: "parts-optional" }, " (optional)") : null,
  );
  const mark = h("span", { class: `parts-mark mark-${st.mark}`, aria: { hidden: "true" } }, MARK_GLYPH[st.mark]);
  let head: HTMLElement;
  if (hasDocs) {
    const fold = h("span", { class: "parts-fold", aria: { hidden: "true" } }, open ? "▾" : "▸");
    const toggle = h(
      "button",
      { type: "button", class: "parts-stage-toggle", aria: { expanded: String(open), controls: id } },
      mark,
      label,
      fold,
    );
    toggle.addEventListener("click", () => {
      const now = docs.hidden;
      docs.hidden = !now;
      toggle.setAttribute("aria-expanded", String(now));
      fold.textContent = now ? "▾" : "▸";
      const map = folds.get(host) ?? new Map<string, boolean>();
      map.set(st.key, now);
      folds.set(host, map);
    });
    head = toggle;
  } else {
    head = h("div", { class: "parts-stage-toggle static" }, mark, label);
  }
  return h(
    "li",
    { class: `parts-stage mark-${st.mark}${st.here ? " here" : ""}` },
    head,
    // Who is working on it right now: the Work card's marker, without its minutes (the page's working bar has them).
    st.working
      ? h(
          "span",
          { class: `parts-working parts-working-${st.working.status}` },
          h("span", { class: "parts-working-dot", aria: { hidden: "true" } }),
          workingText(st.working, Date.now(), { minutes: false }),
        )
      : null,
    st.headline ? h("span", { class: "parts-stage-state" }, st.headline) : null,
    st.line ? h("span", { class: "parts-stage-line" }, st.line) : null,
    st.chooseHref
      ? h("a", { class: "parts-choose with-icon", attrs: { href: st.chooseHref } }, icon("choose"), "Pick an option…")
      : null,
    hasDocs ? docs : null,
  );
}

/**
 * Renders the list into `host`: "Parts of this feature" (the project's stages, each with its documents) when the
 * page has `parts`, else "Documents in this set" (the plan bar's set). Hidden when it has neither.
 */
export function renderPlanBar(
  host: HTMLElement,
  plan: PlanSetPayload | undefined,
  parts: ProjectParts | null = null,
): void {
  clear(host);
  shown.set(host, plan);
  const project = parts && parts.stages.length > 0 ? parts : null;
  partsShown.set(host, project);
  host.hidden = !plan && !project;
  if (plan || project) host.setAttribute("aria-label", listLabel(project !== null));
  const sheet = sheetButtons.get(host);
  if (sheet) syncSheetButton(host, sheet);
  if (!plan && !project) return;
  const kind = kindOf(plan);
  const name = project ? project.name : kind === "options" ? plan!.name || "Set" : `Plan ${plan!.number}`;
  const summary = project ? project.summary : (plan!.summary ?? "");
  host.append(
    h(
      "div",
      { class: "parts-head" },
      h("strong", { class: "parts-name", title: name }, name),
      summary ? h("span", { class: "parts-summary" }, summary) : null,
    ),
  );
  const pickSlots = new Map<string, HTMLElement>();
  if (project) {
    host.append(
      h("ol", { class: "parts-stages" }, ...project.stages.map((st, n) => stageRow(host, st, n, plan, pickSlots))),
    );
  } else {
    host.append(setDocs(host, plan!, pickSlots));
  }
  // What the work was based on: the set's inputs (documents its documents link to) and the project's issue. Never
  // counted, never picked.
  const inputs: HTMLElement[] = (plan?.inputs ?? []).map((d) =>
    docRow(host, {
      title: d.title,
      kind: d.kind,
      state: d.stateWords,
      stateClass: `state-${d.reviewState}`,
      removed: false,
      current: d.current === true,
      // Opened with the set, so the input's page keeps this list (api.ts inputContext).
      pagePath: plan?.setId ? `${d.pagePath}?set=${encodeURIComponent(plan.setId)}` : d.pagePath,
      keepTab: false,
    }),
  );
  if (project?.issue) {
    const issue = project.issue;
    inputs.push(
      h(
        "li",
        { class: "parts-doc parts-issue" },
        h(
          "a",
          { class: "plan-chip", attrs: { href: issue.href } },
          h(
            "span",
            { class: "parts-doc-line" },
            h("span", { class: "plan-kind", attrs: { role: "img" }, aria: { label: "Issue link" } }, icon("link")),
            h("span", { class: "plan-title" }, `${issue.key} · ${TRACKER[issue.provider] ?? issue.provider}`),
          ),
        ),
      ),
    );
  }
  if (inputs.length) {
    host.append(
      h(
        "div",
        { class: "plan-group parts-inputs" },
        h("div", { class: "plan-group-head" }, h("h3", {}, "Inputs · not counted")),
        h("ul", { class: "plan-chips parts-docs" }, ...inputs),
      ),
    );
  }
  // "Pick an option": for members (a guest sees part of the set) when there are options to choose between.
  const chooser = choosers.get(host);
  const pick = picks.get(host) ?? emptyPick();
  picks.set(host, pick);
  if (pick.result) {
    host.append(
      h(
        "div",
        { class: "plan-result", role: "status" },
        h("span", {}, pick.result),
        h(
          "button",
          {
            type: "button",
            class: "link",
            onClick: () => {
              pick.result = null;
              rerender(host);
            },
          },
          "Dismiss",
        ),
      ),
    );
  }
  if (!plan || !chooser || plan.partial || plan.asInput) return;
  // "Pick a layout" (or an option, a color…) on each set that still has two or more open; its step opens under it.
  for (const set of pickableSets(plan)) {
    const slot = pickSlots.get(set.family);
    if (!slot) continue;
    const open = pick.set === set.family;
    slot.append(
      h(
        "button",
        {
          type: "button",
          class: "plan-pick-open",
          attrs: { "aria-expanded": String(open) },
          onClick: () => {
            const next = open ? null : set.family;
            picks.set(host, { ...emptyPick(), set: next, result: pick.result });
            rerender(host);
          },
        },
        icon("choose"),
        optionSetWords(set.family).pick,
      ),
    );
    if (open) slot.closest(".plan-group")!.after(pickPanel(host, plan, pick, chooser, set.family));
  }
}

/** A `<nav>` for the list, hidden until rendered with a set or a project. */
export function planBarHost(): HTMLElement {
  return h("nav", { class: "plan-bar plan-rail parts-list", hidden: true, aria: { label: listLabel(true) } });
}

function syncSheetButton(host: HTMLElement, button: HTMLButtonElement): void {
  button.hidden = host.hidden;
  const label = host.getAttribute("aria-label") ?? listLabel(true);
  clear(button);
  button.append(h("span", {}, label), h("span", { class: "parts-sheet-more", aria: { hidden: "true" } }, "▸"));
}

/**
 * The phone's way to the list (styles.css hides the list under 768px and shows this button instead): "Parts of this
 * feature ▸" opens the same list as a sheet, a modal dialog. Focus moves into it, Escape closes it, and focus comes
 * back to the button. The list is moved into the sheet while it is open and back after.
 */
export function partsSheetButton(host: HTMLElement): HTMLButtonElement {
  const button = h("button", { type: "button", class: "parts-sheet-open", aria: { haspopup: "dialog" } });
  sheetButtons.set(host, button);
  syncSheetButton(host, button);
  button.addEventListener("click", () => {
    const label = host.getAttribute("aria-label") ?? listLabel(true);
    const home = document.createComment("parts-list");
    host.before(home);
    const close = h("button", { type: "button", class: "parts-sheet-close" }, "Close");
    const dialog = h(
      "dialog",
      { class: "parts-sheet", aria: { label } },
      h("div", { class: "parts-sheet-head" }, h("strong", {}, label), close),
      host,
    );
    close.addEventListener("click", () => dialog.close());
    // A click on the backdrop (outside the sheet's box) closes it too.
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", () => {
      home.replaceWith(host);
      dialog.remove();
      button.focus();
    });
    document.body.append(dialog);
    dialog.showModal();
    (host.querySelector<HTMLElement>('[aria-current="page"]') ?? close).focus();
  });
  return button;
}

/** `path` with `?tab=<tab>` (or as is with no tab). */
function withTab(path: string, tab: string | undefined): string {
  if (!tab) return path;
  // `path` is same-origin ("/d/<id>"); the base is a placeholder only so URL can parse it, and is dropped below.
  const url = new URL(path, "http://x");
  url.searchParams.set("tab", tab);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Records the side-panel tab now open, and points the bar's links at it. */
export function setPlanBarTab(host: HTMLElement, tab: string): void {
  host.dataset.sideTab = tab;
  for (const a of host.querySelectorAll<HTMLAnchorElement>("a.plan-chip[data-path]")) {
    a.setAttribute("href", withTab(a.dataset.path!, tab));
  }
}

/**
 * The tab a plan bar link asked for (`?tab=`), mapped onto this page's tabs through `aliases` and kept
 * only when it is one of `tabs`; the parameter is then dropped from the address bar.
 */
export function requestedTab<T extends string>(tabs: readonly T[], aliases: Record<string, T> = {}): T | undefined {
  const url = new URL(location.href);
  const asked = url.searchParams.get("tab");
  if (asked === null) return undefined;
  url.searchParams.delete("tab");
  history.replaceState(history.state, "", `${url.pathname}${url.search}${url.hash}`);
  const tab: string = Object.hasOwn(aliases, asked) ? aliases[asked] : asked;
  return tabs.find((t) => t === tab);
}

/**
 * The step the work index's Choose… asked for (`?step=choose`), dropped from the address bar as `?tab=` is. Anything
 * else is ignored.
 */
export function requestedStep(): "choose" | undefined {
  const url = new URL(location.href);
  const asked = url.searchParams.get("step");
  if (asked === null) return undefined;
  url.searchParams.delete("step");
  history.replaceState(history.state, "", `${url.pathname}${url.search}${url.hash}`);
  return asked === "choose" ? "choose" : undefined;
}

/**
 * Opens the choice step for `documentId` (the index's Choose…): on a plan whose bar offers "Pick an option…" for the
 * document's option family, that pick step; otherwise (a native option set, or nothing to pick in the bar) the Review
 * tab's "Choose this option" through `startChoose`. False when neither can open: the page then opens as usual.
 */
export function openChoiceStep(host: HTMLElement, documentId: string, startChoose: () => boolean): boolean {
  const plan = shown.get(host);
  if (plan && kindOf(plan) === "plan" && choosers.has(host) && !plan.partial && !plan.asInput) {
    const set = pickableSets(plan).find((s) => s.docs.some((d) => d.id === documentId));
    if (set) {
      const pick = picks.get(host) ?? emptyPick();
      picks.set(host, { ...emptyPick(), set: set.family, result: pick.result });
      rerender(host);
      host.querySelector<HTMLElement>(".plan-pick input")?.focus();
      return true;
    }
  }
  return startChoose();
}
