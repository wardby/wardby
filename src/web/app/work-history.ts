/**
 * The project page's History box (work-project.ts columns): review events on the project's documents you can read,
 * newest first, then the project's start.
 *
 * - Collapsed by default to the newest HISTORY_FOLDED, with "Show all (N)" when there are more; N counts every entry
 *   you can read. Open, it shows what is loaded, and "Show more" reads the page before the last one
 *   (`WorkApi.projectHistory`), back to the project's start. Whether it is open, the older pages and the open notes
 *   are kept in a HistoryState the page holds for its session: nothing is saved.
 * - Each event is one line: when, who and what, then the document and version. A long title is cut with an
 *   ellipsis; the full title is the link's tooltip and accessible name. A note is one line under it, and a click
 *   shows it whole.
 *
 * Every piece of server text (names, titles, notes) is set as text (dom.ts).
 */
import { h } from "./dom.js";
import { EVENT_LABEL } from "./review-model.js";
import { timeEl } from "./ui-parts.js";
import { workErrorMessage, type ProjectHistoryView } from "./work-api.js";

/** How many entries History shows before "Show all". */
export const HISTORY_FOLDED = 5;

/** What the page keeps for its session about one project's History. */
export interface HistoryState {
  open: boolean;
  /**
   * Everything shown when Show more last loaded (the first page then, and every page since), oldest last, and whether
   * older entries still remain after them.
   */
  older: ProjectHistoryView[];
  olderMore: boolean | null;
  loading: boolean;
  error: string | null;
  /** The entries (by key) whose note is shown whole. */
  notes: Set<string>;
}

export const historyState = (): HistoryState => ({
  open: false,
  older: [],
  olderMore: null,
  loading: false,
  error: null,
  notes: new Set(),
});

export interface HistoryProps {
  projectId: string;
  /** The first page, as the project view carries it. */
  entries: readonly ProjectHistoryView[];
  /** Every entry you can read, the project's start included. */
  count: number;
  /** Entries older than the first page remain. */
  more: boolean;
  state: HistoryState;
  load: (projectId: string, before: string) => Promise<{ entries: ProjectHistoryView[]; more: boolean }>;
  redraw: () => void;
}

const keyOf = (e: ProjectHistoryView): string => e.id ?? "start";

/** The first page, then the older pages, each entry once (a refresh can move an event into the first page). */
function merged(entries: readonly ProjectHistoryView[], older: readonly ProjectHistoryView[]): ProjectHistoryView[] {
  const seen = new Set(entries.map(keyOf));
  return [...entries, ...older.filter((e) => !seen.has(keyOf(e)))];
}

export function renderHistory(p: HistoryProps): HTMLElement {
  const s = p.state;
  const all = merged(p.entries, s.older);
  const more = s.olderMore ?? p.more;
  const folds = p.count > HISTORY_FOLDED || all.length > HISTORY_FOLDED;
  const shown = s.open ? all : all.slice(0, HISTORY_FOLDED);

  const showMore = () => {
    const last = all.at(-1);
    if (!last?.id || s.loading) return;
    s.loading = true;
    s.error = null;
    p.redraw();
    p.load(p.projectId, last.id).then(
      (page) => {
        // Keep the first page this one was read after, not only the new page: a live refresh can replace the first
        // page with a newer 20, and its old tail (newer than this page, older than the new first page) would
        // otherwise drop out of the middle of the list.
        s.older = [...merged(p.entries, s.older), ...page.entries];
        s.olderMore = page.more;
        s.loading = false;
        p.redraw();
      },
      (err: unknown) => {
        s.loading = false;
        s.error = workErrorMessage(err);
        p.redraw();
      },
    );
  };

  return h(
    "section",
    { class: "p-history", aria: { labelledby: "p-history-h" } },
    h("h2", { attrs: { id: "p-history-h" } }, "History"),
    h(
      "div",
      { class: "p-box p-history-box" },
      h("ol", { class: "p-history-list" }, ...shown.map((e) => row(e, s))),
      folds
        ? h(
            "div",
            { class: "p-history-foot" },
            s.open
              ? null
              : h(
                  "button",
                  {
                    type: "button",
                    data: { focusKey: "history:all" },
                    onClick: () => {
                      s.open = true;
                      p.redraw();
                    },
                  },
                  `Show all (${p.count})`,
                ),
            s.open && more
              ? h(
                  "button",
                  {
                    type: "button",
                    disabled: s.loading,
                    aria: s.loading ? { busy: "true" } : {},
                    data: { focusKey: "history:more" },
                    onClick: showMore,
                  },
                  s.loading ? "Loading…" : "Show more",
                )
              : null,
            s.open
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "p-history-fewer",
                    data: { focusKey: "history:fewer" },
                    onClick: () => {
                      s.open = false;
                      p.redraw();
                    },
                  },
                  "Show fewer",
                )
              : null,
            s.error ? h("span", { class: "w-error", role: "alert" }, s.error) : null,
          )
        : null,
    ),
  );
}

function row(e: ProjectHistoryView, s: HistoryState): HTMLLIElement {
  const when = timeEl(e.at, { class: "p-history-when" });
  if (e.kind === "project_started") {
    return h(
      "li",
      {},
      when,
      h("div", { class: "p-history-body" }, h("p", { class: "p-history-line" }, "Project started")),
    );
  }
  const name = e.document ? `${e.document.title}${e.version ? ` v${e.version}` : ""}` : null;
  const key = keyOf(e);
  const open = s.notes.has(key);
  return h(
    "li",
    {},
    when,
    h(
      "div",
      { class: "p-history-body" },
      h(
        "p",
        { class: "p-history-line" },
        h("span", { class: "p-history-what" }, `${e.actor ?? "Someone"} ${EVENT_LABEL[e.kind] ?? e.kind}`),
        e.document && name
          ? h(
              "a",
              {
                class: "p-history-doc",
                title: name,
                aria: { label: name },
                attrs: { href: e.document.pagePath },
                data: { focusKey: `history:doc:${key}` },
              },
              h("span", { class: "p-history-title" }, e.document.title),
              e.version ? h("span", { class: "p-history-v" }, `v${e.version}`) : null,
            )
          : null,
      ),
      e.note
        ? h(
            "button",
            {
              type: "button",
              class: "p-history-note",
              title: e.note,
              aria: { expanded: String(open) },
              data: { focusKey: `history:note:${key}` },
              onClick: (ev) => {
                const btn = ev.currentTarget as HTMLButtonElement;
                const now = !s.notes.has(key);
                if (now) s.notes.add(key);
                else s.notes.delete(key);
                btn.setAttribute("aria-expanded", String(now));
              },
            },
            `“${e.note}”`,
          )
        : null,
    ),
  );
}
