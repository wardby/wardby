/**
 * The work page (`/d/`, spec §2): a sidebar (work-sidebar.ts: search, the views with their counts, Recently opened)
 * beside the main area, which shows the index (work-index.ts: Waiting for me, the Active board, Done, Projects) or the
 * project view (`/d/?issue=…`, `/d/?work=…`), switched in place with history.pushState so the address always says
 * what is shown.
 *
 * Live: one stream (/web/api/work/events) per page; a `changed` (content-free) refetches the visible view, coalesced.
 * The working markers' minutes tick in the page every 30 s. Every server string is set as text (dom.ts h()).
 */
import "./styles.css";
import "./work.css";
import { AccountNotifyApi, mountAccountMenu } from "./account-menu.js";
import { accountPage } from "./account-page.js";
import { append, clear, h } from "./dom.js";
import { fatalPage } from "./fatal.js";
import { coalesce, HiddenStopper, LiveConnection, type LiveState } from "./live.js";
import { workFaviconHref } from "../favicon.js";
import { readWorkBootstrap, WorkApi, type ProjectRef, type WorkBootstrap, type WorkQuery } from "./work-api.js";
import { isTab, throttle, WorkIndex } from "./work-index.js";
import { WorkSidebar } from "./work-sidebar.js";
import { tickTimes } from "./ui-parts.js";
import { readPage, readSaved, restorePlan, writePage, writeSaved, type PageState } from "./work-view-state.js";
import { WorkProject } from "./work-project.js";
import { navClick, type WorkNav } from "./work-rows.js";
import { tickWorking } from "./work-strip.js";

declare global {
  interface Window {
    __WARDBY__?: unknown;
  }
}

/** How often the working markers' minutes are redrawn. */
const TICK_MS = 30_000;

type Route =
  { kind: "index"; tab: string | null; query: WorkQuery } | { kind: "project"; ref: ProjectRef } | { kind: "account" };

function routeOf(loc: Location): Route {
  const q = new URLSearchParams(loc.search);
  if (q.get("view") === "account") return { kind: "account" };
  const issue = q.get("issue");
  const work = q.get("work");
  if (issue) return { kind: "project", ref: { issue } };
  if (work) return { kind: "project", ref: { work } };
  const project = q.get("project");
  if (project) return { kind: "project", ref: { project } };
  const param = (name: string, max: number) => (q.get(name) ?? "").slice(0, max);
  return {
    kind: "index",
    tab: q.get("tab"),
    query: { q: param("q", 200), agent: param("agent", 64), repo: param("repo", 200) },
  };
}

function fatal(root: HTMLElement, message: string): void {
  fatalPage(root, "Work can’t be shown", message, { onWork: true });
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
  // Who is signed in, Sign out and Slack messages, in the account menu (account-menu.ts): at the top bar's right end, in
  // the same place as on the document and design pages, never in the sidebar (which scrolls).
  const account = h("span", { class: "account" });
  mountAccountMenu(account, {
    name: boot.viewer.name ?? "member",
    guest: false,
    csrf: () => boot.csrf,
    onSignOut: () => {
      api
        .logout()
        .catch(() => undefined)
        .finally(() => location.reload());
    },
  });
  const main = h("main", { class: "work-main" });

  let route = routeOf(location);
  const nav: WorkNav = {
    go: (href) => {
      // The entry and page being left keep where they were, for Back and the next arrival.
      markEntry();
      save();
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
    else if (route.kind === "account") {
      append(crumbs, h("a", { attrs: { href: "/d/" }, onClick: navClick(nav, "/d/") }, "Work"));
      append(crumbs, h("span", { class: "muted" }, "/"), h("b", { class: "title" }, "Account"));
    } else {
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
  // Each page (an index tab, an issue or work view) remembers its own open rows, folds and scroll in this browser tab.
  const pageOf = (key: string) => readPage(() => sessionStorage, key);
  const sidebar = new WorkSidebar(nav, null);
  clear(root);
  append(
    root,
    h(
      "div",
      { class: "work-page" },
      sidebar.el,
      h("div", { class: "work-body" }, h("header", { class: "topbar" }, crumbs, liveState, account), main),
    ),
  );
  const index = new WorkIndex(
    api,
    nav,
    (waiting) => setIcon(waiting),
    pageOf,
    (side) => {
      if (side.counts) sidebar.setCounts(side.counts);
      if (side.recent) sidebar.setRecent(side.recent);
    },
  );
  /**
   * Off the index (a project, the account page) the sidebar fills its own counts and Recently opened: at most once
   * per 30 s, whatever the live changes. A failure leaves them as they were.
   */
  const sideRefresh = throttle(() => {
    void Promise.all([
      api.list("waiting", {}).catch(() => null),
      api.projectCount().catch(() => null),
      api.recent().catch(() => null),
    ]).then(([list, projects, recent]) => {
      if (route.kind === "index") return;
      if (list && "counts" in list)
        sidebar.setCounts({ ...list.counts, projects: projects?.projects ?? sidebar.shownCounts?.projects ?? null });
      if (recent) sidebar.setRecent(recent.rows);
    });
  }, 30_000);
  const project = new WorkProject(
    api,
    nav,
    (crumb, name) => {
      drawCrumbs(crumb);
      if (route.kind === "project") document.title = `${name ?? "Project"} · Wardby`;
    },
    pageOf,
  );

  const accountView = accountPage({ name: boot.viewer.name ?? null }, new AccountNotifyApi(() => boot.csrf));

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
  /** While a view is arriving (drawing, then its scroll put back), nothing is recorded: the place is not settled. */
  let arriving = false;
  /** The visible page's key and its open rows and folds. */
  const currentPage = (): { key: string; state: Omit<PageState, "scrollY"> } | null => {
    if (route.kind === "index") return { key: index.pageKey, state: index.pageState() };
    if (route.kind === "account") return null;
    const key = project.pageKey;
    return key ? { key, state: project.pageState() } : null;
  };
  /** Records the index's tab and narrowing, and the visible page's open rows, folds and scroll. */
  const save = () => {
    if (arriving) return;
    if (route.kind === "index") writeSaved(storage, index.snapshot());
    const page = currentPage();
    if (page) writePage(storage, page.key, { ...page.state, scrollY: Math.round(window.scrollY) });
  };
  /**
   * Each history entry of the page (an index tab, an issue view) keeps its own scroll position in its state, so Back
   * and Forward inside the page land where that entry was.
   */
  function markEntry(): void {
    if (arriving) return;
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
  /** After a view has drawn: put back the scroll (`y`, when there is one), then record where things are. */
  const settleScroll = (y: number | null) => {
    const done = () => {
      arriving = false;
      markEntry();
      save();
    };
    if (y === null) return done();
    requestAnimationFrame(() => {
      window.scrollTo(0, y);
      done();
    });
  };
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener(
    "scroll",
    () => {
      if (scrollTimer !== undefined) return;
      // Recorded only into the entry and page it was scrolled on: Back or Forward meanwhile drops it.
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
  project.el.addEventListener("click", () => setTimeout(save, 0));
  /**
   * Arriving at a bare /d/ (a load, the crumb): the saved tab and narrowing, shown in the address. Back or Forward to
   * a bare /d/ entry of this page keeps that entry's own default, so history moves stay where the address says.
   */
  const restore = (fromHistory: boolean) => {
    const plan = restorePlan(location.search, readSaved(storage));
    if (!plan || plan.href === null || fromHistory) return;
    history.replaceState(history.state, "", plan.href);
  };

  /** Bumped by every arrival: one that a later arrival overtook stops before it scrolls, saves or settles. */
  let showGen = 0;

  async function show(fromHistory = false): Promise<void> {
    const gen = ++showGen;
    // Back or Forward to an entry that recorded its scroll: that position, over the page's remembered one.
    const fromEntry = fromHistory ? entryScroll() : null;
    arriving = true;
    if (routeOf(location).kind === "index") restore(fromHistory);
    route = routeOf(location);
    if (route.kind === "index") {
      const r = route;
      sidebar.setRoute(isTab(r.tab) ? r.tab : null, isTab(r.tab) ? r.tab : "active", r.query);
    } else {
      sidebar.setRoute(route.kind === "project" ? "projects" : null, null);
      sideRefresh();
    }
    drawCrumbs(null);
    setIcon(index.waiting);
    try {
      if (route.kind === "index") {
        document.title = "Work · Wardby";
        mount(index.el);
        await index.show(isTab(route.tab) ? route.tab : null, route.query);
        // The default view (a bare /d/) is known once the index has picked it.
        if (gen === showGen) sidebar.setRoute(index.snapshot().tab, index.snapshot().tab, route.query);
      } else if (route.kind === "account") {
        document.title = "Account · Wardby";
        mount(accountView);
      } else {
        mount(project.el);
        await project.show(route.ref);
      }
      if (gen !== showGen) return;
      // Where to land: the history entry's own scroll; else a `#stage-<id>` link's stage; else the page's remembered
      // scroll.
      let y = fromEntry;
      if (y === null && !(route.kind === "project" && project.scrollToHash())) {
        const page = currentPage();
        y = page ? (pageOf(page.key)?.scrollY ?? null) : null;
      }
      settleScroll(y);
    } catch {
      /* the views show their own errors; an ended session has already gone to sign in */
      if (gen === showGen) arriving = false;
    }
  }
  window.addEventListener("popstate", () => {
    clearTimeout(scrollTimer);
    scrollTimer = undefined;
    void show(true);
  });

  // Live changes, reconnects and the rows' own actions (attach, detach, archive) all refetch through here.
  const refresh = coalesce(() => {
    if (route.kind !== "index") sideRefresh();
    return route.kind === "index" ? index.refresh() : route.kind === "project" ? project.refresh() : Promise.resolve();
  });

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
      // Only a reconnect refetches here: a refetch on arrival redraws the list the viewer has just been shown.
      onSynced: (first) => {
        if (!first) void refresh();
      },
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
  setInterval(() => {
    tickWorking(main);
    tickTimes(root);
  }, TICK_MS);

  void show();
  live.start();
}

main();
