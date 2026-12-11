import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { buildHelpCatalog, type HelpCatalog } from "./catalog.js";
import { searchHelp } from "./search.js";

let catalog: HelpCatalog;
beforeAll(async () => {
  catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
});

const top3 = (query: string) =>
  searchHelp(catalog, query)
    .slice(0, 3)
    .map((r) => r.page.id);

describe("event subscriptions help", () => {
  it.each(["subscribe", "notify me", "event", "watch a router", "notify me when a run fails"])(
    "finds the subscribe article for %s",
    (query) => {
      expect(top3(query)).toContain("subscribe-to-events");
    },
  );

  it.each([
    ["list_event_kinds", "list-event-kinds"],
    ["list_subscriptions", "list-subscriptions"],
    ["unsubscribe", "unsubscribe-from-events"],
    ["mute_subscription", "unsubscribe-from-events"],
    ["subscription_invalid", "errors/subscription-invalid"],
    ["subscription_target_invalid", "errors/subscription-target-invalid"],
    ["subscription_not_found", "errors/subscription-not-found"],
    ["subscription_limit", "errors/subscription-limit"],
  ])("finds %s", (query, id) => {
    expect(top3(query)).toContain(id);
  });
});
