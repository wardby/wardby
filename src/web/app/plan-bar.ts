/**
 * The plan bar under the review banner (spec §5b): "Plan 12 · 2 of 3 approved", then one chip per
 * document of the set the viewer can read, each a link to that document's page. The current page's
 * chip is marked; removed documents come last, struck through. Titles are set as text (dom.ts h()).
 * The chips carry the side-panel tab open on this page (`?tab=`), so moving between a plan's documents
 * keeps the reviewer on Review (or whichever tab they were on); the next page opens it if it has it.
 * A native option set (`kind: "options"`) shows in the same bar: "<set name> · 1 of 2 approved", one chip per
 * option by its label, all of them one set of alternatives to pick between.
 */
import type { PlanSetPayload } from "../../core/plans/page-payload.js";
import { append, clear, h } from "./dom.js";
import {
  alternativeSets,
  choiceResult,
  chooseCandidates,
  optionSetWords,
  STATE_LABEL,
  type SetKind,
} from "./review-model.js";
import {
  errorMessage,
  type RelatedDocumentView,
  type RelatedPayload,
  type ReviewAction,
  type ReviewState,
} from "./api.js";
import { chooseStep, type ChooseStepState } from "./choose-ui.js";
import { icon } from "./icons.js";

const stateLabel = (s: string) => STATE_LABEL[s as ReviewState] ?? s;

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

/** Turns on "Pick an option" in this bar (members only: a guest's bar never shows it). */
export function setPlanBarChooser(host: HTMLElement, chooser: PlanChooser): void {
  choosers.set(host, chooser);
  renderPlanBar(host, shown.get(host));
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
  const rerender = () => renderPlanBar(host, shown.get(host));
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
        rerender();
      },
    });
    radio.checked = pick.chosenId === d.id;
    radios.append(
      h(
        "label",
        { class: "rv-pick" },
        radio,
        h("span", {}, d.path),
        h("span", { class: "muted" }, ` · ${stateLabel(d.reviewState)}`),
      ),
    );
  }
  panel.append(radios);
  const chosen = choices.find((d) => d.id === pick.chosenId);
  if (pick.error) panel.append(h("div", { class: "err", role: "alert" }, pick.error));
  const cancel = () => {
    picks.set(host, emptyPick());
    rerender();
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
        rerender();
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
            rerender();
          },
          (err: unknown) => {
            pick.busy = false;
            pick.error = errorMessage(err);
            rerender();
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
  return shown.get(host)?.documents ?? [];
}

/** The kind of set `host` shows now: "options" for a native option set, else "plan". */
export function planKindOf(host: HTMLElement): SetKind {
  return kindOf(shown.get(host));
}

/** Renders the bar into `host`, or hides it when the document is not in a plan set. */
export function renderPlanBar(host: HTMLElement, plan: PlanSetPayload | undefined): void {
  clear(host);
  shown.set(host, plan);
  const related = relatedStates.get(host);
  const showRelated = related !== undefined && relatedVisible(related);
  // The rail holds the plan (or option set) and the related documents; with neither it is hidden.
  host.hidden = !plan && !showRelated;
  host.setAttribute("aria-label", plan ? (kindOf(plan) === "options" ? "Option set" : "Plan") : "Related documents");
  if (plan) renderPlan(host, plan);
  if (showRelated) host.append(relatedSection(host, related));
}

function renderPlan(host: HTMLElement, plan: PlanSetPayload): void {
  const kind = kindOf(plan);
  // A row: the name opens the document (on the side-panel tab open now); the state opens it on its Review tab.
  const row = (d: PlanSetPayload["documents"][number]) => {
    const link = h(
      d.pagePath ? "a" : "span",
      {
        class: "plan-chip",
        attrs: {
          ...(d.pagePath ? { href: withTab(d.pagePath, host.dataset.sideTab) } : {}),
          ...(d.current ? { "aria-current": "page" } : {}),
        },
        data: d.pagePath ? { path: d.pagePath } : {},
        title: `${d.path} (${d.kind})`,
      },
      h("span", { class: "plan-kind", aria: { hidden: "true" } }, icon(d.kind === "design" ? "design" : "page")),
      // An option set's chip names the option by its label (the title when it has none, api.ts).
      h("span", { class: "plan-title" }, kind === "options" ? d.path : d.title),
    );
    const stateText = d.removed ? (d.reviewState === "rejected" ? "Rejected" : "Removed") : stateLabel(d.reviewState);
    const state = h(
      d.pagePath ? "a" : "span",
      {
        class: "plan-review",
        attrs: d.pagePath ? { href: withTab(d.pagePath, "review") } : {},
        title: d.pagePath ? `Review of ${d.path}` : "",
      },
      h("span", { class: "plan-state" }, stateText),
      d.pagePath ? h("span", { class: "plan-more", aria: { hidden: "true" } }, "›") : null,
    );
    const body = h("div", { class: `plan-row state-${d.reviewState}${d.current ? " current" : ""}` }, link, state);
    return h("li", {}, d.removed ? h("s", {}, body) : body);
  };
  // The plan as an outline: plan.md, the alternatives (when the plan offers some), the other documents, and
  // what left the plan, folded away.
  const live = plan.documents.filter((d) => !d.removed);
  const isPlanMd = (d: PlanSetPayload["documents"][number]) => kind === "plan" && d.path === "plan.md";
  const planMd = live.filter(isPlanMd);
  // One group per option set (layout-a/, layout-b/ apart from color-a/, color-b/), each picked on its own; an
  // option set is one group of all its options.
  const sets = alternativeSets(
    live.filter((d) => !isPlanMd(d)),
    kind,
  );
  const inSets = new Set(sets.flatMap((s) => s.docs.map((d) => d.id)));
  const others = live.filter((d) => !isPlanMd(d) && !inSets.has(d.id));
  const out = plan.documents.filter((d) => d.removed);
  const group = (title: string | null, docs: PlanSetPayload["documents"], extra?: HTMLElement) =>
    docs.length === 0
      ? null
      : h(
          "div",
          { class: "plan-group" },
          title ? h("div", { class: "plan-group-head" }, h("h3", {}, title), extra ?? null) : null,
          h("ul", { class: "plan-chips" }, ...docs.map(row)),
        );
  const name = kind === "options" ? plan.name || "Options" : `Plan ${plan.number}`;
  host.append(
    h("div", { class: "plan-count" }, plan.partial ? name : `${name} · ${plan.approved} of ${plan.counted} approved`),
  );
  const pickSlots = new Map(sets.map((s) => [s.family, h("span", { class: "plan-pick-slot" })]));
  append(
    host,
    group(null, planMd),
    ...sets.map((s) => group(optionSetWords(s.family).title, s.docs, pickSlots.get(s.family))),
    group(sets.length ? "Other documents" : kind === "options" ? "Options" : "Documents", others),
  );
  if (out.length) {
    const fold = h(
      "details",
      { class: "plan-group plan-out" },
      h("summary", {}, `Out of the ${kind === "options" ? "set" : "plan"} (${out.length})`),
      h("ul", { class: "plan-chips" }, ...out.map(row)),
    );
    // Open while the current page is one of them, so "you are here" is never folded away.
    fold.open = out.some((d) => d.current);
    host.append(fold);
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
              renderPlanBar(host, shown.get(host));
            },
          },
          "Dismiss",
        ),
      ),
    );
  }
  if (!chooser || plan.partial) return;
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
            renderPlanBar(host, shown.get(host));
          },
        },
        icon("choose"),
        optionSetWords(set.family).pick,
      ),
    );
    if (open) slot.closest(".plan-group")!.after(pickPanel(host, plan, pick, chooser, set.family));
  }
}

// ---- related documents: what this document supports and what supports it (core/documents/supports.ts) ----

/** Sets or clears what this document supports; answers the updated lists. */
export type RelatedLinker = (supportsId: string | null) => Promise<RelatedPayload>;

interface RelatedState {
  payload: RelatedPayload;
  linker: RelatedLinker | null;
  /** Shown even with nothing related yet (a writer opened it to add a link). */
  open: boolean;
  busy: boolean;
  error: string;
}
const relatedStates = new WeakMap<HTMLElement, RelatedState>();

const relatedVisible = (r: RelatedState) => r.payload.supports !== null || r.payload.supporting.length > 0 || r.open;

/** Gives the rail this document's related documents (members only; undefined clears them). */
export function setRelated(host: HTMLElement, payload: RelatedPayload | undefined, linker: RelatedLinker | null): void {
  if (!payload) relatedStates.delete(host);
  else {
    const was = relatedStates.get(host);
    relatedStates.set(host, { payload, linker, open: was?.open ?? false, busy: false, error: was?.error ?? "" });
  }
  renderPlanBar(host, shown.get(host));
}

/** Opens the rail's Related section with its link field focused (the top bar's Related button). */
export function openRelated(host: HTMLElement): void {
  const r = relatedStates.get(host);
  if (!r) return;
  r.open = true;
  renderPlanBar(host, shown.get(host));
  host.querySelector<HTMLInputElement>(".related-form input")?.focus();
}

/** The document id in a pasted page link (…/d/<id>…) or a bare id; null when there is none. */
export function documentIdOf(text: string): string | null {
  const t = text.trim();
  const m = /\/d\/([A-Za-z0-9_-]{1,128})/.exec(t);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{8,128}$/.test(t) ? t : null;
}

function relatedSection(host: HTMLElement, r: RelatedState): HTMLElement {
  const rerender = () => renderPlanBar(host, shown.get(host));
  const linkTo = async (id: string | null) => {
    if (!r.linker) return;
    r.busy = true;
    r.error = "";
    rerender();
    try {
      r.payload = await r.linker(id);
    } catch (e) {
      r.error = errorMessage(e);
    }
    r.busy = false;
    rerender();
  };
  const row = (d: RelatedDocumentView) =>
    h(
      "li",
      {},
      h(
        "div",
        { class: `plan-row state-${d.reviewState}` },
        h(
          "a",
          { class: "plan-chip", attrs: { href: withTab(d.pagePath, host.dataset.sideTab) }, title: d.title },
          h("span", { class: "plan-kind", aria: { hidden: "true" } }, icon(d.kind === "design" ? "design" : "page")),
          h("span", { class: "plan-title" }, d.title),
        ),
        h(
          "a",
          { class: "plan-review", attrs: { href: withTab(d.pagePath, "review") }, title: `Review of ${d.title}` },
          h("span", { class: "plan-state" }, stateLabel(d.reviewState)),
          h("span", { class: "plan-more", aria: { hidden: "true" } }, "›"),
        ),
      ),
    );
  const canLink = r.payload.canLink === true && r.linker !== null;
  const section = h("section", { class: "related", aria: { label: "Related documents" } });
  section.append(h("div", { class: "plan-count" }, "Related"));
  const { supports, supporting } = r.payload;
  if (supports) {
    section.append(
      h(
        "div",
        { class: "plan-group" },
        h(
          "div",
          { class: "plan-group-head" },
          h("h3", {}, "Supports"),
          canLink
            ? h(
                "button",
                { type: "button", class: "link", disabled: r.busy, onClick: () => void linkTo(null) },
                "Remove",
              )
            : null,
        ),
        h("ul", { class: "plan-chips" }, row(supports)),
      ),
    );
  }
  if (supporting.length > 0) {
    section.append(
      h(
        "div",
        { class: "plan-group" },
        h("div", { class: "plan-group-head" }, h("h3", {}, "Supporting")),
        h("ul", { class: "plan-chips" }, ...supporting.map(row)),
      ),
    );
  }
  // One level: a document that others support cannot support another.
  if (canLink && !supports && supporting.length === 0) {
    const input = h("input", {
      type: "text",
      attrs: { placeholder: "Paste a document link", "aria-label": "Document this one supports" },
    });
    const form = h(
      "form",
      { class: "related-form" },
      h("label", { class: "muted" }, "This document supports:"),
      input,
      h("button", { type: "submit", disabled: r.busy }, icon("link"), "Link"),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const id = documentIdOf(input.value);
      if (!id) {
        r.error = "Paste a link to a Wardby document (…/d/<id>).";
        rerender();
        return;
      }
      void linkTo(id);
    });
    section.append(form);
  }
  if (r.error) section.append(h("p", { class: "related-error", role: "alert" }, r.error));
  return section;
}

/** A `<nav>` for the bar, hidden until rendered with a plan. */
export function planBarHost(): HTMLElement {
  return h("nav", { class: "plan-bar plan-rail", hidden: true, aria: { label: "Plan" } });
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
