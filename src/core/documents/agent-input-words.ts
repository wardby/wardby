/**
 * What the document page and get_document say when its agent could not open one of its Inputs (#721 R6-7,
 * input-reach.ts inputsAgentCouldNotOpen). One source for both. The browser bundle imports this file, so it must import
 * nothing.
 */

/** The notice's lead, before the inputs' names: "<agent> could not open ". */
export const inputsNotOpenedLead = (agent: string): string => `${agent} could not open `;

/** After the names: where, and what that means for what it wrote. */
export const inputsNotOpenedTail = (count: number): string =>
  ` the last time it worked on this document, so what it wrote leaves ${count === 1 ? "it" : "them"} out.`;

/** The names as one phrase: "A", "A and B", "A, B and C". */
export function namesPhrase(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The whole line, the names as given (get_document quotes them). */
export const inputsNotOpenedText = (agent: string, names: readonly string[]): string =>
  `${inputsNotOpenedLead(agent)}${namesPhrase(names)}${inputsNotOpenedTail(names.length)}`;
