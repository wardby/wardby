/**
 * The plan bar under the review banner (spec §5b): "Plan 12 · 2 of 3 documents approved", then one chip per
 * document of the set the viewer can read, each a link to that document's page. The current page's
 * chip is marked; removed documents come last, struck through. Titles are set as text (dom.ts h()).
 * The chips carry the side-panel tab open on this page (`?tab=`), so moving between a plan's documents
 * keeps the reviewer on Review (or whichever tab they were on); the next page opens it if it has it.
 * A native option set (`kind: "options"`) shows in the same bar: "<set name> · 1 of 2 documents approved", one chip per
 * option by its label, all of them one set of alternatives to pick between. Under the set's documents, "Inputs"
 * lists what they link to outside the set (set-inputs.ts), uncounted. An input opens with `?set=<id>`, and its page
 * shows this rail read-only (`asInput`), the input marked under Inputs.
 */
import { draftPartOfText } from "../../core/documents/draft-part-of.js";
import { planNoun, type PlanSetPayload } from "../../core/plans/page-payload.js";
import { append, clear, h } from "./dom.js";
import {
  alternativeSets,
  choiceResult,
  chooseCandidates,
  optionSetWords,
  docStateText,
  type SetKind,
} from "./review-model.js";
import { errorMessage, type ReviewAction } from "./api.js";
import { chooseStep, type ChooseStepState } from "./choose-ui.js";
import { icon } from "./icons.js";
import { detailBadge } from "./detail-badge.js";
import {
  documentsApprovedText,
  isReviewState,
  stateBadgeDetail,
  WORK_STATE_LABELS,
} from "../../core/documents/review-state.js";
import { optionGroup } from "../../core/documents/option-family.js";
import { setState, stateTone } from "../../core/work/state.js";

/**
 * A set's outcome once it has one, as its Work row reads it (core setState's summary): "Done", "Done · chose b", "Done ·
 * nothing accepted" (#721 R7-7: one word, no count once ended). Null while open.
 */
export function outcomeText(
  docs: readonly { id: string; title: string; kind: "document" | "design"; reviewState: string; option?: string }[],
): string | null {
  const state = setState(
    docs.map((d) => ({
      id: d.id,
      title: d.title,
      kind: d.kind,
      state: isReviewState(d.reviewState) ? d.reviewState : "draft",
      option: d.option ?? null,
      version: 0,
      updatedAt: new Date(0),
      readable: true,
      statusPage: false,
    })),
    optionGroup,
  );
  return state.done ? state.summary : null;
}

const stateLabel = docStateText;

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
        h("span", { class: "muted" }, ` · ${stateLabel(d.reviewState, d)}`),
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
  const plan = shown.get(host);
  // An input's page shows a set it is not in: none of its documents are this page's siblings.
  return plan && !plan.asInput ? plan.documents : [];
}

/** The kind of set `host` shows now: "options" for a native option set, else "plan". */
export function planKindOf(host: HTMLElement): SetKind {
  return kindOf(shown.get(host));
}

/** Rails a person opened on a phone (#721 c5): kept open across redraws. */
const phoneOpen = new WeakSet<HTMLElement>();

/** Renders the bar into `host`, or hides it when the document is not in a plan set. */
export function renderPlanBar(host: HTMLElement, plan: PlanSetPayload | undefined): void {
  clear(host);
  shown.set(host, plan);
  host.hidden = !plan;
  if (!plan) return;
  const kind = kindOf(plan);
  host.setAttribute("aria-label", kind === "options" ? "Set" : "Plan");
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
    const stateText = d.removed
      ? d.reviewState === "rejected"
        ? stateLabel("rejected")
        : "Removed"
      : d.partOf && d.reviewState === "draft" && !d.stateLabel
        ? draftPartOfText(d.partOf)
        : stateLabel(d.reviewState, d);
    const state = h(
      d.pagePath ? "a" : "span",
      {
        class: "plan-review",
        attrs: d.pagePath ? { href: withTab(d.pagePath, "review") } : {},
        title: d.pagePath ? `Review of ${d.path}` : "",
      },
      (() => {
        const detail = !d.removed && isReviewState(d.reviewState) ? stateBadgeDetail(d.reviewState, null) : null;
        const badge = detailBadge("plan-state", stateText, detail);
        // A narrow rail cuts a long state (styles.css): its whole text on hover (#721).
        if (!detail) badge.title = stateText;
        return badge;
      })(),
      d.pagePath ? h("span", { class: "plan-more", aria: { hidden: "true" } }, "›") : null,
    );
    // The colour is the state line's own (#721 R15 SC3), never read from the words: "Stopped" is never green.
    const tone = d.removed ? "ended" : (d.stateTone ?? stateTone(d.reviewState));
    const body = h("div", { class: `plan-row tone-${tone}${d.current ? " current" : ""}` }, link, state);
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
  const name = kind === "options" ? plan.name || "Set" : `${planNoun(plan.report)} #${plan.number}`;
  // A set with an outcome that is not every document approved (closed as finished, replaced or declined) shows the
  // outcome in the Work row's words ("Done · nothing accepted", "Done"), never "0 of 4 documents approved".
  // A report is read, not approved: its count is of finished documents.
  const count =
    // A person's hold on the work says it in the Work row's word: "Stopped", "Parked", "Done" (Impeccable b3).
    (plan.workState ? WORK_STATE_LABELS[plan.workState] : null) ??
    // A report already counts its outcome ("2 of 2 finished").
    (!plan.report && plan.approved < plan.counted ? outcomeText(plan.documents.filter((d) => !d.removed)) : null) ??
    (plan.report
      ? `${live.filter((d) => d.reviewState === "finished").length} of ${plan.counted} finished`
      : documentsApprovedText(plan.approved, plan.counted));
  // Cut to two lines by CSS (#721 c3): the whole line is its tooltip.
  const countLine = plan.partial ? name : `${name} · ${count}`;
  // On a phone (styles.css, ≤600px) the set is this one line until tapped; the list then opens in the page's flow
  // (#721 c5). Wider screens never show it.
  const here = plan.documents.find((d) => d.current);
  const opened = phoneOpen.has(host);
  host.classList.toggle("phone-shut", !opened);
  const phoneToggle = h(
    "button",
    {
      type: "button",
      class: "plan-phone-toggle",
      aria: { expanded: String(opened) },
      onClick: () => {
        const nowOpen = !phoneOpen.has(host);
        if (nowOpen) phoneOpen.add(host);
        else phoneOpen.delete(host);
        host.classList.toggle("phone-shut", !nowOpen);
        phoneToggle.setAttribute("aria-expanded", String(nowOpen));
      },
    },
    here ? `${countLine} ▸ You are on: ${kind === "options" ? here.path : here.title}` : countLine,
  );
  host.append(phoneToggle, h("div", { class: "plan-count", attrs: { title: countLine } }, countLine));
  const pickSlots = new Map(sets.map((s) => [s.family, h("span", { class: "plan-pick-slot" })]));
  append(
    host,
    group(null, planMd),
    ...sets.map((s) => group(optionSetWords(s.family).title, s.docs, pickSlots.get(s.family))),
    group(sets.length ? "Other documents" : "Documents", others),
    // What the set's work was based on: documents outside it that its documents link to. Rows like the members',
    // under their title; never counted, never picked.
    group(
      "Inputs",
      (plan.inputs ?? []).map((d) => ({
        ...d,
        // Opened with the set, so the input's page keeps this rail (api.ts inputContext).
        pagePath: plan.setId ? `${d.pagePath}?set=${encodeURIComponent(plan.setId)}` : d.pagePath,
        path: d.title,
        removed: false,
        current: d.current === true,
      })),
    ),
  );
  if (out.length) {
    const fold = h(
      "details",
      { class: "plan-group plan-out" },
      h(
        "summary",
        {},
        `Out of the ${kind === "options" ? "set" : planNoun(plan.report).toLowerCase()} (${out.length})`,
      ),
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
  if (!chooser || plan.partial || plan.asInput) return;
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

/**
 * The step the work index asked for (`?step=choose` from Choose…, `?step=approve` from the last reviewer's Approve vN…),
 * dropped from the address bar as `?tab=` is. Anything else is ignored.
 */
export function requestedStep(): "choose" | "approve" | undefined {
  const url = new URL(location.href);
  const asked = url.searchParams.get("step");
  if (asked === null) return undefined;
  url.searchParams.delete("step");
  history.replaceState(history.state, "", `${url.pathname}${url.search}${url.hash}`);
  return asked === "choose" || asked === "approve" ? asked : undefined;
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
      renderPlanBar(host, plan);
      host.querySelector<HTMLElement>(".plan-pick input")?.focus();
      return true;
    }
  }
  return startChoose();
}
