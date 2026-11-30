/**
 * Groups of alternatives inside a set. A plan names them by path (layout-a/, layout-b/) and a native set by its
 * documents' option labels (wireframes-a, wireframes-b): the family is the part before the letter. The page's rail
 * and the review router both group by it, so a choice, a "Pick a…" button and a router round cover one group.
 */

/**
 * The option family a path or label names, or null: a prefix, a dash, then a one-letter or one-digit variant ending
 * the name or followed by "-", "." or "/" (option-a/, option-b-cards/, design-2.md share "option-" or "design-"). A
 * word after the dash is not a variant, so api-spec.md and api-client.md are not options of one another.
 */
export function optionFamily(path: string): string | null {
  const m = /^(.+?-)[a-z0-9](?:[-./]|$)/i.exec(path);
  return m ? m[1].toLowerCase() : null;
}

/** A native set's group for an option label: its family, or "option-" for labels without one (go, stop). */
export function optionGroup(option: string): string {
  return optionFamily(option) ?? "option-";
}
