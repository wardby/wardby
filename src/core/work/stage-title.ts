/**
 * The words a set's stage label (#721) shows as, everywhere it shows: the issue view's row title and strip, the
 * Projects tab's strip, and the chip on the work index. A set's stage is one of its router's declared loopStages;
 * its name stays the key routing matches on, so where the stage replaces it the name stays findable beside it.
 * Pure: no text is made up here, only chosen between.
 */

/** A set as the stage wording needs it: its title (the set name, or a plan's number) and its stage, if any. */
export interface StagedSet {
  title: string;
  stage: string | null;
}

/**
 * On the issue view (rows and strip): the stage label as the title when there is one, with the set name as the
 * secondary text (and the title's tooltip); else the set name alone.
 */
export function issueViewTitle(set: StagedSet): { title: string; setName: string | null } {
  return set.stage ? { title: set.stage, setName: set.title } : { title: set.title, setName: null };
}

/** The tooltip on a stage-titled row: the set name it stands for. */
export function setNameTooltip(setName: string): string {
  return `Set: ${setName}`;
}

const WORD = /[^\s\-_.:/]+/gu;
const TRAILING_SEPARATORS = /[\s\-_.:/]+$/u;

/** A text's words (split on space, `-`, `_`, `.`, `:` and `/`) with where each starts. */
function wordsOf(text: string): { key: string; start: number }[] {
  return [...text.matchAll(WORD)].map((m) => ({ key: m[0].toLocaleLowerCase(), start: m.index }));
}

/**
 * On the work index, where the feature in the set name matters: the stage first, then the set name without a
 * trailing repeat of the stage (compared ignoring case and those separators): `card-on-file-checkout-build` with the
 * stage Build is "Build" then `card-on-file-checkout`; a name that is only the stage leaves no name (null). Null for
 * a set without a stage (its name is the title, as before).
 */
export function indexStageTitle(set: StagedSet): { stage: string; setName: string | null } | null {
  if (!set.stage) return null;
  const name = wordsOf(set.title);
  const stage = wordsOf(set.stage);
  const from = name.length - stage.length;
  const repeats = stage.length > 0 && from >= 0 && stage.every((w, i) => name[from + i].key === w.key);
  const rest = repeats
    ? from === 0
      ? ""
      : set.title.slice(0, name[from].start).replace(TRAILING_SEPARATORS, "")
    : set.title;
  return { stage: set.stage, setName: rest === "" ? null : rest };
}

/** The tooltip of a stage-titled row on the work index: the stage and the full set name. */
export function indexStageTooltip(stage: string, setName: string): string {
  return `Stage: ${stage} · Set: ${setName}`;
}

/**
 * Where a stored stage falls in its router's current loopStages, ignoring case; null for none, or for a stage the
 * router no longer declares (it still displays its stored text, after the declared ones).
 */
export function stageIndex(stage: string | null, loopStages: readonly string[]): number | null {
  if (!stage) return null;
  const key = stage.toLowerCase();
  const i = loopStages.findIndex((s) => s.toLowerCase() === key);
  return i < 0 ? null : i;
}

/**
 * The feature a document link on the work index leads with (#721 FN): the brief's name when the set's work started
 * from one the viewer reads (row.feature); else a set's name less a trailing repeat of its
 * stage (indexStageTitle), the whole name for a set without a stage; null for a document outside a set, or a set whose
 * name only repeats its stage.
 */
export function docFeatureName(row: {
  kind: string;
  title: string;
  stage: string | null;
  feature?: string | null;
}): string | null {
  if (row.kind !== "set") return null;
  // Work started from a brief is named after it (#721 proposal 1), never the set's slug.
  if (row.feature) return row.feature;
  const staged = indexStageTitle(row);
  return staged ? staged.setName : row.title || null;
}

/** The most characters (code points) a document link shows on the work index; the whole text is its tooltip. */
export const LINK_TEXT_CHARS = 80;

/**
 * A link text cut to LINK_TEXT_CHARS code points (an ellipsis ends a cut one), so an emoji or other astral character
 * is never split in half; shorter text as it is.
 */
export const shortLinkText = (text: string): string => {
  const chars = Array.from(text);
  return chars.length <= LINK_TEXT_CHARS
    ? text
    : `${chars
        .slice(0, LINK_TEXT_CHARS - 1)
        .join("")
        .trimEnd()}…`;
};

/**
 * A document link's text on the work index and in list_work (#721 FN): "<feature> · <title>", or the title alone when
 * there is no feature or the title already holds its words (compared ignoring case and separators).
 */
export function docLinkText(feature: string | null, title: string): string {
  if (!feature) return title;
  const name = wordsOf(feature)
    .map((w) => w.key)
    .join(" ");
  const own = wordsOf(title)
    .map((w) => w.key)
    .join(" ");
  if (name === "" || ` ${own} `.includes(` ${name} `)) return title;
  return `${feature} · ${title}`;
}

/**
 * A set's name as it shows as a title (#721 D1): an agent's slug (`card-on-file-checkout`) reads as words ("card on
 * file checkout"). A name with a space already is a person's words and is kept. Display only: routing and search match
 * the stored name, and tooltips show it as stored.
 */
export function readableSetName(name: string): string {
  if (/\s/u.test(name)) return name;
  const words = name.replace(/[-_]+/gu, " ").trim();
  return words === "" ? name : words;
}
