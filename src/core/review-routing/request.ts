/**
 * request_work ranking (#646, spec §5): which routers fit a request written in plain words. No model call: the
 * distinct lower-case words (three letters or more, common words left out) of the request found in a router's name
 * and description.
 */
export interface RankableRouter {
  id: string;
  name: string;
  description: string | null;
  ownerName: string | null;
}

export interface RankedRouter extends RankableRouter {
  score: number;
}

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Common English words of three letters or more that say nothing about what a router or tool does. Without
 * this, "the" or "which" in a request scores a point against every description that also uses it.
 */
const STOPWORDS = new Set(
  (
    "the and for are but not you your yours our ours its was were been being has have had having does did doing " +
    "can could would should will shall may might must this that these those there their theirs them they then than " +
    "what which who whom whose when where why how all any both each few more most other some such only own same " +
    "too very just also into onto from with about above below over under again further once here off out " +
    "between through during before after until while because her hers him his she himself herself itself " +
    "myself yourself ourselves themselves nor"
  ).split(" "),
);

export function rankRouters(request: string, routers: RankableRouter[], limit = 5): RankedRouter[] {
  return rankByWords(request, routers, limit).map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    ownerName: r.ownerName,
    score: r.score,
  }));
}

/**
 * The same ranking for anything with a name and a description: request_work also ranks the exposed
 * tools the caller can call (#701).
 */
export function rankByWords<T extends { name: string; description: string | null }>(
  request: string,
  items: readonly T[],
  limit = 5,
): (T & { score: number })[] {
  const wanted = new Set(words(request).filter((w) => w.length >= 3 && !STOPWORDS.has(w)));
  return items
    .map((item) => {
      const have = new Set(words(`${item.name} ${item.description ?? ""}`));
      let score = 0;
      for (const w of wanted) if (have.has(w)) score++;
      return { ...item, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit);
}
