/**
 * Projects on the work page: the Projects list (a table with an Open / Parked / Done and ended switch, a child project
 * nested under its parent with "↳"), and the project's own actions (Park…, Unpark, Stop…, Mark project done…, Reopen
 * project…) with their dialogs, shared by the list and the project page (work-project.ts).
 *
 * The actions are offered only where the server says the viewer may act on the project (`canAct`: one of the
 * principals they act for owns it) and in the states projects/actions.ts allows; the server checks both again and a
 * refusal shows inside the dialog in fixed words. What each action does is said in the same words as on a stage
 * document's Review tab (review-model.ts PROJECT_ACTION_TEXT). Every server string is set as text (dom.ts h()).
 */
import { append, h, type Child } from "./dom.js";
import { icon, type IconName } from "./icons.js";
import { overflowMenu, type OverflowItem } from "./overflow-menu.js";
import { dateInputValue, MAX_STOP_REASON, PROJECT_ACTION_TEXT } from "./review-model.js";
import { dialogField, iconButton, openDialog, stateChip, timeEl } from "./ui-parts.js";
import { ApiError, workErrorMessage, type ProjectActionKind, type ProjectRowView, type WorkApi } from "./work-api.js";
import { navClick, trackerName, type WorkNav } from "./work-rows.js";
import { holderText, renderStrip } from "./work-strip.js";

/** The Projects list's switch: open projects, parked ones, or the done and ended ones (their own request). */
export type ProjectFilter = "open" | "parked" | "done";

export const PROJECT_FILTERS: readonly { id: ProjectFilter; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "parked", label: "Parked" },
  { id: "done", label: "Done and ended" },
];

/** Whether the switch shows this row (the done list is its own request: every row of it shows under Done). */
export function inFilter(p: Pick<ProjectRowView, "state">, filter: ProjectFilter): boolean {
  if (filter === "done") return p.state === "done" || p.state === "ended";
  return p.state === filter;
}

/** The rows in list order, each child right after its parent (nested by depth); a child whose parent is not listed is a top-level row. */
export function nestProjects<T extends Pick<ProjectRowView, "id" | "parentId">>(
  rows: readonly T[],
): { row: T; depth: number }[] {
  const ids = new Set(rows.map((r) => r.id));
  const children = new Map<string, T[]>();
  for (const r of rows)
    if (r.parentId && r.parentId !== r.id && ids.has(r.parentId))
      children.set(r.parentId, [...(children.get(r.parentId) ?? []), r]);
  const out: { row: T; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (r: T, depth: number) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    out.push({ row: r, depth });
    for (const c of children.get(r.id) ?? []) walk(c, depth + 1);
  };
  for (const r of rows) if (!r.parentId || !ids.has(r.parentId)) walk(r, 0);
  // A parent loop the server never makes still lists every row once.
  for (const r of rows) walk(r, 0);
  return out;
}

/** The project a dialog acts on: enough to name it and to say what Mark done stops. */
export type ActionTarget = Pick<ProjectRowView, "id" | "name" | "state" | "canAct" | "strip">;

/** Codes for a stage someone is writing now (states/words.ts). */
const WRITING = new Set(["being_written", "being_revised"]);

/** A dialog refusal in fixed words; bad arguments get their own (the work page's invalid_request is about issue keys). */
export function projectErrorText(err: unknown): string {
  if (err instanceof ApiError && err.code === "invalid_request")
    return "That date or reason can't be used. Pick a date within a year, and keep the reason to 500 characters.";
  return workErrorMessage(err);
}

export const LABEL: Record<"park" | "unpark" | "stop" | "mark_done" | "reopen", { label: string; icon: IconName }> = {
  park: { label: "Park…", icon: "park" },
  unpark: { label: "Unpark", icon: "unpark" },
  stop: { label: "Stop…", icon: "stop" },
  mark_done: { label: "Mark project done…", icon: "done" },
  reopen: { label: "Reopen project…", icon: "reopen" },
};

/** The actions this viewer may take on the project now, in order; empty for anyone who may not act on it. */
export function projectActions(p: Pick<ProjectRowView, "state" | "canAct">): (keyof typeof LABEL)[] {
  if (!p.canAct) return [];
  if (p.state === "open") return ["park", "mark_done", "stop"];
  if (p.state === "parked") return ["unpark", "mark_done", "stop"];
  return ["reopen"];
}

/**
 * Runs one action: Unpark at once (it undoes itself), the others after their dialog. `done` runs once the action
 * went through (the page refreshes). Resolves true when it ran.
 */
export function runProjectAction(
  api: WorkApi,
  p: ActionTarget,
  action: keyof typeof LABEL,
  done: () => void,
  onError: (words: string) => void = () => undefined,
): Promise<boolean> {
  const act = (kind: ProjectActionKind, args: { reason?: string; until?: string } = {}) =>
    api.projectAction(p.id, kind, args).then(() => undefined);
  const dialog = (
    title: string,
    what: Child[],
    primary: { label: string; danger?: boolean; run: () => Promise<void> },
    extra: { fields?: HTMLElement[]; notes?: HTMLElement[]; check?: () => string | null } = {},
  ) =>
    openDialog({
      title,
      what,
      primary,
      errorText: projectErrorText,
      ...extra,
      onClosed: (ran) => {
        if (ran) done();
      },
    });
  if (action === "unpark")
    return act("unpark").then(
      () => {
        done();
        return true;
      },
      (err: unknown) => {
        onError(projectErrorText(err));
        return false;
      },
    );
  if (action === "park") {
    const date = h("input", {
      type: "date",
      attrs: { min: dateInputValue(1), max: dateInputValue(365) },
    });
    return dialog(
      `Park ${p.name}?`,
      [PROJECT_ACTION_TEXT.park],
      {
        label: "Park",
        run: () => act("park", date.value ? { until: new Date(`${date.value}T00:00:00`).toISOString() } : {}),
      },
      { fields: [dialogField("Until (optional)", date)] },
    );
  }
  if (action === "stop") {
    const reason = h("textarea", { attrs: { rows: "3", maxlength: String(MAX_STOP_REASON) } });
    return dialog(
      `Stop ${p.name}?`,
      [PROJECT_ACTION_TEXT.stop],
      { label: "Stop project", danger: true, run: () => act("stop", { reason: reason.value.trim() }) },
      {
        fields: [dialogField("Why you are stopping it", reason)],
        check: () => (reason.value.trim() === "" ? "Say why you are stopping it." : null),
      },
    );
  }
  if (action === "mark_done") {
    const writing = p.strip.stages.some((s) => WRITING.has(s.code));
    return dialog(
      `Mark ${p.name} done?`,
      [PROJECT_ACTION_TEXT.markDone, " Stages not run yet are not started."],
      { label: "Mark project done", run: () => act("mark_done") },
      {
        notes: writing
          ? [
              h(
                "p",
                { class: "dlg-warn" },
                "A stage is being written now. Its run is not stopped, and nothing starts after it.",
              ),
            ]
          : [],
      },
    );
  }
  // A note for the router: a done project asks it again what comes next, with the note (docs/states.md).
  const note = h("textarea", { attrs: { rows: "3", maxlength: String(MAX_STOP_REASON) } });
  return dialog(
    `Reopen ${p.name}?`,
    [
      "It opens again at the stage it ended on, and its router routes it again. Its history (documents, versions, earlier stages) stays.",
    ],
    {
      label: "Reopen project",
      run: () => act("reopen", note.value.trim() ? { reason: note.value.trim() } : {}),
    },
    { fields: [dialogField("Note for the router (optional): why the work is not done", note)] },
  );
}

/** The project page's head buttons: every action the viewer may take, each with its icon; Stop is tonal red. */
export function projectHeadActions(
  api: WorkApi,
  p: ActionTarget,
  done: () => void,
  onError: (words: string) => void,
): HTMLElement | null {
  const actions = projectActions(p);
  if (actions.length === 0) return null;
  return h(
    "div",
    { class: "p-actions" },
    ...actions.map((a) => {
      const b = iconButton(LABEL[a].label, LABEL[a].icon, () => void runProjectAction(api, p, a, done, onError), {
        danger: a === "stop",
        class: `pill p-act-${a}`,
      });
      b.dataset.focusKey = `project-act:${a}`;
      return b;
    }),
  );
}

/** A list row's actions: Park…/Unpark and Stop… as buttons, Mark project done… and Reopen project… in ⋯. */
function rowActions(api: WorkApi, p: ProjectRowView, done: () => void, onError: (w: string) => void): HTMLElement {
  const actions = projectActions(p);
  const buttons = actions
    .filter((a) => a === "park" || a === "unpark" || a === "stop")
    .map((a) => {
      const b = iconButton(LABEL[a].label, LABEL[a].icon, () => void runProjectAction(api, p, a, done, onError), {
        danger: a === "stop",
        class: `pill neutral p-act-${a}`,
      });
      b.dataset.focusKey = `project:${p.id}:${a}`;
      b.setAttribute("aria-label", `${LABEL[a].label.replace("…", "")} ${p.name}`);
      return b;
    });
  const items: OverflowItem[] = actions
    .filter((a) => a === "mark_done" || a === "reopen")
    .map((a) => ({
      label: LABEL[a].label,
      key: a,
      icon: LABEL[a].icon,
      onChoose: () => void runProjectAction(api, p, a, done, onError),
    }));
  const more = overflowMenu({ label: `More actions for ${p.name}`, focusKey: `project:${p.id}:more`, items });
  return h("span", { class: "card-actions" }, ...buttons, more ?? h("span", { class: "w-more-slot" }));
}

export interface ProjectListContext {
  api: WorkApi;
  nav: WorkNav;
  /** After an action went through: refetch. */
  done: () => void;
  /** A refusal outside a dialog (Unpark): shown above the list. */
  onError: (words: string) => void;
}

/** One Projects row: name and meta, the stage strip, the current stage, the last change, and the actions. */
function renderProjectTableRow(p: ProjectRowView, depth: number, ctx: ProjectListContext): HTMLTableRowElement {
  const people = [p.owner.name, p.router].filter((x): x is string => !!x).join(" · ");
  const line = [p.line, p.childProjects?.line ?? null].filter((x): x is string => !!x);
  const here = p.strip.stages.find((s) => s.here) ?? null;
  const holder = holderText(p.holder, p.working);
  return h(
    "tr",
    { class: `p-row${depth > 0 ? ` p-child p-depth-${Math.min(depth, 3)}` : ""}`, data: { projectId: p.id } },
    h(
      "td",
      { class: "p-cell-name" },
      h(
        "div",
        { class: "p-head" },
        depth > 0 ? h("span", { class: "p-child-mark", aria: { hidden: "true" } }, "↳") : null,
        h(
          "a",
          {
            class: "p-name",
            attrs: { href: p.href },
            data: { focusKey: `project:${p.id}` },
            onClick: navClick(ctx.nav, p.href),
          },
          p.name,
        ),
      ),
      h(
        "div",
        { class: "p-meta muted" },
        p.issue ? h("span", { class: "w-issue-key", title: trackerName(p.issue.provider) }, p.issue.key) : null,
        p.issue && people ? " · " : null,
        people,
      ),
      h("div", { class: `w-meta muted p-state-${p.state}` }, line.join(" · ")),
      pinnedLine(p),
    ),
    h(
      "td",
      { class: "p-cell-strip" },
      renderStrip(p.strip.stages, (href, e) => navClick(ctx.nav, href)(e), { compact: true }),
    ),
    h(
      "td",
      { class: "p-cell-now" },
      here?.chip ? stateChip(here.chip, here.code) : null,
      holder ? h("span", { class: "p-holder muted" }, `With ${holder}`) : null,
    ),
    h("td", { class: "p-cell-time" }, timeEl(p.updatedAt)),
    h("td", { class: "p-cell-act" }, rowActions(ctx.api, p, ctx.done, ctx.onError)),
  );
}

/** How many pinned documents a card or row names before "+N more". */
export const PINS_SHOWN = 3;

/** A project's pinned documents on its card or row: the first few as links, then how many more; none: nothing. */
export function pinnedLine(p: Pick<ProjectRowView, "id" | "pinned">): HTMLElement | null {
  const pins = p.pinned ?? [];
  if (pins.length === 0) return null;
  const shown = pins.slice(0, PINS_SHOWN);
  const more = pins.length - shown.length;
  return h(
    "div",
    { class: "p-pinned-line", aria: { label: "Pinned" } },
    icon("pin"),
    ...shown.flatMap((pin, i) => [
      i > 0 ? h("span", { class: "muted", aria: { hidden: "true" } }, " · ") : null,
      h(
        "a",
        {
          attrs: { href: pin.pagePath, title: pin.words },
          data: { focusKey: `project:${p.id}:pin-${pin.documentId}` },
        },
        pin.title,
      ),
    ]),
    more > 0 ? h("span", { class: "muted" }, ` · +${more} more`) : null,
  );
}

/** The Projects table, children nested under their parents. */
export function renderProjectTable(rows: readonly ProjectRowView[], ctx: ProjectListContext): HTMLElement {
  const table = h(
    "table",
    { class: "pj-table" },
    h("caption", { class: "visually-hidden" }, "Projects"),
    h(
      "thead",
      {},
      h(
        "tr",
        {},
        ...["Project", "Stages", "Now", "Changed", "Actions"].map((t) => h("th", { attrs: { scope: "col" } }, t)),
      ),
    ),
  );
  append(table, h("tbody", {}, ...nestProjects(rows).map(({ row, depth }) => renderProjectTableRow(row, depth, ctx))));
  return h("div", { class: "wl-wrap" }, table);
}

/** One project as a card: name and meta, its state line, the stage strip, the current stage, the time and actions. */
function renderProjectCard(p: ProjectRowView, depth: number, ctx: ProjectListContext): HTMLElement {
  const people = [p.owner.name, p.router].filter((x): x is string => !!x).join(" · ");
  const line = [p.line, p.childProjects?.line ?? null].filter((x): x is string => !!x);
  const here = p.strip.stages.find((s) => s.here) ?? null;
  const holder = holderText(p.holder, p.working);
  return h(
    "article",
    { class: `w-card p-card${depth > 0 ? ` p-child p-depth-${Math.min(depth, 3)}` : ""}`, data: { projectId: p.id } },
    h(
      "div",
      { class: "card-title p-head" },
      depth > 0 ? h("span", { class: "p-child-mark", aria: { hidden: "true" } }, "↳") : null,
      h(
        "a",
        {
          class: "p-name",
          attrs: { href: p.href },
          data: { focusKey: `project:${p.id}` },
          onClick: navClick(ctx.nav, p.href),
        },
        p.name,
      ),
    ),
    h(
      "div",
      { class: "p-meta muted" },
      p.issue ? h("span", { class: "w-issue-key", title: trackerName(p.issue.provider) }, p.issue.key) : null,
      p.issue && people ? " · " : null,
      people,
    ),
    h("div", { class: `w-meta muted p-state-${p.state}` }, line.join(" · ")),
    pinnedLine(p),
    renderStrip(p.strip.stages, (href, e) => navClick(ctx.nav, href)(e), { compact: true }),
    h(
      "div",
      { class: "p-now" },
      here?.chip ? stateChip(here.chip, here.code) : null,
      holder ? h("span", { class: "p-holder muted" }, `With ${holder}`) : null,
    ),
    h("div", { class: "card-foot" }, timeEl(p.updatedAt), rowActions(ctx.api, p, ctx.done, ctx.onError)),
  );
}

/** Projects as cards in a grid, children right after their parent, indented. */
export function renderProjectCards(rows: readonly ProjectRowView[], ctx: ProjectListContext): HTMLElement {
  return h(
    "ul",
    { class: "card-list card-grid p-cards", aria: { label: "Projects" } },
    ...nestProjects(rows).map(({ row, depth }) => h("li", {}, renderProjectCard(row, depth, ctx))),
  );
}

/** The switch above the list: one pressed button. */
export function renderProjectSwitch(current: ProjectFilter, pick: (f: ProjectFilter) => void): HTMLElement {
  return h(
    "div",
    { class: "p-switch", role: "group", aria: { label: "Show projects" } },
    ...PROJECT_FILTERS.map((f) =>
      h(
        "button",
        {
          type: "button",
          class: `p-switch-btn${f.id === current ? " on" : ""}`,
          attrs: { "aria-pressed": String(f.id === current) },
          data: { focusKey: `pfilter:${f.id}` },
          onClick: () => pick(f.id),
        },
        f.label,
      ),
    ),
  );
}
