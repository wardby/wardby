/** The built-in router tools' names (router-finish-tools.ts), apart so tool-names.ts imports no project code. */
export const PROJECT_DONE_TOOL_NAME = "project_done";
export const PROJECT_WAITING_TOOL_NAME = "project_waiting";
export const ROUTER_FINISH_TOOL_NAMES: ReadonlySet<string> = new Set([
  PROJECT_DONE_TOOL_NAME,
  PROJECT_WAITING_TOOL_NAME,
]);

/** How a router's projects finish (docs/states.md "How a router finishes"); stored on Agent.routerFinish. */
export const ROUTER_FINISHES = ["implicit", "explicit"] as const;
export type RouterFinish = (typeof ROUTER_FINISHES)[number];
