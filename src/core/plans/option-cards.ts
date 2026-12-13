/**
 * What an options stage's compare page shows on each option's card, beyond the set bar's row: who wrote it, how many
 * comment threads are open on it, and its opening paragraph. Only for documents the caller already lists to this
 * viewer (set-view.ts checks access per document); the excerpt is the stored current version's own text, which the
 * viewer can read on the option's page, so no new content leaves its boundary.
 */
import type { PrismaClient } from "#prisma";
import { MANIFEST_PATH, parseManifest } from "../documents/boards/format.js";
import { principalNames } from "../documents/comments.js";
import { splitFrontmatter } from "../documents/frontmatter.js";
import { getDocument } from "../documents/service.js";

export interface OptionCard {
  /** The writing agent's name, else the owner's display name; null when neither is known. */
  by: string | null;
  openComments: number;
  /** The first prose paragraph as plain text, cut to about 200 characters; null when there is none (a design). */
  excerpt: string | null;
  /** A design's first board, which the compare page previews (its name and drawn width); null for a document. */
  board: { name: string; width: number } | null;
}

const MAX = 200;

/** The first prose paragraph of `markdown` as plain text: no frontmatter, headings, fences, tables, rules or images. */
export function optionExcerpt(markdown: string | null): string | null {
  if (!markdown) return null;
  const body = splitFrontmatter(markdown)?.body ?? markdown;
  let fenced = false;
  let block: string[] = [];
  const blocks: string[][] = [];
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      if (block.length) blocks.push(block);
      block = [];
      continue;
    }
    if (fenced) continue;
    if (line.trim() === "") {
      if (block.length) blocks.push(block);
      block = [];
    } else block.push(line);
  }
  if (block.length) blocks.push(block);
  const prose = blocks.find((b) => {
    const first = b[0].trim();
    return !/^(#{1,6}\s|\||<|>|!\[|(-{3,}|\*{3,}|_{3,})$)/.test(first);
  });
  if (!prose) return null;
  const text = prose
    .join(" ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|\*|_|`)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text === "") return null;
  if (text.length <= MAX) return text;
  const cut = text.slice(0, MAX);
  const at = cut.lastIndexOf(" ");
  return `${(at > MAX / 2 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

/** The cards of the given documents, by id. */
export async function optionCards(db: PrismaClient, ids: string[]): Promise<Map<string, OptionCard>> {
  const out = new Map<string, OptionCard>();
  if (ids.length === 0) return out;
  const [docs, open] = await Promise.all([
    db.document.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        kind: true,
        ownerId: true,
        agent: { select: { name: true } },
        currentVersion: { select: { markdown: true } },
      },
    }),
    db.commentThread.groupBy({ by: ["documentId"], where: { documentId: { in: ids }, status: "open" }, _count: true }),
  ]);
  const owners = await principalNames(
    db,
    docs.filter((d) => !d.agent).map((d) => d.ownerId),
  );
  const counts = new Map(open.map((g) => [g.documentId, g._count]));
  // A design's first board, from its current version's manifest; unreadable content previews nothing.
  const boards = new Map<string, { name: string; width: number }>();
  for (const d of docs.filter((x) => x.kind === "design")) {
    try {
      const current = await getDocument(db, d.id);
      if (current.content.format !== "boards-v1") continue;
      const first = parseManifest(current.content.files[MANIFEST_PATH] ?? "").boards[0];
      if (first) boards.set(d.id, { name: first.name, width: first.width });
    } catch {
      // No preview: the card says to open it in full.
    }
  }
  for (const d of docs) {
    out.set(d.id, {
      by: d.agent?.name ?? owners.get(d.ownerId) ?? null,
      openComments: counts.get(d.id) ?? 0,
      excerpt: optionExcerpt(d.currentVersion?.markdown ?? null),
      board: boards.get(d.id) ?? null,
    });
  }
  return out;
}
