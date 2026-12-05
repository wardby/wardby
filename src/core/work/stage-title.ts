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

/** On the work index, where the feature in the set name matters: the stage as a chip after the title, if any. */
export function stageChipText(set: Pick<StagedSet, "stage">): string | null {
  return set.stage ?? null;
}

/** The chip's tooltip on the work index. */
export function stageChipTooltip(stage: string): string {
  return `Stage: ${stage}`;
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
