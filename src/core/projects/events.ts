/**
 * Project change events: after a write that changes what a project shows commits (its state, a stage's state, a new
 * stage or set, a document joining a stage's set, a pin or a marker), the code sends
 * `pg_notify('wardby_projects', '{"projectId":…}')`; every server replica's projects bus hears it and the web layer
 * tells the pages showing that project to refetch (the project page's work stream, a stage document's side bar).
 *
 * Events carry a project id only — never names, titles, reasons or state words — so no content (and no secret value)
 * can travel this path. A page that hears one refetches through the access-checked page API.
 *
 * Sent after the write commits, best effort: a failed notify is logged by error name and never fails the write. A
 * lost event is covered by the pages' refetch on every reconnect and the bus's resync.
 */
import { z } from "zod";
import type { PrismaClient } from "#prisma";
import { createListenBus, type ListenBus, type ListenBusOptions } from "../listen-bus.js";
import { logger } from "../logger.js";

export const PROJECTS_CHANNEL = "wardby_projects";

export const ProjectEventSchema = z
  .object({
    projectId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  })
  .strict();
export type ProjectEvent = z.infer<typeof ProjectEventSchema>;

export type ProjectEventBus = ListenBus<ProjectEvent>;

const log = logger.child({ module: "project-events" });

export function createProjectEventBus(options: ListenBusOptions): ProjectEventBus {
  return createListenBus(
    { channel: PROJECTS_CHANNEL, name: "projects event bus", schema: ProjectEventSchema },
    options,
  );
}

type Db = Pick<PrismaClient, "$executeRaw">;

const errorName = (err: unknown) => (err instanceof Error ? err.name : typeof err);

/*
 * Each notify is one statement: it finds the project (and its parent) and sends both events, so a write that tells its
 * project pays one round trip. The payload is built from the stored ids alone; every bus checks it on receipt
 * (ProjectEventSchema).
 */

/**
 * Tells every replica that a project changed, and its parent project (whose page counts its child projects and lists
 * their pins). Call after the write commits, with the client (not a transaction). Nothing for a project that does not
 * exist. Never throws.
 */
export async function notifyProjectChange(db: Db, projectId: string | null | undefined): Promise<void> {
  if (!projectId) return;
  try {
    await db.$executeRaw`
      WITH t AS (SELECT "id", "parentProjectId" FROM "Project" WHERE "id" = ${projectId})
      SELECT pg_notify(${PROJECTS_CHANNEL}, json_build_object('projectId', x."id")::text)
      FROM (SELECT "id" FROM t UNION SELECT "parentProjectId" FROM t WHERE "parentProjectId" IS NOT NULL) x`;
  } catch (err) {
    log.warn({ errorName: errorName(err) }, "could not send a project event");
  }
}

/** notifyProjectChange for the project whose stage holds this set; nothing when the set is in no stage. Never throws. */
export async function notifyProjectOfSet(db: Db, setId: string | null | undefined): Promise<void> {
  if (!setId) return;
  try {
    await db.$executeRaw`
      WITH t AS (
        SELECT p."id", p."parentProjectId" FROM "Stage" s JOIN "Project" p ON p."id" = s."projectId"
        WHERE s."setId" = ${setId})
      SELECT pg_notify(${PROJECTS_CHANNEL}, json_build_object('projectId', x."id")::text)
      FROM (SELECT "id" FROM t UNION SELECT "parentProjectId" FROM t WHERE "parentProjectId" IS NOT NULL) x`;
  } catch (err) {
    log.warn({ errorName: errorName(err) }, "could not send a project event");
  }
}

/** notifyProjectOfSet for a document's set. Never throws. */
export async function notifyProjectOfDocument(db: Db, documentId: string): Promise<void> {
  try {
    await db.$executeRaw`
      WITH t AS (
        SELECT p."id", p."parentProjectId" FROM "Document" d
        JOIN "Stage" s ON s."setId" = d."setId" JOIN "Project" p ON p."id" = s."projectId"
        WHERE d."id" = ${documentId})
      SELECT pg_notify(${PROJECTS_CHANNEL}, json_build_object('projectId', x."id")::text)
      FROM (SELECT "id" FROM t UNION SELECT "parentProjectId" FROM t WHERE "parentProjectId" IS NOT NULL) x`;
  } catch (err) {
    log.warn({ errorName: errorName(err) }, "could not send a project event");
  }
}
