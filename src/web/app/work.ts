/**
 * The work index page (`/d/`, spec §2): the index (tabs, rows, Recently opened) and the project view
 * (`/d/?issue=…`, `/d/?work=…`), switched in place with history.pushState so the address always says what is shown.
 *
 * Live: one stream (/web/api/work/events) per page; a `changed` (content-free) refetches the visible view, coalesced.
 * The working markers' minutes tick in the page every 30 s. Every server string is set as text (dom.ts h()).
 */
import "./styles.css";
import "./work.css";
import { append, clear, h } from "./dom.js";
import { coalesce, HiddenStopper, LiveConnection, type LiveState } from "./live.js";
import { workFaviconHref } from "../favicon.js";
import { readWorkBootstrap, WorkApi, type WorkBootstrap, type WorkQuery } from "./work-api.js";
import { isTab, WorkIndex } from "./work-index.js";
import { readSaved, restorePlan, writeSaved } from "./work-view-state.js";
import { WorkProject, type ProjectRef } from "./work-project.js";
import { navClick, type WorkNav } from "./work-rows.js";
import { tickWorking } from "./work-strip.js";

declare global {
  interface Window {
    __WARDBY__?: unknown;
  }
}

/** How often the working markers' minutes are redrawn. */
const TICK_MS = 30_000;

type Route = { kind: "index"; tab: string | null; query: WorkQuery } | { kind: "project"; ref: ProjectRef };

function routeOf(loc: Location): Route {
  const q = new URLSearchParams(loc.search);
  const issue = q.get("issue");
  const work = q.get("work");
  if (issue) return { kind: "project", ref: { issue } };
  if (work) return { kind: "project", ref: { work } };
  const param = (name: string, max: number) => (q.get(name) ?? "").slice(0, max);
  return {
    kind: "index",
    tab: q.get("tab"),
    query: { q: param("q", 200), agent: param("agent", 64), repo: param("repo", 200) },
  };
}

function fatal(root: HTMLElement, message: string): void {
  clear(root);
  root.append(h("main", { class: "fatal" }, h("h1", {}, "Work can't be shown"), h("p", {}, message)));
}

function main(): void {
  const root = document.getElementById("app");
  if (!root) return;
  let boot: WorkBootstrap;
  try {
    boot = readWorkBootstrap(window.__WARDBY__);
  } catch {
    return fatal(root, "The page is missing its settings. Reload to try again.");
  }
  // An ended session sends the page to sign in, from any request (as the document pages do).
  const api = new WorkApi(boot, () => location.assign(boot.loginUrl));

  // ---- the shell ----
  const crumbs = h("nav", { class: "crumbs", aria: { label: "Breadcrumbs" } });
  const liveState = h("span", { class: "live-state", role: "status" });
  const who = h("span", { class: "who-am-i" }, `Signed in as ${boot.viewer.name ?? "member"}`);
  const signOut = h(
    "button",
    {
      type: "button",
      onClick: () => {
        api
          .logout()
          .catch(() => undefined)
          .finally(() => location.reload());
      },
    },
    "Sign out",
  );
  const main = h("main", { class: "work-main" });
  clear(root);
  append(
    root,
    h("div", { class: "work-page" }, h("header", { class: "topbar" }, crumbs, liveState, who, signOut), main),
  );

  let route = routeOf(location);
  const nav: WorkNav = {
    go: (href) => {
      // The entry being left keeps where it was scrolled to, for Back.
      markEntry();
      history.pushState(null, "", href);
      void show();
    },
    refresh: () => void refresh(),
    now: () => Date.now(),
  };
  const drawCrumbs = (project: string | null) => {
    // The trail starts at Work, as the document and design pages' trails do.
    clear(crumbs);
    if (route.kind === "index") append(crumbs, h("b", { class: "title" }, "Work"));
    else {
      append(crumbs, h("a", { attrs: { href: "/d/" }, onClick: navClick(nav, "/d/") }, "Work"));
      if (project) append(crumbs, h("span", { class: "muted" }, "/"), h("b", { class: "title" }, project));
    }
  };
  // The tab icon: a gold dot while something waits for the viewer (the index's loaded count, on every refetch);
  // the plain icon on the issue view, which loads no such count.
  const icon = () => document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  const setIcon = (waiting: number | null) => {
    const el = icon();
    const href = workFaviconHref(route.kind === "index" ? waiting : null);
    if (el && el.getAttribute("href") !== href) el.setAttribute("href", href);
  };
  const index = new WorkIndex(api, nav, (waiting) => setIcon(waiting));
  const project = new WorkProject(api, nav, (crumb, name) => {
    drawCrumbs(crumb);
    if (route.kind === "project") document.title = `${name ?? "Project"} · Wardby`;
  });

  // The server's first frame, so the first paint needs no request.
  const initial = boot.initial;
  if (initial && "tab" in initial) index.seed(initial);
  if (initial && "project" in initial && route.kind === "project") project.seed(route.ref, initial.project);
  delete boot.initial;

  /** Puts the view in place only when it changes, so a tab switch keeps focus on the tab. */
  const mount = (el: HTMLElement) => {
    if (main.firstChild !== el || main.childNodes.length !== 1) main.replaceChildren(el);
  };

  // ---- remembering the index (work-view-state.ts) ----
  // The page puts the scroll back itself, after the rows (which load async) are drawn.
  try {
    history.scrollRestoration = "manual";
  } catch {
    /* not supported: the browser restores what it can */
  }
  const storage = () => sessionStorage;
  /** A remembered scroll position waiting for the rows; saving waits for it too, so a short page saves no 0. */
  let pendingScroll: number | null = null;
  const save = () => {
    if (route.kind !== "index" || pendingScroll !== null) return;
    writeSaved(storage, { ...index.snapshot(), scrollY: Math.round(window.scrollY) });
  };
  /**
   * Each history entry of the page (an index tab, an issue view) keeps its own scroll position in its state, so Back
   * and Forward inside the page land where that entry was.
   */
  function markEntry(): void {
    if (pendingScroll !== null) return;
    try {
      const state: unknown = history.state;
      const base = state && typeof state === "object" ? (state as Record<string, unknown>) : {};
      history.replaceState({ ...base, workScroll: Math.round(window.scrollY) }, "", location.href);
    } catch {
      /* the entry keeps no scroll */
    }
  }
  const entryScroll = (): number | null => {
    const state: unknown = history.state;
    const y = state && typeof state === "object" ? (state as { workScroll?: unknown }).workScroll : undefined;
    return typeof y === "number" && Number.isFinite(y) ? y : null;
  };
  /** After a view has drawn: put back the scroll waiting for it, then record where things are. */
  const settleScroll = () => {
    const y = pendingScroll;
    if (y === null) {
      markEntry();
      save();
      return;
    }
    requestAnimationFrame(() => {
      window.scrollTo(0, y);
      pendingScroll = null;
      markEntry();
      save();
    });
  };
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener(
    "scroll",
    () => {
      if (scrollTimer !== undefined) return;
      // Recorded only into the entry it was scrolled on: Back or Forward meanwhile drops it.
      const href = location.href;
      scrollTimer = setTimeout(() => {
        scrollTimer = undefined;
        if (location.href !== href) return;
        markEntry();
        save();
      }, 250);
    },
    { passive: true },
  );
  // Row toggles, folds and the rows' own actions change what is open: saved after their handlers ran.
  index.el.addEventListener("click", () => setTimeout(save, 0));
  /**
   * Arriving at the index: a bare /d/ (a load, the crumb) takes the saved view, shown in the address; the same
   * address takes its place back. Back or Forward to a bare /d/ entry of this page keeps that entry's own default (the
   * view is still in memory), so history moves stay where the address says.
   */
  const restore = (fromHistory: boolean) => {
    const plan = restorePlan(location.search, readSaved(storage));
    if (!plan || (fromHistory && plan.href !== null)) return;
    if (plan.href) history.replaceState(history.state, "", plan.href);
    index.restore(plan.view);
    pendingScroll = plan.view.scrollY;
  };

  async function show(fromHistory = false): Promise<void> {
    // Back or Forward to an entry that recorded its scroll: that position, over any remembered view's.
    const fromEntry = fromHistory ? entryScroll() : null;
    if (routeOf(location).kind === "index") restore(fromHistory);
    if (fromEntry !== null) pendingScroll = fromEntry;
    route = routeOf(location);
    drawCrumbs(null);
    setIcon(index.waiting);
    try {
      if (route.kind === "index") {
        document.title = "Work · Wardby";
        mount(index.el);
        await index.show(isTab(route.tab) ? route.tab : null, route.query);
      } else {
        mount(project.el);
        await project.show(route.ref);
        if (pendingScroll === null) project.scrollToHash();
      }
      settleScroll();
    } catch {
      /* the views show their own errors; an ended session has already gone to sign in */
      pendingScroll = null;
    }
  }
  window.addEventListener("popstate", () => {
    clearTimeout(scrollTimer);
    scrollTimer = undefined;
    void show(true);
  });

  // Live changes, reconnects and the rows' own actions (attach, detach, archive) all refetch through here.
  const refresh = coalesce(() => (route.kind === "index" ? index.refresh() : project.refresh()));

  // ---- live ----
  const setLive = (state: LiveState) => {
    liveState.className = `live-state ${state}`;
    liveState.textContent = state === "live" ? "Live" : state === "offline" ? "Reconnecting…" : "";
  };
  const live = new LiveConnection(
    "/web/api/work/events",
    {},
    {
      onMessage: (m) => {
        if (m.event === "changed") void refresh();
      },
      onReconnect: () => void refresh(),
      onState: setLive,
    },
  );
  const stopper = new HiddenStopper({
    stop: () => live.stop(),
    resume: () => {
      live.start();
      void refresh();
    },
  });
  document.addEventListener("visibilitychange", () => stopper.visible(document.visibilityState === "visible"));
  setInterval(() => tickWorking(main), TICK_MS);

  void show();
  live.start();
}

main();
