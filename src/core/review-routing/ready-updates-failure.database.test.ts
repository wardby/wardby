/**
 * A failed read of the ready updates (states/load.ts readyUpdates) never fails the routing of a review action: the
 * router is still started, its task without update lines. Skipped without DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPrismaClient } from "../db.js";
import { World } from "../states/world.test-support.js";

vi.mock("../states/load.js", async (original) => ({
  ...(await original<typeof import("../states/load.js")>()),
  readyUpdates: vi.fn(async () => {
    throw new Error("ready updates not read");
  }),
}));

describe.skipIf(!process.env.DATABASE_URL)("routing when ready updates fail (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const world = new World(db);

  beforeAll(async () => {
    await world.setUp({ routing: true });
  }, 60_000);

  afterAll(async () => {
    await world.tearDown();
    await db.$disconnect();
  });

  it("the router still starts on the review action", async () => {
    const directions = await world.startStage("Directions");
    await world.submit(directions, [world.lee, world.priya]);
    expect(world.routerTasks.length).toBeGreaterThan(0);
    expect(world.routerTasks.some((t) => t.includes("Update the"))).toBe(false);
  });
});
