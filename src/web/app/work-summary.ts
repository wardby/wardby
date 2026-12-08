/**
 * Waiting for me's summary (#721 X): the top line, then (after the waiting rows) the quieter "Your features in
 * progress" (the viewer's features that need nothing from them, "Nothing needed from you" beside the heading) and "Waiting for others" (documents they gave a verdict on, with
 * no outcome yet). Wording is core's (waiting-summary-text.ts), shared with list_work. A section with no rows is not
 * drawn. Every server string is set as text.
 */
import { SEE_WHAT_HAPPENED_TEXT } from "../../core/work/started-nothing-words.js";
import {
  briefAskText,
  briefRowName,
  CLOSED_REVIEWS_HEADING,
  CLOSED_REVIEWS_NOTE,
  closedReviewDetailText,
  heldRowText,
  lateVerdictRowText,
  MOVING_HEADING,
  MOVING_NOTE,
  MOVING_SHOWN,
  myVerdictText,
  nextStageText,
  NOTHING_FOR_YOU_TEXT,
  othersNextText,
  othersStateText,
  REVIEWED_HEADING,
  waitingSummaryText,
} from "../../core/work/waiting-summary-text.js";
import { readableSetName, shortLinkText } from "../../core/work/stage-title.js";
import {
  handAgainText,
  noRewriteText,
  REVIEW_AS_IS_TEXT,
  reviewAsIsConfirmText,
  REWRITE_CONFIRM_TEXT,
  rewriteConfirmText,
  rewriteWithText,
  SEND_ON_TEXT,
  TAKE_BACK_TEXT,
  unsentDraftsText,
  YOU,
} from "../../core/work/state.js";
import { h } from "./dom.js";
import { liveTimeEl } from "./time.js";
import type { WaitingSummaryView } from "./work-api.js";
import { renderStrip } from "./work-strip.js";
import { navClick, type WorkNav } from "./work-rows.js";

/** Parts of a meta line, " · " between them (as the rows' meta lines). */
const dotted = (...parts: (HTMLElement | null)[]): (HTMLElement | string)[] =>
  parts.filter((p): p is HTMLElement => p !== null).flatMap((p, i) => (i ? [" · ", p] : [p]));

/** The top line: what needs the viewer (their own briefs too), the newest of it, and their projects in progress. */
export function renderSummaryLine(s: WaitingSummaryView, now: number): HTMLElement {
  const newest = s.newest ? { title: s.newest.title, askedAt: new Date(s.newest.askedAt) } : null;
  return h(
    "p",
    { class: "w-summary", role: "status" },
    waitingSummaryText({ ...s, newest, briefs: s.briefs ?? [] }, new Date(now)),
  );
}

/** The Routing log on a brief's page: where "See what <router> did" leads (review-ui.ts ROUTING_HEADING_ID). */
const ROUTING_ANCHOR = "#rv-routing";

/**
 * The viewer's own briefs that ask them something (#721 proposal 1), right after the waiting rows (review asks
 * first): "Your brief: <name>", then "Finish it to start the loop (next: <stage>)" and Open, or "<router> ran and
 * started no agent." with "See what <router> did" and "Hand to <router> again".
 */
export function renderBriefRows(
  s: WaitingSummaryView,
  nav: WorkNav,
  handAgain: ((documentId: string) => void) | null,
): HTMLElement | null {
  const briefs = s.briefs ?? [];
  if (briefs.length === 0) return null;
  return h(
    "ul",
    { class: "w-briefs" },
    ...briefs.map((b) =>
      h(
        "li",
        { class: "w-brief-row" },
        h(
          "div",
          { class: "w-moving-name" },
          h(
            "a",
            { class: "p-name", attrs: { href: b.pagePath }, onClick: navClick(nav, b.pagePath) },
            briefRowName(b.name),
          ),
        ),
        h(
          "div",
          { class: "w-meta muted" },
          ...dotted(
            h("span", { class: "w-brief-ask" }, briefAskText(b)),
            // A brief to finish: its name opens it, no extra Open (#721 E2).
            b.briefAsk === "finish"
              ? null
              : h(
                  "a",
                  {
                    class: "w-see-routing",
                    attrs: { href: `${b.pagePath}${ROUTING_ANCHOR}` },
                    onClick: navClick(nav, `${b.pagePath}${ROUTING_ANCHOR}`),
                  },
                  SEE_WHAT_HAPPENED_TEXT,
                ),
            b.briefAsk === "nothing" && handAgain
              ? h(
                  "button",
                  { type: "button", class: "link w-hand-again", onClick: () => handAgain(b.documentId) },
                  handAgainText(b.router),
                )
              : null,
          ),
        ),
      ),
    ),
  );
}

/**
 * Late verdict changes that ask the viewer (#721 recovery 2), after the briefs: "<Reviewer> changed their verdict to
 * request changes after <document> was started", with Send on (the document's owner, when a send is possible now);
 * its title opens the document (its Comments on inputs list it).
 */
export function renderLateVerdictRows(
  s: WaitingSummaryView,
  nav: WorkNav,
  sendOn: ((documentId: string, reviewerId: string) => void) | null,
): HTMLElement | null {
  const asks = s.lateVerdicts ?? [];
  if (asks.length === 0) return null;
  return h(
    "ul",
    { class: "w-late-verdicts" },
    ...asks.map((a) =>
      h(
        "li",
        { class: "w-late-verdict-row" },
        h(
          "div",
          { class: "w-moving-name" },
          h("a", { class: "p-name", attrs: { href: a.pagePath }, onClick: navClick(nav, a.pagePath) }, a.title),
        ),
        h(
          "div",
          { class: "w-meta muted" },
          ...dotted(
            h("span", { class: "w-late-verdict" }, lateVerdictRowText(a)),
            a.canSend && sendOn
              ? h(
                  "button",
                  { type: "button", class: "link w-send-on", onClick: () => sendOn(a.documentId, a.id) },
                  SEND_ON_TEXT,
                )
              : null,
            // No Open beside it: the title link opens the document (#721 E2).
          ),
        ),
      ),
    ),
  );
}

/** What a held row's actions do (#721 hold and rerun); each resolves when done, rejecting with a refusal's message. */
export interface HeldActions {
  rewrite(documentId: string): Promise<unknown>;
  reviewAsIs(documentId: string): Promise<unknown>;
  /** A refusal's words (api.ts errorMessage). */
  message(err: unknown): string;
}

/**
 * The viewer's documents on hold (#721 hold and rerun), after the briefs: "<Critique> is on hold: <input> changed.
 * Rewrite it, or send it to review as is?", with Rewrite with <agent> (when a send is possible now; otherwise the line
 * says so) and Review as is, each confirmed in place before anything happens; its title opens the document.
 */
export function renderHeldRows(
  s: WaitingSummaryView,
  nav: WorkNav,
  actions: HeldActions | null,
  /** Its project's Mark project done (#721 R16 4.6), as on the feature card it stands in for; null leaves it out. */
  markProjectDone: ((a: NonNullable<WaitingSummaryView["held"]>[number]) => HTMLElement) | null = null,
): HTMLElement | null {
  const asks = s.held ?? [];
  if (asks.length === 0) return null;
  return h(
    "ul",
    { class: "w-held" },
    ...asks.map((a) => {
      const row = h("li", { class: "w-held-row" });
      const meta = h("div", { class: "w-meta muted" });
      const status = h("span", { class: "w-held-status", role: "status" });
      const plain = () => {
        meta.replaceChildren(
          ...dotted(
            h("span", { class: "w-held-text" }, heldRowText(a)),
            a.canRewrite && a.agent && actions
              ? h(
                  "button",
                  { type: "button", class: "link w-rewrite", onClick: () => confirm("rewrite") },
                  rewriteWithText(a.agent),
                )
              : h("span", { class: "w-no-rewrite" }, noRewriteText("", true)),
            actions
              ? h(
                  "button",
                  { type: "button", class: "link w-review-as-is", onClick: () => confirm("as_is") },
                  REVIEW_AS_IS_TEXT,
                )
              : null,
            // No Open beside it: the title link opens the document (#721 E2).
          ),
          status,
        );
      };
      const confirm = (what: "rewrite" | "as_is") => {
        if (!actions) return;
        const text =
          what === "rewrite"
            ? rewriteConfirmText({
                agent: a.agent ?? "",
                name: a.name,
                stage: a.stage === true,
                budgetGroup: a.budgetGroup ?? null,
                h: a.hold,
                version: a.version,
              })
            : reviewAsIsConfirmText(a.version);
        const go = h(
          "button",
          {
            type: "button",
            class: "primary w-held-go",
            onClick: () => {
              go.disabled = true;
              const done = what === "rewrite" ? actions.rewrite(a.documentId) : actions.reviewAsIs(a.documentId);
              done.then(
                () => nav.refresh(),
                (err: unknown) => {
                  plain();
                  status.textContent = actions.message(err);
                },
              );
            },
          },
          what === "rewrite" ? REWRITE_CONFIRM_TEXT : REVIEW_AS_IS_TEXT,
        );
        meta.replaceChildren(
          h("span", { class: "w-held-confirm" }, text),
          " ",
          go,
          " ",
          h("button", { type: "button", class: "link", onClick: () => plain() }, "Cancel"),
          status,
        );
        go.focus();
      };
      plain();
      row.append(
        h(
          "div",
          { class: "w-moving-name" },
          h("a", { class: "p-name", attrs: { href: a.pagePath }, onClick: navClick(nav, a.pagePath) }, a.name),
        ),
        meta,
      );
      // The project's wrap-up stays on Work while a stage is on hold (#721 R16 4.6), as on its feature card.
      if (a.canComplete && a.complete && markProjectDone)
        row.append(h("div", { class: "w-actions" }, markProjectDone(a)));
      return row;
    }),
  );
}

/** Which sections the viewer has expanded ("Show all"), kept across redraws by the caller. */
export type ShownAll = Set<"moving" | "reviewed" | "closed">;

/** The two quiet sections, each only when it has rows. */
export function renderSummarySections(
  s: WaitingSummaryView,
  nav: WorkNav,
  shownAll: ShownAll,
  redraw: () => void,
  /** Take a finished brief back (#721 recovery 3); null leaves the button out. */
  takeBack: ((documentId: string) => void) | null = null,
  /** Mark project done from a feature card (#721 R6-1); null leaves the button out. */
  markProjectDone: ((feature: WaitingSummaryView["moving"][number]) => HTMLElement) | null = null,
): HTMLElement[] {
  const out: HTMLElement[] = [];
  const section = (
    key: "moving" | "reviewed" | "closed",
    heading: string,
    items: HTMLLIElement[],
    note: string | null = null,
  ) => {
    const all = shownAll.has(key);
    const list = h("ul", { class: "w-quiet-list" }, ...(all ? items : items.slice(0, MOVING_SHOWN)));
    const more =
      !all && items.length > MOVING_SHOWN
        ? h(
            "button",
            {
              type: "button",
              class: "link w-show-all",
              onClick: () => {
                shownAll.add(key);
                redraw();
              },
            },
            `Show all (${items.length})`,
          )
        : null;
    out.push(
      h(
        "section",
        { class: `w-quiet w-${key}`, aria: { label: heading } },
        // A note stays on the heading's line, to its right (#721 E8: no second line).
        note
          ? h(
              "div",
              { class: "w-quiet-headline" },
              h("h3", { class: "w-quiet-head" }, heading),
              h("span", { class: "w-quiet-note muted" }, note),
            )
          : h("h3", { class: "w-quiet-head" }, heading),
        list,
        more,
      ),
    );
  };
  if (s.moving.length)
    section(
      "moving",
      MOVING_HEADING,
      s.moving.map((f) =>
        h(
          "li",
          { class: "w-moving-row" },
          h(
            "div",
            { class: "w-moving-name" },
            h("a", { class: "p-name", attrs: { href: f.href }, onClick: navClick(nav, f.href) }, f.name),
            f.setName ? h("span", { class: "w-set-name muted" }, readableSetName(f.setName)) : null,
          ),
          renderStrip(f.stages, nav.now(), (href, e) => navClick(nav, href)(e)),
          h(
            "div",
            { class: "w-meta muted" },
            ...dotted(
              // An agent at work now (#721 CG) says so, in place of who it waits on.
              f.nextStage ? liveNextStage(f.nextStage, nav.now()) : f.waitingOn ? h("span", {}, f.waitingOn) : null,
              // Unsent drafts wait on the viewer (#721 R7-14): never "Nothing for you to do" beside that.
              f.waitingOn === unsentDraftsText(YOU) ? null : h("span", { class: "w-nothing" }, NOTHING_FOR_YOU_TEXT),
              f.open
                ? h(
                    "a",
                    {
                      class: "w-open-stage",
                      attrs: { href: f.open.pagePath },
                      onClick: navClick(nav, f.open.pagePath),
                    },
                    `Open ${f.open.stage}`,
                  )
                : null,
              f.canTakeBack && takeBack
                ? h(
                    "button",
                    { type: "button", class: "link w-take-back", onClick: () => takeBack(f.id) },
                    TAKE_BACK_TEXT,
                  )
                : null,
            ),
          ),
          // The whole project's wrap-up (#721 R6-1), as on its project page: the owner's, whatever is still open.
          f.canComplete && f.complete && markProjectDone ? h("div", { class: "w-actions" }, markProjectDone(f)) : null,
        ),
      ),
      MOVING_NOTE,
    );
  if (s.reviewed.length)
    section(
      "reviewed",
      REVIEWED_HEADING,
      s.reviewed.map((r) => {
        const next = othersNextText(r);
        const others = othersStateText(r);
        return h(
          "li",
          { class: "w-reviewed-row" },
          h(
            "div",
            { class: "w-moving-name" },
            // "<feature> · <title>" as one link (#721 FN); the set name beside it only when the link does not lead with it.
            h(
              "a",
              {
                class: "w-title-link",
                // Cut to LINK_TEXT_CHARS; the whole text is the tooltip.
                attrs: { href: r.pagePath, title: r.linkText ?? r.title },
                onClick: navClick(nav, r.pagePath),
              },
              shortLinkText(r.linkText ?? r.title),
            ),
            r.setName && (r.linkText ?? r.title) === r.title
              ? h("span", { class: "w-set-name muted" }, readableSetName(r.setName))
              : null,
          ),
          h(
            "div",
            { class: "w-meta muted" },
            ...dotted(
              h("span", { class: "w-my-verdict" }, myVerdictText(r.verdict, r.version)),
              // An agent at work on its set now (#721 CG): who and since when, in place of the verdict list.
              ...(r.nextStage
                ? [liveNextStage(r.nextStage, nav.now())]
                : [others ? h("span", {}, others) : null, next ? h("span", {}, next) : null]),
            ),
          ),
        );
      }),
    );
  // Reviews closed with their work while the viewer still owed them (#721 R6-4): told, nothing asked. Last, and
  // folded shut with its count (#721 4d); its note stays shown so the count is never a mystery.
  if (s.closed?.length) {
    const open = shownAll.has("closed");
    const id = "w-closed-rows";
    out.push(
      h(
        "section",
        { class: "w-quiet w-closed", aria: { label: CLOSED_REVIEWS_HEADING } },
        h(
          "div",
          { class: "w-quiet-headline" },
          h(
            "button",
            {
              type: "button",
              class: "fold-toggle",
              aria: { expanded: open ? "true" : "false", controls: id },
              data: { focusKey: "fold:w-closed" },
              onClick: () => {
                if (open) shownAll.delete("closed");
                else shownAll.add("closed");
                redraw();
              },
            },
            CLOSED_REVIEWS_HEADING,
            h("span", { class: "count" }, String(s.closed.length)),
          ),
          h("span", { class: "w-quiet-note muted" }, CLOSED_REVIEWS_NOTE),
        ),
        open
          ? h(
              "ul",
              { class: "w-quiet-list", attrs: { id } },
              ...s.closed.map((c) =>
                h(
                  "li",
                  { class: "w-closed-row" },
                  h(
                    "a",
                    { class: "p-name", attrs: { href: c.pagePath }, onClick: navClick(nav, c.pagePath) },
                    c.linkText,
                  ),
                  h("div", { class: "w-meta muted" }, closedReviewDetailText(c.closedBy)),
                ),
              ),
            )
          : null,
      ),
    );
  }
  return out;
}

/** "loop-critic is writing the next stage · started 3 min ago", kept current while the page is open (#721 R16 P9). */
function liveNextStage(w: Parameters<typeof nextStageText>[0], now: number): HTMLElement {
  // Over JSON startedAt is always a string; the core type also takes a Date.
  const iso = typeof w.startedAt === "string" ? w.startedAt : w.startedAt.toISOString();
  return liveTimeEl(iso, (_iso, at) => nextStageText(w, new Date(at)), { class: "w-next-stage", now });
}
