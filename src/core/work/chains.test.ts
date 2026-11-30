import { describe, expect, it, vi } from "vitest";
import { inputsOfSets, LruMap, resetVersionInputsCache, VERSION_INPUTS_CACHE_MAX } from "./chains.js";

const id = (n: number) => `c${String(n).padStart(24, "0")}`;

/** A fake store: set s1 holds doc d1 (version v1, links d2); set s2 holds d2. */
function fakeDb(markdownOf: Record<string, string>) {
  const members = [
    { id: id(1), setId: "s1", currentVersion: { id: "v1", format: "markdown" } },
    { id: id(2), setId: "s2", currentVersion: { id: "v2", format: "markdown" } },
  ];
  return {
    document: {
      findMany: vi.fn(async ({ where }: { where: { setId?: { in: string[] }; id?: { in: string[] } } }) => {
        if (where.setId) return members.filter((m) => where.setId!.in.includes(m.setId));
        return members.filter((m) => where.id!.in.includes(m.id)).map((m) => ({ id: m.id, setId: m.setId }));
      }),
    },
    documentVersion: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.map((v) => ({ id: v, format: "markdown", markdown: markdownOf[v] ?? "" })),
      ),
    },
    documentFile: { findMany: vi.fn(async () => []) },
  };
}

describe("inputsOfSets version cache", () => {
  it("loads a version's content once; later calls (other requests) read only the version ids", async () => {
    resetVersionInputsCache();
    const db = fakeDb({ v1: `See [it](/d/${id(2)}).`, v2: "# Plain" });
    const first = await inputsOfSets(db as never, ["s1", "s2"]);
    expect(first.get("s1")).toEqual(["s2"]);
    expect(db.documentVersion.findMany).toHaveBeenCalledTimes(1);
    // The member query never selects content.
    const memberArgs = db.document.findMany.mock.calls[0][0] as unknown as { select: Record<string, unknown> };
    expect(JSON.stringify(memberArgs.select)).not.toContain("markdown");

    // A new request (a fresh per-request cache): the versions are known, so no content is read.
    const second = await inputsOfSets(db as never, ["s1", "s2"]);
    expect(second.get("s1")).toEqual(["s2"]);
    expect(db.documentVersion.findMany).toHaveBeenCalledTimes(1);
  });

  it("is bounded at 5000 versions; the least recently used goes first", () => {
    expect(VERSION_INPUTS_CACHE_MAX).toBe(5000);
    const lru = new LruMap<string, number>(2);
    lru.set("a", 1);
    lru.set("b", 2);
    expect(lru.get("a")).toBe(1); // a is now the most recent
    lru.set("c", 3);
    expect(lru.size).toBe(2);
    expect(lru.get("b")).toBeUndefined();
    expect(lru.get("a")).toBe(1);
    expect(lru.get("c")).toBe(3);
  });
});
