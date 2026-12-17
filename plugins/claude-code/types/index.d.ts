export type RunRow = {
  id: string;
  agentId: string;
  agentName: string;
  status: string;
  trigger: string;
  costUsd: number;
  budgetUsd: number | null;
  startedAt: string;
  finishedAt: string | null;
  heartbeatAt: string | null;
  turns: number;
  task: string | null;
  parentRunId: string | null;
  /** The pull request (or issue) and event that started the run, when the server says (wardby 0.8.0+). */
  via: { pr: string; url: string | null; event: string } | null;
  /** What the run produced (wardby 0.8.0+): opened a pull request, commented, a check. */
  outcomes: { kind: string; text: string; url: string | null; pr: string | null }[];
  /** The run's newest step as one line ("Bash: npm test"), from cross-agent list_runs (wardby 0.9.0+); null otherwise. */
  lastLine: string | null;
};

/** The long text fields get_run may send as a first page, the rest through get_run_text (servers with get_run_text). */
export type TextField = "request" | "taskOverride" | "finalText" | "error";

/** One other repository of a coding run over several (get_run's repositories); nothing but names, refs, commits and PR links. */
export type RunRepository = {
  name: string;
  access: "read" | "write";
  repository: string;
  requestedRef: string | null;
  resolvedSha: string | null;
  pullRequestNumber: number | null;
  pullRequestUrl: string | null;
  resultBranch: string | null;
};

export type RunDetail = {
  id: string;
  request: string | null;
  /** get_run's taskOverride: the task a trigger or lead gave the run. */
  task: string | null;
  /**
   * Fields get_run sent only the first page of (its <field>More): where the rest starts and the whole
   * length. Empty from an older server, which sends every field whole.
   */
  more: Partial<Record<TextField, { next: number; total: number }>>;
  finalText: string | null;
  error: string | null;
  failureCategory: string | null;
  outcome: string | null;
  repository: string | null;
  pullRequestUrl: string | null;
  resultBranch: string | null;
  /** The other repositories of a multi-repository run (not the default one), in order; empty for a single-repository run or an older server. */
  repositories: RunRepository[];
  services: string[];
  /** Each service's start-up state by name (pending, probing, ready, failed), from serviceReadiness. */
  serviceStates: Record<string, string>;
  /** The model the run was billed at (pricingSnapshot.modelId); null when the server didn't record one. */
  model: string | null;
  parentRunId: string | null;
  /** The newest step's seq from get_run's lastStep (wardby 0.9.0+); null without one. */
  lastStepSeq: number | null;
};

export type Step = {
  seq: number;
  at: string;
  kind: string;
  tool: string | null;
  summary: string;
  status: string | null;
  /** The step's detail text (wardby 0.9.0+, detail level, owner and starter only); null otherwise. */
  detail: string | null;
  /** A workflow run's sub-agent that made it (an id in Steps.workflow.agents); null = the main session. */
  agent: string | null;
};

/** A workflow run's phases and sub-agents (get_run_steps' workflow); titles and labels are the script's. */
export type WorkflowTree = {
  phases: { index: number; title: string }[];
  agents: { id: string; label: string; phaseIndex: number | null; state: string; attempt: number }[];
};

/** The step whose detail is shown (one at a time), and the terminal's cursor among steps with detail. */
export type OpenStep = { runId: string; seq: number; open: boolean };

export type Steps = {
  runId: string;
  /** recent: a running run's last few, read again each poll; all: a finished run's, page by page. */
  mode: "recent" | "all";
  /** The server's level: "off" records none; null when the server didn't say. */
  level: string | null;
  steps: Step[];
  /** The `after` for the next page (mode "all"), or null when there is none. */
  next: number | null;
  dropped: number;
  /** The run's steps were deleted after the retention period. */
  expired: boolean;
  /** A fixed hint shown instead of steps (auto mode refused get_run_steps). */
  notice: string | null;
  /** A workflow run's tree: steps are drawn grouped by phase and sub-agent. Null for any other run. */
  workflow: WorkflowTree | null;
};

export type Poll = {
  at: number;
  error: string | null;
  /** The server is older than 0.8.0 (no list_runs without an agentId): the pane runs in a limited mode. */
  limited?: boolean;
};

export type Resume = {
  runId: string;
  dir: string;
  /** missing: no folder at `dir`; `clones` and `cloneUrl` say what the pane can offer instead. */
  phase: "idle" | "running" | "done" | "error" | "missing" | "cloning";
  /** What the import printed, with the download link cut out. */
  output: string;
  /** The claude command it printed, if any. */
  command: string | null;
  /** Folders near this one whose git remote is the run's repository (phase missing). */
  clones?: string[];
  /** Where the repository can be cloned from, when the run's pull request names its host (phase missing). */
  cloneUrl?: string | null;
  /**
   * What the import said to remove later (its "To remove the import later" line), shown as commands: the
   * session folder, and the worktree when the import created it (null when it reused one or used the folder).
   */
  cleanup?: { session: string; worktree: string | null } | null;
};

export type Filter = { status: "all" | "active" | "failed" | "done"; text: string };

/**
 * Runs the server found for the filter text (list_runs' query, wardby 0.9.7+), at any date: `text` is the
 * query they answer, `next` the cursor for the next page (null at the end).
 */
export type Older = {
  text: string;
  rows: RunRow[];
  next: string | null;
  state: "idle" | "loading" | "done" | "error" | "unsupported";
  error: string | null;
};

/** One agent's repository link, as list_agent_links (or list_repositories) sends it. */
export type LinkRepository = {
  provider: string;
  repository: string;
  access: string;
  triggers: string[];
  reviewFixMaxRounds: number | null;
  waitForCi: boolean;
  markReadyWhenPassing: boolean;
};

/** An agent as list_agent_links sends it (wardby 0.9.14+): link facts only, never secrets. */
export type LinkAgent = {
  id: string;
  name: string;
  kind: string;
  codingProvider: string | null;
  model: string;
  budgetUsd: number;
  access: string;
  budgetGroup: { id: string; name: string } | null;
  promptFirstLine: string;
  entry: string[];
  repositories: LinkRepository[];
  notes: string[];
};
export type LinkEdge = {
  from: string;
  to: string;
  kind: "delegates" | "reviews" | "fixes" | "after_merge" | "status";
  repository: string | null;
  label: string | null;
};
/** A flow: a group of agents that work together. */
export type LinkFlow = {
  key: string;
  name: string;
  agentIds: string[];
  entryAgentIds: string[];
  repositories: string[];
  /** Issue projects (e.g. "jira:SCRUM") the flow's agents start from or move tickets in; absent before Jira status links. */
  issueProjects?: string[];
  related: string[];
};
export type AgentLinks = {
  agents: LinkAgent[];
  edges: LinkEdge[];
  flows: LinkFlow[];
  unlinked: string[];
  hidden: { agents: number; edges: number };
};
/** The Agents tab's data: when it was read, what came back, an error, and a notice about an older server. */
export type LinksState = {
  at: number;
  data: AgentLinks | null;
  error: string | null;
  notice: string | null;
  /** Reads failed in a row (not an auto-mode refusal); the next is tried at retryAt. */
  failures?: number;
  retryAt?: number;
};

declare module "claude-code" {
  interface PluginState {
    wardby: {
      server: string | null;
      serverSetting: string | null;
      servers: Shaped<string[]>;
      /** The Wardby servers the tool list holds, by tool-name spelling. */
      serversListed: Shaped<string[]>;
      /** The names Claude gave servers (wardby_choose_server), by server. */
      serverNames: Shaped<Record<string, string>>;
      runs: Shaped<RunRow[]>;
      selected: string | null;
      detail: Shaped<RunDetail | null>;
      steps: Shaped<Steps | null>;
      openStep: Shaped<OpenStep | null>;
      poll: Shaped<Poll>;
      filter: Shaped<Filter>;
      older: Shaped<Older>;
      resume: Shaped<Resume | null>;
      expanded: string | null;
      groupOpen: Shaped<Record<string, boolean>>;
      view: "ledger" | "strips";
      picked: Shaped<Record<string, string>>;
      tab: "runs" | "agents";
      links: Shaped<LinksState>;
      flowOpen: Shaped<Record<string, boolean>>;
      agentOpen: Shaped<{ id: string; tab: "detail" | "flow" } | null>;
      agentInfo: Shaped<{ id: string; at: number; value: Record<string, unknown> | null; error: string | null } | null>;
      promptOpen: Shaped<string | null>;
      flowCursor: Shaped<{ id: string; line: number } | null>;
    };
  }
}
