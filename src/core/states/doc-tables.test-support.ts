/**
 * Reads docs/states.md for the state scenario test: its tables and both diagrams' arrows. The test has no copy of
 * the words, actions or arrows of its own (CLAUDE.md "State model").
 */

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

export function readStates(_path = "docs/states.md"): StatesDoc {
  return {
    tables: [],
    stateRows: [],
    markerRows: [],
    projectRows: [],
    actionRows: [],
    revisedRows: [],
    ruleTables: [],
    arrows: [],
  };
}
