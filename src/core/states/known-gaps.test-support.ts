/**
 * The scenario checks that fail today, by the task of the states plan (docs/private/2026-12-12-states-tdd-plan.md)
 * that fixes them. They run as expected failures: a check that starts passing fails the run, so each task's red
 * commit removes its lines. "none": rows of docs/states.md that no task in the plan reaches yet.
 */

export const KNOWN_GAPS: Record<string, string[]> = {
  // Task 2: One label per state on every surface
  "2": [],
  // Task 3: A draft with no live run
  "3": [],
  // Task 4: A stored rejection reads Changes asked
  "4": [],
  // Task 5: Approved without waiting
  "5": [],
  // Task 6: Changes go back at once
  "6": [],
  // Task 7: Being revised names who asked and counts comments
  "7": [],
  // Task 8: Stop instead of End stage
  "8": [],
  // Task 9: Update incoming names the version
  "9": [],
  // Task 10: Being updated
  "10": [],
  // Task 11: The router is told to update later stages
  "11": [],
  // Task 12: The notice goes away when the update is done
  "12": [],
  // Task 13: Issue to confirm names both issues
  "13": [],
  // Task 14: Waiting on children, the router asked after each child project
  "14": [],
  // Task 15: Approved, not in a project
  "15": [],
  // Task 16: Parked, date passed
  "16": [],
  // #802: Telling who has it (the waiting_for_me event): the notification's own tests reach these with it
  "802": [
    "coverage › Who is told › a person joins Has it (their Waiting for me)",
    "coverage › Who is told › the owner joins Has it, and a team owns the project",
    "coverage › Who is told › Has it is an agent, the router or nobody",
    "coverage › Who is told › a reviewer gives their verdict on the current version",
    "coverage › Who is told › a new version is sent for review",
    "coverage › Who is told › a parked project's date passes",
    "coverage › Who is told › a set's issue and the project's issue differ",
    "coverage › Who is told › the same person, document version and state again",
    "coverage › Who is told › the person turned the event off",
    "coverage › What the message shows, by state › In review",
    "coverage › What the message shows, by state › Choosing",
    "coverage › What the message shows, by state › Being written, no live run",
    "coverage › What the message shows, by state › + Run failed",
    "coverage › What the message shows, by state › Being revised, no live run",
    "coverage › What the message shows, by state › Approved, waiting on a reason",
    "coverage › What the message shows, by state › Approved, waiting on no reason",
    "coverage › What the message shows, by state › + Parked, date passed",
    "coverage › What the message shows, by state › + Issue to confirm",
  ],
  // #851: the Active pill on open stages; the change that draws it reaches these rows
  "851": [
    "coverage › The Active pill, on each open stage's card on the project page and its chip on the strip, as one viewer sees it › the viewer",
    "coverage › The Active pill, on each open stage's card on the project page and its chip on the strip, as one viewer sees it › agent",
    "coverage › The Active pill, on each open stage's card on the project page and its chip on the strip, as one viewer sees it › router",
    "coverage › The Active pill, on each open stage's card on the project page and its chip on the strip, as one viewer sees it › someone else",
    "coverage › The Active pill, on each open stage's card on the project page and its chip on the strip, as one viewer sees it › nobody, or a stage the viewer can't read",
    "coverage › The Active pill, on each open stage's card on the project page and its chip on the strip, as one viewer sees it › a stage not run, or done",
  ],
  // Task none: Not in the plan: no task reaches these rows yet (reported to the owner)
  none: [
    // Two reviewers cannot both ask before v2: changes go back at once, and the others are offered nothing on v1
    // (docs/states.md "When a reviewer asks for changes"). Owner question: keep or drop the row.
    "coverage › Being revised label › Priya and Lee · 0",
    "coverage › Actions per state › Waiting on children",
    "coverage › Actions per state › Not run",
    "coverage › What puts the Update marker on later stages (it is the one mechanism for all of these) › a re-chosen option",
    "coverage › What puts the Update marker on later stages (it is the one mechanism for all of these) › a skipped stage run",
    "coverage › What puts the Update marker on later stages (it is the one mechanism for all of these) › a changed trigger",
    "coverage › What puts the Update marker on later stages (it is the one mechanism for all of these) › any of these, but the text is the same",
    "coverage › Parked work › Agents and the router",
    "coverage › Project rules › the issue's status changes in Jira or Linear",
    "coverage › Project rules › someone opens a parent project's page",
    "coverage › Off the board › Not chosen",
    "coverage › Always available, where allowed › Comment",
    "coverage › Always available, where allowed › Read history",
    "coverage › Always available, where allowed › Archive a document that no stage counts",
  ],
};

const ALL = new Map(Object.entries(KNOWN_GAPS).flatMap(([task, keys]) => keys.map((k) => [k, task] as const)));

/** The task that fixes this failing check, or undefined when the check is expected to pass. */
export function knownGap(key: string): string | undefined {
  return ALL.get(key);
}
