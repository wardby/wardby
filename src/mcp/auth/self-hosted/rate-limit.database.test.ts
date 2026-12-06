/** PostgresRateLimiter's peek against real PostgreSQL: it refuses exactly when the next check would, counting nothing. */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../../core/db.js";
import { PostgresRateLimiter, RateLimitError } from "./rate-limit.js";

describe.skipIf(!process.env.DATABASE_URL)("PostgresRateLimiter peek (database)", () => {
  const db = createPrismaClient();
  const bucket = `peek-${randomUUID()}`;
  const hash = { hash: (v: string) => `test-peek:${v}` };
  afterAll(async () => {
    await db.authRateLimit.deleteMany({ where: { key: { startsWith: `test-peek:${bucket}` } } });
    await db.$disconnect();
  });

  it("passes below the limit, refuses at it, and never counts", async () => {
    const limiter = new PostgresRateLimiter(db, hash, 3_600_000);
    const hits = async () =>
      (await db.authRateLimit.findFirst({ where: { key: { startsWith: `test-peek:${bucket}` } } }))?.hits ?? 0;
    await limiter.peek(bucket, "doc", 2);
    expect(await hits()).toBe(0);
    await limiter.check(bucket, "doc", 2);
    await limiter.peek(bucket, "doc", 2);
    expect(await hits()).toBe(1);
    await limiter.check(bucket, "doc", 2);
    await expect(limiter.peek(bucket, "doc", 2)).rejects.toBeInstanceOf(RateLimitError);
    expect(await hits()).toBe(2);
    await expect(limiter.check(bucket, "doc", 2)).rejects.toBeInstanceOf(RateLimitError);
  });
});
