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
import { ApiError, readWorkBootstrap, WorkApi, type WorkBootstrap } from "./work-api.js";
import { isTab, navClick, WorkIndex, type WorkNav } from "./work-index.js";
import { WorkProject, type ProjectRef } from "./work-project.js";
import { tickWorking } from "./work-strip.js";

declare global {
  interface Window {
    __WARDBY__?: unknown;
  }
}

/** How often the working markers' minutes are redrawn. */
const TICK_MS = 30_000;

type Route = { kind: "index"; tab: string | null; q: string } | { kind: "project"; ref: ProjectRef };

function routeOf(loc: Location): Route {
  const q = new URLSearchParams(loc.search);
  const issue = q.get("issue");
  const work = q.get("work");
  if (issue) return { kind: "project", ref: { issue } };
  if (work) return { kind: "project", ref: { work } };
  return { kind: "index", tab: q.get("tab"), q: (q.get("q") ?? "").slice(0, 200) };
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
  const api = new WorkApi(boot);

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
      history.pushState(null, "", href);
      void show();
    },
    now: () => Date.now(),
  };
  const drawCrumbs = (project: string | null) => {
    clear(crumbs);
    append(crumbs, h("span", { class: "muted" }, "Wardby"), h("span", { class: "muted" }, "/"));
    if (route.kind === "index") append(crumbs, h("b", { class: "title" }, "Work"));
    else {
      append(crumbs, h("a", { attrs: { href: "/d/" }, onClick: navClick(nav, "/d/") }, "Work"));
      if (project) append(crumbs, h("span", { class: "muted" }, "/"), h("b", { class: "title" }, project));
    }
  };
  const index = new WorkIndex(api, nav);
  const project = new WorkProject(api, nav, (name) => drawCrumbs(name));

  // The server's first frame, so the first paint needs no request.
  const initial = boot.initial;
  if (initial && "tab" in initial) index.seed(initial);
  if (initial && "project" in initial && route.kind === "project") project.seed(route.ref, initial.project);
  delete boot.initial;

  const signedOut = (err: unknown) => {
    if (err instanceof ApiError && err.code === "web_session_required") location.assign(boot.loginUrl);
  };

  async function show(): Promise<void> {
    route = routeOf(location);
    drawCrumbs(null);
    clear(main);
    try {
      if (route.kind === "index") {
        document.title = "Work · Wardby";
        main.append(index.el);
        await index.show(isTab(route.tab) ? route.tab : null, route.q);
      } else {
        main.append(project.el);
        await project.show(route.ref);
        document.title = "Project · Wardby";
        project.scrollToHash();
      }
    } catch (err) {
      signedOut(err);
    }
  }
  window.addEventListener("popstate", () => void show());

  const refresh = coalesce(async () => {
    try {
      await (route.kind === "index" ? index.refresh() : project.refresh());
    } catch (err) {
      signedOut(err);
    }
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
