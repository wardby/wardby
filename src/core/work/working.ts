/** The marker for an agent working on (or failed on) a set. Task 7 adds the functions that derive it. */
export interface WorkingMark {
  agentName: string;
  startedAt: Date;
  status: "starting" | "working" | "failed";
}
