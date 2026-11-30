/**
 * Where the viewer was on the work index, kept in this browser tab (sessionStorage) so coming back to `/d/` (the
 * "Work" crumb, a bare link, Back) puts them where they were: the tab, search and filters, the rows they opened, the
 * folds (Gone quiet, Done) and the scroll position. sessionStorage is per browser tab and a fresh tab starts clean.
 * Every read and write is guarded: without storage the page works and simply does not remember.
 *
 * An address that names a tab, search or filter wins over what was saved (a shared link shows what it names); the
 * same address as the saved one (Back to it) still gets the rows and scroll back.
 */
import type { Tab, WorkQuery } from "./work-api.js";

export const VIEW_KEY = "wardby.work.view";
/** At most this many expanded row ids are kept. */
const MAX_EXPANDED = 200;

const TAB_IDS: readonly Tab[] = ["waiting", "active", "approved", "projects"];

export const NO_QUERY: WorkQuery = { q: "", agent: "", repo: "" };

/** The index address for a tab and its narrowing (the Projects tab is never narrowed). */
export function indexHref(tab: Tab, query: WorkQuery = NO_QUERY): string {
  const p = new URLSearchParams({ tab });
  if (tab !== "projects") {
    if (query.q) p.set("q", query.q);
    if (query.agent) p.set("agent", query.agent);
    if (query.repo) p.set("repo", query.repo);
  }
  return `/d/?${p.toString()}`;
}

export interface SavedView {
  tab: Tab;
  query: WorkQuery;
  expanded: string[];
  folds: { quiet: boolean; done: boolean };
  scrollY: number;
}

const isString = (v: unknown): v is string => typeof v === "string";

function parse(raw: string): SavedView | null {
  const v = JSON.parse(raw) as Partial<SavedView> | null;
  if (!v || typeof v !== "object") return null;
  const q = v.query;
  if (!TAB_IDS.includes(v.tab as Tab)) return null;
  if (!q || !isString(q.q) || !isString(q.agent) || !isString(q.repo)) return null;
  if (!Array.isArray(v.expanded) || !v.expanded.every(isString)) return null;
  if (!v.folds || typeof v.folds.quiet !== "boolean" || typeof v.folds.done !== "boolean") return null;
  if (typeof v.scrollY !== "number" || !Number.isFinite(v.scrollY)) return null;
  return {
    tab: v.tab as Tab,
    query: { q: q.q.slice(0, 200), agent: q.agent.slice(0, 64), repo: q.repo.slice(0, 200) },
    expanded: v.expanded.slice(0, MAX_EXPANDED),
    folds: { quiet: v.folds.quiet, done: v.folds.done },
    scrollY: Math.max(0, v.scrollY),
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
    storage().setItem(VIEW_KEY, JSON.stringify({ ...view, expanded: view.expanded.slice(0, MAX_EXPANDED) }));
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
  const named = ["tab", "q", "agent", "repo"].some((k) => p.has(k));
  if (!named) return { href: indexHref(saved.tab, saved.query), view: saved };
  const target = indexHref(saved.tab, saved.query);
  const here = indexHref((p.get("tab") ?? "") as Tab, {
    q: p.get("q") ?? "",
    agent: p.get("agent") ?? "",
    repo: p.get("repo") ?? "",
  });
  return here === target ? { href: null, view: saved } : null;
}

/** The expanded row ids that are still among `rowIds`, in their saved order. */
export function keepExisting(expanded: readonly string[], rowIds: readonly string[]): string[] {
  const there = new Set(rowIds);
  return expanded.filter((id) => there.has(id));
}
