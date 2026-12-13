/**
 * The Work card peek's details, for the web page only (MCP's list_work does not carry them): for each of a row's
 * documents the viewer can read, its version, who wrote it, when, and each reviewer with their chip, built exactly as
 * the project page's Current stage box (projects/page.ts documentBoxes).
 *
 * Visibility: every id is checked with documentAccess for this viewer; one they cannot read (or that does not exist)
 * is left out, so the answer never says whether it exists. Secrets: titles and names are text people or agents wrote,
 * stored redacted where they are written; chips are fixed words. Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess } from "../documents/access.js";
import { documentBoxes, type DocumentBox } from "../projects/page.js";
import { accessViewer, type WorkViewer } from "./loader.js";

/** The most documents one peek asks about (a row's documents: a set's members). */
export const PEEK_MAX_DOCUMENTS = 50;

export async function peekDocuments(db: PrismaClient, v: WorkViewer, ids: readonly string[]): Promise<DocumentBox[]> {
  const unique = [...new Set(ids)];
  if (unique.length > PEEK_MAX_DOCUMENTS) throw new Error("invalid_request");
  const viewer = accessViewer(v);
  const access = await Promise.all(unique.map((id) => documentAccess(db, id, viewer)));
  const readable = unique.filter((_, i) => access[i] !== "none");
  if (readable.length === 0) return [];
  return documentBoxes(db, readable, v.principalId);
}
