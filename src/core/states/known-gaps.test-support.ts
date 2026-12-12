/**
 * Scenario checks that fail today, as `<scenario> › <step> › <stage> › <check>`. Each one runs as an expected
 * failure, so the suite is green while the gap is open and turns red the moment the gap closes: then delete the line.
 * This list only ever shrinks, except when a new scenario or surface is added.
 */
export const KNOWN_GAPS: ReadonlySet<string> = new Set<string>([
  "start at a later stage › Dana hands a set to the router to start at the Critique › the app allows it",
]);
