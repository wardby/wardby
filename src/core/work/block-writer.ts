/**
 * The issue documents block's outbox (work index spec §3). Task 13 fills this in; until then a new link asks for
 * nothing.
 */
import type { PrismaClient } from "#prisma";

/** Asks for the issue's block to be rewritten (combined with other changes within 2 minutes). */
export async function requestBlockWrite(_db: PrismaClient, _workItemId: string, _now?: Date): Promise<void> {}
