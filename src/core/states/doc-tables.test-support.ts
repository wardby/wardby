/**
 * Reads docs/states.md for the state scenario test: its tables and both diagrams' arrows. The test has no copy of
 * the words, actions or arrows of its own (CLAUDE.md "State model").
 */
import { readFileSync } from "node:fs";

export interface Row {
  name: string;
  cells: Record<string, string>;
}

export interface Table {
  /** The one-line heading over the table, without its colon; else the section heading. */
  name: string;
  header: string[];
  rows: Row[];
}

export interface Arrow {
  diagram: "document" | "stage";
  /** A state code; "start" for the diagram's entry (Loop starts, or [*]). */
  from: string;
  to: string;
}

export interface StatesDoc {
  tables: Table[];
  stateRows: Row[];
  markerRows: Row[];
  projectRows: Row[];
  actionRows: Row[];
  revisedRows: Row[];
  ruleTables: Table[];
  arrows: Arrow[];
}

/** The diagrams' node ids, as state codes. */
const NODE: Record<string, string> = {
  "[*]": "start",
  LoopStarts: "start",
  NotRun: "not_run",
  BeingWritten: "being_written",
  InReview: "in_review",
  Choosing: "choosing",
  NotChosen: "not_chosen",
  ChangesAsked: "changes_asked",
  BeingRevised: "being_revised",
  Approved: "approved",
  WaitingOnChildren: "waiting_on_children",
  MovedOn: "moved_on",
  ProjectDone: "last_stage_done",
  LastStageDone: "last_stage_done",
  Ended: "ended",
  Archived: "archived",
  Option: "option",
  Chosen: "chosen",
};

const cellsOf = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

function readTables(lines: string[]): Table[] {
  const tables: Table[] = [];
  let section = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("#")) section = line.replace(/^#+\s*/, "");
    if (!line.startsWith("|") || !lines[i + 1]?.startsWith("| -")) continue;
    let back = i - 1;
    while (back >= 0 && lines[back].trim() === "") back--;
    const lead = back >= 0 && !lines[back].startsWith("|") ? lines[back].trim() : "";
    const header = cellsOf(line);
    const rows: Row[] = [];
    let j = i + 2;
    for (; j < lines.length && lines[j].startsWith("|"); j++) {
      const cells = cellsOf(lines[j]);
      rows.push({ name: cells[0], cells: Object.fromEntries(header.map((h, k) => [h, cells[k] ?? ""])) });
    }
    tables.push({ name: lead.endsWith(":") ? lead.slice(0, -1) : section, header, rows });
    i = j - 1;
  }
  return tables;
}

function readArrows(text: string): Arrow[] {
  const blocks = [...text.matchAll(/```mermaid\n([\s\S]*?)```/g)].map((m) => m[1]);
  const diagrams = ["document", "stage"] as const;
  return blocks.flatMap((block, k) =>
    [...block.matchAll(/^\s*(\S+) --> ([^\s:]+)/gm)].map((m) => {
      const from = NODE[m[1]];
      const to = NODE[m[2]];
      if (!from || !to) throw new Error(`docs/states.md: unknown diagram node in "${m[0].trim()}"`);
      return { diagram: diagrams[k], from, to };
    }),
  );
}

export function readStates(path = "docs/states.md"): StatesDoc {
  const text = readFileSync(path, "utf8");
  const tables = readTables(text.split("\n"));
  const one = (test: (t: Table) => boolean, what: string): Table => {
    const found = tables.filter(test);
    if (found.length !== 1) throw new Error(`docs/states.md: expected one ${what} table, found ${found.length}`);
    return found[0];
  };
  const words = one((t) => t.header[0] === "State" && t.header.includes("Done"), "words");
  const markers = one((t) => t.header[0] === "Marker" && t.header.includes("Code"), "markers");
  const project = one((t) => t.header.join() === "State,Code,Projects strip", "project states");
  const actions = one((t) => t.header.includes("Owner is offered"), "actions");
  const revised = one((t) => t.header[0] === "Asked for changes", "Being revised label");
  const structural = new Set([words, markers, project, actions, revised]);
  const ruleTables = tables.filter((t) => !structural.has(t) && t.header[0] !== "Name" && t.header[0] !== "Surface");
  return {
    tables,
    stateRows: words.rows,
    markerRows: markers.rows,
    projectRows: project.rows,
    actionRows: actions.rows,
    revisedRows: revised.rows,
    ruleTables,
    arrows: readArrows(text),
  };
}
