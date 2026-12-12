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
  "6": [
    "rejected › Dana rejects it › Directions › page.detail",
    "rejected › Dana rejects it › Directions › page.holder",
    "rejected › Dana rejects it › Directions › actions.reviewer",
    "rejected › Dana rejects it › Directions › actions.never",
    "rejected › Dana rejects it › Directions › work.holder",
    "rejected › Dana rejects it › Directions › projects.holder",
    "rejected › Dana rejects it › Directions › mcp.holder",
    "changes asked in review › Priya asks for changes › Directions › page.detail",
    "changes asked in review › Priya asks for changes › Directions (as lee) › page.detail",
    "changes asked in review › Priya asks for changes › Directions › page.holder",
    "changes asked in review › Priya asks for changes › Directions › work.holder",
    "changes asked in review › Priya asks for changes › Directions › projects.holder",
    "changes asked in review › Priya asks for changes › Directions › mcp.holder",
    "changes asked in review › Priya asks for changes › Directions (as lee) › page.holder",
    "changes asked in review › Priya asks for changes › Directions (as lee) › actions.reviewer",
    "changes asked in review › Priya asks for changes › Directions (as lee) › actions.never",
    "changes asked in review › Priya asks for changes › Directions (as lee) › work.holder",
    "changes asked in review › Priya asks for changes › Directions (as lee) › projects.holder",
    "changes asked in review › Priya asks for changes › Directions (as lee) › mcp.holder",
    "coverage › When a reviewer asks for changes › The document",
    "coverage › When a reviewer asks for changes › A reviewer who had not answered",
    "coverage › When a reviewer asks for changes › That reviewer's comments",
  ],
  // Task 7: Being revised names who asked and counts comments
  "7": [
    "coverage › Words per state › Being revised, no live run",
    "coverage › Words per state › Being revised",
    "coverage › Actions per state › Being revised",
    "coverage › Document states › Being revised",
    "coverage › Document rules › a document is revised",
    "coverage › document diagram › changes_asked → being_revised",
    "coverage › document diagram › being_revised → in_review",
    "coverage › stage diagram › changes_asked → being_revised",
    "coverage › stage diagram › being_revised → in_review",
  ],
  // Task 8: Stop instead of End stage
  "8": [
    "approved without waiting › the writer starts Directions › Directions › actions.owner",
    "rejected › Dana rejects it › Directions › actions.owner",
    "rejected › the writer starts Directions › Directions › actions.owner",
    "rejected › the writer asks Lee and Priya › Directions › actions.owner",
    "writer stops › the writer starts Directions › Directions › actions.owner",
    "writer stops › the writer's run ends without sending it › Directions › actions.owner",
    "smooth › the writer starts Directions › Directions › actions.owner",
    "smooth › the writer asks Lee and Priya › Directions › actions.owner",
    "smooth › Lee approves › Directions › actions.owner",
    "smooth › the router starts the Critique › Critique › actions.owner",
    "smooth › the router's run ends › Critique › actions.owner",
    "change of mind › the writer starts Directions › Directions › actions.owner",
    "change of mind › the writer asks Lee and Priya › Directions › actions.owner",
    "change of mind › Lee approves › Directions › actions.owner",
    "change of mind › the router starts the Critique › Critique › actions.owner",
    "change of mind › the router's run ends › Critique › actions.owner",
    "change of mind › Priya changes her mind › Directions › actions.owner",
    "change of mind › Priya changes her mind › Critique › actions.owner",
    "change of mind › Dana says the update is not needed › Critique › actions.owner",
    "change of mind › the router's writer revises the Directions › Critique › actions.owner",
    "reopen an earlier stage › the writer starts Directions › Directions › actions.owner",
    "reopen an earlier stage › the writer asks Lee and Priya › Directions › actions.owner",
    "reopen an earlier stage › Lee approves › Directions › actions.owner",
    "reopen an earlier stage › the router starts the Critique › Critique › actions.owner",
    "reopen an earlier stage › the router's run ends › Critique › actions.owner",
    "reopen an earlier stage › Dana reopens the Directions › Critique › actions.owner",
    "last stage done › the writer starts Directions › Directions › actions.owner",
    "last stage done › the writer asks Lee and Priya › Directions › actions.owner",
    "last stage done › Lee approves › Directions › actions.owner",
    "last stage done › the router starts the Critique › Critique › actions.owner",
    "last stage done › the router's run ends › Critique › actions.owner",
    "last stage done › the Critique's writer asks Lee and Priya › Critique › actions.owner",
    "choose an option › the writer writes Directions with options A, B and C › Directions › actions.owner",
    "choose an option › the writer asks Lee and Priya › Directions › actions.owner",
    "choose an option › Lee and Priya approve the overview › Directions › actions.owner",
    "choose an option › the router starts the Critique › Critique › actions.owner",
    "change of mind while approved › the writer starts Directions › Directions › actions.owner",
    "change of mind while approved › the writer asks Lee and Priya › Directions › actions.owner",
    "change of mind while approved › Priya changes her mind › Directions › actions.owner",
    "changes asked in review › the writer starts Directions › Directions › actions.owner",
    "changes asked in review › the writer asks Lee and Priya › Directions › actions.owner",
    "changes asked in review › Priya asks for changes › Directions › actions.owner",
    "changes asked in review › Priya asks for changes › Directions (as lee) › actions.owner",
    "run failed › the writer starts Directions › Directions › actions.owner",
    "run failed › the writer's run fails › Directions › actions.owner",
    "stop › the writer starts Directions › Directions › actions.owner",
    "stop › the writer asks Lee and Priya › Directions › actions.owner",
    "mark project done › the writer starts Directions › Directions › actions.owner",
    "mark project done › the writer asks Lee and Priya › Directions › actions.owner",
    "park › the writer starts Directions › Directions › actions.owner",
    "park › the writer asks Lee and Priya › Directions › actions.owner",
    "park › Dana parks the project until Monday › Directions › actions.owner",
    "start at a later stage › the router's writer starts the first set › Critique › actions.owner",
    "wait for child projects › the writer starts the Plan › Plan › actions.owner",
    "wait for child projects › the writer asks Lee and Priya › Plan › actions.owner",
    "a document in no set is approved › the brief writer asks Lee and Priya › Brief › actions.owner",
    "a document in no set is parked › the brief writer asks Lee and Priya › Brief › actions.owner",
    "a document in no set is parked › Dana parks the brief's project until Monday › Brief › actions.owner",
    "a document in no set is stopped › the brief writer asks Lee and Priya › Brief › actions.owner",
  ],
  // Task 9: Update incoming names the version
  "9": [
    "change of mind › Priya changes her mind › Critique › page.label",
    "change of mind › Priya changes her mind › Critique › work.label",
    "change of mind › the router's writer revises the Directions › Critique › page.label",
    "change of mind › the router's writer revises the Directions › Critique › work.label",
    "reopen an earlier stage › Dana reopens the Directions › Critique › page.label",
    "reopen an earlier stage › Dana reopens the Directions › Critique › work.label",
  ],
  // Task 10: Being updated
  "10": ["coverage › Markers › Being updated"],
  // Task 11: The router is told to update later stages
  "11": ["coverage › The Update marker, step by step › 3"],
  // Task 12: The notice goes away when the update is done
  "12": ["coverage › The Update marker, step by step › 4"],
  // Task 13: Issue to confirm names both issues
  "13": [
    "coverage › Markers › Issue to confirm",
    "coverage › Actions per state › + Issue to confirm",
    "coverage › Markers › Issue to confirm",
  ],
  // Task 14: Waiting on children, the router asked after each child project
  "14": [
    "wait for child projects › Dana stops the second ticket's project › Wait for tickets › projects.strip",
    "wait for child projects › Dana stops the second ticket's project › Wait for tickets › projects.holder",
    "wait for child projects › Dana stops the second ticket's project › Wait for tickets › projects.working",
    "wait for child projects › Dana stops the second ticket's project › Wait for tickets › mcp.code",
    "wait for child projects › Dana stops the second ticket's project › Wait for tickets › mcp.holder",
    "wait for child projects › Dana stops the second ticket's project › Wait for tickets › mcp.working",
    "coverage › Actions per state › Waiting on children",
    "coverage › Shapes and what counts › children",
    "coverage › Stage-only states › Waiting on children",
    "coverage › stage diagram › waiting_on_children → moved_on",
    "coverage › stage diagram › waiting_on_children → last_stage_done",
  ],
  // Task 15: Approved, not in a project
  "15": [
    "coverage › Words per state › Approved, not in a project",
    "coverage › Actions per state › Approved, not in a project",
  ],
  // Task 16: Parked, date passed
  "16": [
    "coverage › Markers › Parked, date passed",
    "coverage › Parked work › On its date",
    "coverage › Parked work › By itself",
  ],
  // Task none: Not in the plan: no task reaches these rows yet (reported to the owner)
  none: [
    "coverage › Actions per state › Not run",
    "coverage › What puts the Update marker on later stages (it is the one mechanism for all of these) › a re-chosen option",
    "coverage › What puts the Update marker on later stages (it is the one mechanism for all of these) › a skipped stage run",
    "coverage › What puts the Update marker on later stages (it is the one mechanism for all of these) › a changed trigger",
    "coverage › What puts the Update marker on later stages (it is the one mechanism for all of these) › any of these, but the text is the same",
    "coverage › Parked work › Agents and the router",
    "coverage › Project rules › the issue's status changes in Jira or Linear",
    "coverage › Project rules › someone opens a parent project's page",
    "coverage › Off the board › Not chosen",
    "coverage › Off the board › Archived",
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
