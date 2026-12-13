/** The compare cards (option-cards.ts) against real PostgreSQL; skipped without DATABASE_URL. */
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { createDocument } from "../documents/service.js";
import { optionCards } from "./option-cards.js";

const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
const coffee = (f: string) =>
  readFileSync(new URL(`../documents/boards/fixtures/coffee/${f}`, import.meta.url), "utf8");

describe.skipIf(!process.env.DATABASE_URL)("optionCards (database)", () => {
  const db = createPrismaClient();
  const ids: string[] = [];
  let owner = "";
  afterAll(async () => {
    await db.document.deleteMany({ where: { id: { in: ids } } });
    if (owner) await db.principal.deleteMany({ where: { id: owner } });
    await db.$disconnect();
  });

  it("a design's card names its first board and its width, for the compare page's preview; a document's has none", async () => {
    owner = (await db.principal.create({ data: { subject: `oc-${Date.now()}` } })).id;
    const design = await createDocument(db, cipher, {
      kind: "design",
      ownerId: owner,
      title: "Homepage",
      files: {
        "manifest.json": coffee("manifest.json"),
        ...Object.fromEntries(
          ["home", "menu", "about", "visit"].map((id) => [`boards/${id}.html`, coffee(`boards/${id}.html`)]),
        ),
      },
    });
    const doc = await createDocument(db, cipher, { ownerId: owner, title: "Notes", markdown: "# N\n\nHi.\n" });
    ids.push(design.id, doc.id);
    const cards = await optionCards(db, [design.id, doc.id]);
    expect(cards.get(design.id)?.board).toEqual({ name: "Home", width: 1280 });
    expect(cards.get(doc.id)?.board).toBeNull();
    expect(cards.get(doc.id)?.excerpt).toBe("Hi.");
  });
});
