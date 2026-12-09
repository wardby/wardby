/**
 * Where the viewer was on the work page, kept in this browser tab (sessionStorage: per browser tab, survives
 * navigation, a fresh tab starts clean). Every read and write is guarded: without storage the page works and simply
 * does not remember.
 *
 * - The saved view (VIEW_KEY): the index's tab, search and filters, so a bare `/d/` (the "Work" crumb, a link) opens
 *   where the viewer was. An address that names a tab, search or filter wins (a shared link shows what it names).
 * - The page map (PAGES_KEY): per page (each index tab, each issue or work view), its open rows, open folds (Gone
 *   quiet, Done) and scroll, restored on every arrival at that page. Least recently written first out, at most
 *   MAX_PAGES pages.
 */
import type { Tab, WorkQuery } from "./work-api.js";

export const VIEW_KEY = "wardby.work.view";
/** At most this many expanded row ids are kept. */
const MAX_EXPANDED = 200;

const TAB_IDS: readonly Tab[] = ["waiting", "active", "approved", "projects"];

export const NO_QUERY: WorkQuery = { q: "", agent: "", repo: "", label: "" };

/** The index address for a tab and its narrowing (the Projects tab is never narrowed). */
export function indexHref(tab: Tab, query: WorkQuery = NO_QUERY): string {
  const p = new URLSearchParams({ tab });
  if (tab !== "projects") {
    if (query.q) p.set("q", query.q);
    if (query.agent) p.set("agent", query.agent);
    if (query.repo) p.set("repo", query.repo);
    if (query.label) p.set("label", query.label);
  }
  return `/d/?${p.toString()}`;
}

export interface SavedView {
  tab: Tab;
  query: WorkQuery;
}

const isString = (v: unknown): v is string => typeof v === "string";

function parse(raw: string): SavedView | null {
  const v = JSON.parse(raw) as Partial<SavedView> | null;
  if (!v || typeof v !== "object") return null;
  const q = v.query;
  if (!TAB_IDS.includes(v.tab as Tab)) return null;
  if (!q || !isString(q.q) || !isString(q.agent) || !isString(q.repo)) return null;
  return {
    tab: v.tab as Tab,
    query: {
      q: q.q.slice(0, 200),
      agent: q.agent.slice(0, 64),
      repo: q.repo.slice(0, 200),
      // A view saved before labels existed has none.
      label: isString(q.label) ? q.label.slice(0, 60) : "",
    },
  };
}

/** The saved view, or null when there is none, it is malformed, or storage is not available. */
export function readSaved(storage: () => Storage = () => sessionStorage): SavedView | null {
  try {
    const raw = storage().getItem(VIEW_KEY);
    return raw ? parse(raw) : null;
  } catch {
    return null;
  }
}

/** Saves the view; storage that is full, blocked or missing is ignored. */
export function writeSaved(storage: () => Storage, view: SavedView): void {
  try {
    storage().setItem(VIEW_KEY, JSON.stringify({ tab: view.tab, query: view.query }));
  } catch {
    /* no storage: nothing is remembered */
  }
}

/**
 * What to restore on arriving at the index with this `search`: for a bare `/d/`, the saved view and the address to
 * show it at (`href`); for an address naming the same tab, search and filters as the saved view (Back), the view with
 * no new address; for any other address, nothing (the address wins).
 */
export function restorePlan(search: string, saved: SavedView | null): { href: string | null; view: SavedView } | null {
  if (!saved) return null;
  const p = new URLSearchParams(search);
  const named = ["tab", "q", "agent", "repo", "label"].some((k) => p.has(k));
  if (!named) return { href: indexHref(saved.tab, saved.query), view: saved };
  const target = indexHref(saved.tab, saved.query);
  const here = indexHref((p.get("tab") ?? "") as Tab, {
    q: p.get("q") ?? "",
    agent: p.get("agent") ?? "",
    repo: p.get("repo") ?? "",
    label: p.get("label") ?? "",
  });
  return here === target ? { href: null, view: saved } : null;
}

/** The expanded row ids that are still among `rowIds`, in their saved order. */
export function keepExisting(expanded: readonly string[], rowIds: readonly string[]): string[] {
  const there = new Set(rowIds);
  return expanded.filter((id) => there.has(id));
}

// ---- the page map ---------------------------------------------------------------

export const PAGES_KEY = "wardby.work.pages";
/** At most this many pages are remembered; the least recently written goes first. */
export const MAX_PAGES = 50;

/** One page's place: its open rows, open folds and scroll. */
export interface PageState {
  expanded: string[];
  /** `stopped`: the Done tab's Stopped fold (absent in a page saved before it existed). */
  folds: { quiet: boolean; done: boolean; stopped?: boolean };
  scrollY: number;
}

/** The page a route shows: `index:<tab>`, `issue:<provider>:<key>` or `work:<setId>`. */
export function pageKey(
  page: { kind: "index"; tab: Tab } | { kind: "project"; ref: { issue: string } | { work: string } },
): string {
  if (page.kind === "index") return `index:${page.tab}`;
  return "issue" in page.ref ? `issue:${page.ref.issue}` : `work:${page.ref.work}`;
}

function parsePage(v: unknown): PageState | null {
  const p = v as Partial<PageState> | null;
  if (!p || typeof p !== "object") return null;
  if (!Array.isArray(p.expanded) || !p.expanded.every(isString)) return null;
  if (!p.folds || typeof p.folds.quiet !== "boolean" || typeof p.folds.done !== "boolean") return null;
  if (typeof p.scrollY !== "number" || !Number.isFinite(p.scrollY)) return null;
  return {
    expanded: p.expanded.slice(0, MAX_EXPANDED),
    folds: {
      quiet: p.folds.quiet,
      done: p.folds.done,
      ...(typeof p.folds.stopped === "boolean" ? { stopped: p.folds.stopped } : {}),
    },
    scrollY: Math.max(0, p.scrollY),
  };
}

/** The stored map, most recently written last; anything malformed reads as empty. */
function readPages(storage: () => Storage): [string, unknown][] {
  const raw = storage().getItem(PAGES_KEY);
  if (!raw) return [];
  const list = JSON.parse(raw) as unknown;
  if (!Array.isArray(list)) return [];
  return list.filter((e): e is [string, unknown] => Array.isArray(e) && e.length === 2 && typeof e[0] === "string");
}

/** One page's remembered place, or null (none, malformed, or no storage). */
export function readPage(storage: () => Storage, key: string): PageState | null {
  try {
    const found = readPages(storage).find(([k]) => k === key);
    return found ? parsePage(found[1]) : null;
  } catch {
    return null;
  }
}

/** Remembers one page's place, as the most recent; the oldest beyond MAX_PAGES are dropped. */
export function writePage(storage: () => Storage, key: string, state: PageState): void {
  try {
    let list: [string, unknown][] = [];
    try {
      list = readPages(storage);
    } catch {
      list = [];
    }
    const next = [
      ...list.filter(([k]) => k !== key),
      [key, { ...state, expanded: state.expanded.slice(0, MAX_EXPANDED) }] as [string, unknown],
    ].slice(-MAX_PAGES);
    storage().setItem(PAGES_KEY, JSON.stringify(next));
  } catch {
    /* no storage: nothing is remembered */
  }
}

/** The page's place with only the rows still among `rowIds`. */
export function prunePage(state: PageState, rowIds: readonly string[]): PageState {
  return { ...state, expanded: keepExisting(state.expanded, rowIds) };
}
