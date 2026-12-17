import { atom, read, update } from "claude-code";
import type { EngineInterface, Register, ToolCallResult, UiCopyArgs } from "claude-code";

import { listsFrom, NO_DEFAULTS, readDefaults, type Defaults } from "./doc-sync/choice.ts";
import { createDocSync, type DocSync } from "./doc-sync/engine.ts";
import { SUGGEST_SCHEMA, suggestPrompt } from "./doc-sync/folder-config.ts";
import { POLL_MS as SYNC_POLL_MS, TICK_MS as SYNC_TICK_MS } from "./doc-sync/lease.ts";
import {
  NO_SET_TOOLS_TOAST,
  rootProblemToast,
  SYNC_NOT_OFF_TEXT,
  SYNC_NOT_ON_TEXT,
  SYNC_OFF_TEXT,
  SETTINGS_TOOL_DESCRIPTION,
  SETTINGS_TOOL_KEPT_TEXT,
  SETTINGS_TOOL_NOBODY_TEXT,
  settingsToolUnreadText,
  SYNC_SETTINGS_DISMISSED_TEXT,
  SYNC_SETTINGS_KEPT_TEXT,
  SYNC_SETTINGS_NOTHING_TEXT,
  SYNC_SETTINGS_OFF_TEXT,
  SYNC_SERVER_NOT_CHOSEN_TEXT,
  syncOnText,
  syncSettingsFailedText,
  syncUsage,
} from "./doc-sync/messages.ts";
import { parseResult } from "./doc-sync/mcp-result.ts";
import { resolvePath } from "./doc-sync/paths.ts";
import { remoteOf } from "./doc-sync/remote.ts";
import { parseSyncRoots } from "./doc-sync/roots.ts";
import { createSetup, type SettingsResult } from "./doc-sync/setup.ts";
import { parseSyncArgs } from "./doc-sync/switch.ts";
import {
  cleanName,
  compatibleServers,
  defaultCommandLine,
  defaultServer,
  extrasLine,
  unnamedLine,
  isNameClash,
  isSameSetting,
  nameKey,
  optionSetting,
  otherServersHint,
  readName,
  serverLabel,
  serverNamed,
  serverQuestion,
  SERVER_TOOL_DESCRIPTION,
  SERVER_TOOL_NOBODY_TEXT,
  serverToolAnswer,
  toolMissingToast,
  toolSpelling,
  toolsOfServer,
  type ServerToolResult,
} from "./server-choice.ts";

import type {
  AgentLinks,
  Filter,
  LinkAgent,
  LinkEdge,
  LinkFlow,
  LinkRepository,
  LinksState,
  Older,
  OpenStep,
  Poll,
  Resume,
  RunDetail,
  RunRepository,
  RunRow,
  Step,
  Steps,
  WorkflowTree,
  TextField,
} from "../types";

const PANE = "wardby-runs";
const ACTIVE = new Set(["pending", "running"]);
// How many runs to ask each agent for, and how far back a finished run stays listed.
const PER_AGENT = 5;
const RECENT_MS = 24 * 60 * 60 * 1000;
// The agent list (names, budgets) changes rarely: refresh it every this many polls.
const AGENTS_EVERY = 6;
// Run steps (wardby 0.9.0+): a running run's last RECENT_STEPS, re-read each poll; a finished run's, a page at a time.
const RECENT_STEPS = 8;
const STEPS_PAGE = 200;
// get_run_text (newer servers): the rest of a long field, a piece at a time; at most this many pieces a field.
const TEXT_FIELDS: readonly TextField[] = ["request", "taskOverride", "finalText", "error"];
const MAX_TEXT_PIECES = 64;
// What a server without get_run_steps (or get_run_text) answers (the MCP SDK's "Tool <name> not found").
const UNKNOWN_TOOL = /\btool\b[^\n]*\bnot found\b|unknown tool|no such tool/i;
// The timer ticks this often; each tick refreshes only when one is due.
// The engine draws Markdown of at most this many characters; longer text is drawn as plain text.
const MARKDOWN_MAX = 10_000;
/** text in pieces of at most size characters, so each fits the engine's limit for one text node. */
const chunks = (text: string, size: number): string[] => {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out.length > 0 ? out : [""];
};
const TICK_MS = 5000;
// The first Claude Code release whose pane accepts every prop the pane draws (Text size, weight, mono and
// tabular; spacing tokens; Text children in a Button). An older engine refuses the whole tree and draws
// nothing, so /wardby-runs says so instead. Keep in step with PANE_MIN_CLAUDE_CODE in src/claude-plugin/command.ts.
const MIN_CLAUDE_CODE = "2.1.326";

/** The x.y.z at the start of a version string, or null when it has none. */
const versionParts = (version: string): [number, number, number] | null => {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
};

/**
 * The Claude Code version when it is older than MIN_CLAUDE_CODE; null when it is new enough or reads as no
 * release. An engine without session.version() predates it (it arrived before the pane's props did).
 */
async function engineTooOld($: { session: { version: () => Promise<{ version: string; base?: string }> } }) {
  let version: string;
  try {
    const answer = await $.session.version();
    version = answer.base ?? answer.version;
  } catch {
    return "an older release";
  }
  const have = versionParts(version);
  const min = versionParts(MIN_CLAUDE_CODE) as [number, number, number];
  if (!have) return null;
  for (let i = 0; i < 3; i++) if (have[i] !== min[i]) return have[i] < min[i] ? version : null;
  return null;
}

/** The run's repository and pull request, which say where a missing clone can come from. */
type ResumeRepo = { repository: string | null; pullRequestUrl: string | null } | null;

/**
 * The https clone URL of the repository a pull request link is in (GitHub, GitHub Enterprise, Bitbucket
 * Cloud), or null when the link does not say. Names are held to the characters a host allows.
 */
function cloneUrlOf(pullRequestUrl: string | null): string | null {
  if (!pullRequestUrl) return null;
  const name = "[A-Za-z0-9][A-Za-z0-9._-]*";
  const host = "[A-Za-z0-9.-]+(?::[0-9]+)?";
  const pr = new RegExp(`^https://(${host})/(${name})/(${name})/(?:pull|pull-requests)/[0-9]+(?:[/?#].*)?$`);
  const match = pr.exec(pullRequestUrl);
  if (!match) return null;
  const repo = match[3].replace(/\.git$/, "");
  return `https://${match[1]}/${match[2]}/${repo}.git`;
}
// An incremental refresh asks for changes since the last one, less this overlap for clock skew;
// every FULL_EVERY refreshes asks for the whole day again to correct any drift.
const OVERLAP_MS = 30_000;
const FULL_EVERY = 30;
// A full refresh pages through the day: PAGE_SIZE runs a call (a cross-agent row is up to ~2 KB, and an
// MCP client caps a tool result near 60,000 characters), at most MAX_PAGES calls.
const PAGE_SIZE = 25;
const MAX_PAGES = 12;
/** Shown while the server is older than 0.8.0 and the pane lists runs one agent at a time. */
const LIMITED_NOTICE =
  "This wardby server is older than 0.8.0, so the pane runs in a limited mode: no pull-request grouping, " +
  "outcomes or run steps. Upgrade the server to 0.8.0 or later.";
// The longest a failing server waits between tries.
const MAX_BACKOFF_MS = 5 * 60 * 1000;

// The server in use, and the setting it was resolved under: what the pane holds is that server's.
const serverInUse = atom({ plugin: "wardby", key: "server" } as const, null as string | null);
const serverSetting = atom({ plugin: "wardby", key: "serverSetting" } as const, null as string | null);
// The wardby servers last found.
const servers = atom({ plugin: "wardby", key: "servers" } as const, [] as string[], { shape: "servers-1" });
// Of those, the ones the tool list holds (by tool-name spelling); the names Claude gave servers, by server (R8).
const serversListed = atom({ plugin: "wardby", key: "serversListed" } as const, [] as string[], {
  shape: "servers-listed-1",
});
const serverNames = atom({ plugin: "wardby", key: "serverNames" } as const, {} as Record<string, string>, {
  shape: "server-names-1",
});

// Change a tag when that value's fields change: it declines what an earlier
// version stored, which outlives a reload.
const runs = atom({ plugin: "wardby", key: "runs" } as const, [], { shape: "runs-4" });

// How each Run.trigger value reads in the pane.
const TRIGGER_LABELS: Record<string, string> = {
  manual: "manual",
  scheduled: "schedule",
  webhook: "webhook",
  subagent: "sub-agent",
  host_event: "GitHub/Jira event",
  comment: "comment",
  plan_approved: "plan approved",
  review_action: "review action",
};
const triggerLabel = (trigger: string): string => TRIGGER_LABELS[trigger] ?? trigger;

// A task naming a GitHub pull request or issue ("Review pull request #12 in org/repo"), as its URL.
const TASK_REF = /\b(pull request|PR|issue) #(\d+) in ([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/i;

/** The GitHub URL a task names, or null when it names none. */
function taskUrl(task: string | null): string | null {
  const match = task ? TASK_REF.exec(task) : null;
  if (!match) return null;
  const kind = /issue/i.test(match[1]) ? "issues" : "pull";
  return `https://github.com/${match[3]}/${kind}/${match[2]}`;
}
const selected = atom({ plugin: "wardby", key: "selected" } as const, null);
const detail = atom({ plugin: "wardby", key: "detail" } as const, null, { shape: "detail-4" });
// A run's steps as get_run_steps returned them (stored already redacted); drawn as plain text only.
const runSteps = atom({ plugin: "wardby", key: "steps" } as const, null, { shape: "steps-3" });
// The step whose detail is shown (one at a time), and the terminal's cursor among steps with detail.
const openStep = atom({ plugin: "wardby", key: "openStep" } as const, null, { shape: "open-step-1" });
const poll = atom({ plugin: "wardby", key: "poll" } as const, { at: 0, error: null }, { shape: "poll-2" });
// Continue locally: the folder to import into, and how the last import went. Never the download link.
const resume = atom({ plugin: "wardby", key: "resume" } as const, null, { shape: "resume-2" });
// The run whose long fields (request, task, final text) are shown in full, not cut to a line.
const expanded = atom({ plugin: "wardby", key: "expanded" } as const, null);
// The ledger's groups the person opened or folded, by group key (a pull request, or "other").
const groupOpen = atom({ plugin: "wardby", key: "groupOpen" } as const, {}, { shape: "group-open-1" });
// The desktop's list view, and the step each strip card shows (by group key).
const view = atom({ plugin: "wardby", key: "view" } as const, "ledger");
const picked = atom({ plugin: "wardby", key: "picked" } as const, {}, { shape: "picked-1" });
const filter = atom({ plugin: "wardby", key: "filter" } as const, { status: "all", text: "" }, { shape: "filter-1" });

// Older runs the server found for the filter text, beyond the day the pane holds.
const IDLE_OLDER: Older = { text: "", rows: [], next: null, state: "idle", error: null };
const older = atom({ plugin: "wardby", key: "older" } as const, IDLE_OLDER, { shape: "older-1" });
// How long typing must pause before the filter text is sent to the server.
const SEARCH_PAUSE_MS = 600;
// A query no run's id, agent name, status, trigger, repository or branch holds: a server that answers it
// with runs ignores query (older than 0.9.7), so the pane doesn't search it.
const PROBE_QUERY = "wardby-runs-probe-no-such-run-3f9c1d";

// The pane's two tabs: runs (the list and a run's detail) and agents (flows: agents that work together).
const tab = atom({ plugin: "wardby", key: "tab" } as const, "runs" as "runs" | "agents");
// list_agent_links' reply (wardby 0.9.14+), or what the pane built from per-agent calls on an older server.
const links = atom(
  { plugin: "wardby", key: "links" } as const,
  { at: 0, data: null, error: null, notice: null } as LinksState,
  { shape: "links-1" },
);
// The Agents tab's flows the person opened or folded, by flow key; and the agent open in Detail or Flow.
const flowOpen = atom({ plugin: "wardby", key: "flowOpen" } as const, {} as Record<string, boolean>, {
  shape: "flow-open-1",
});
const agentOpen = atom(
  { plugin: "wardby", key: "agentOpen" } as const,
  null as { id: string; tab: "detail" | "flow" } | null,
  { shape: "agent-open-1" },
);
// The Detail tab's get_agent reply for the agent last opened there, read once and kept for the session
// (r reads it again). As the server sent it: names only, never a secret's value.
const agentInfo = atom(
  { plugin: "wardby", key: "agentInfo" } as const,
  null as { id: string; at: number; value: Record<string, unknown> | null; error: string | null } | null,
  { shape: "agent-info-1" },
);
// The agent whose system prompt is shown in full on Detail (Show all), by agent id.
const promptOpen = atom({ plugin: "wardby", key: "promptOpen" } as const, null as string | null, {
  shape: "prompt-open-1",
});
// The terminal Flow tree's cursor: the tree line it sits on, for the agent whose Flow tab is open (a
// different agent starts it on that agent's own line).
const flowCursor = atom({ plugin: "wardby", key: "flowCursor" } as const, null as { id: string; line: number } | null, {
  shape: "flow-cursor-1",
});
// The most run chains "Recent runs in this flow" lists.
const FLOW_RECENT = 5;
// The agents and their links change rarely: the Agents tab reads them again after this long, or on r.
const LINKS_REFRESH_MS = 5 * 60_000;
// A failed read of the Agents tab's data (a server still starting, a network blip) is tried again after
// 2 s, then twice as long each time, up to LINKS_REFRESH_MS. The first LINKS_QUIET_FAILURES read as waiting.
const LINKS_RETRY_MS = 2000;
const LINKS_QUIET_FAILURES = 3;
// An older server without list_agent_links costs two calls an agent to draw flows: only up to this many.
const FALLBACK_MAX_AGENTS = 30;
const FLOWS_NOTICE = "Drawing flows needs wardby 0.9.14 or later.";
const APPROXIMATE_NOTICE = "Older wardby: flows are approximate.";
const FIX_ROUNDS = 2;
// The Agents tab's "Unlinked agents" fold, kept in flowOpen beside the flows (whose keys are agent ids).
const UNLINKED_KEY = "~unlinked";
const EDGE_ORDER: LinkEdge["kind"][] = ["delegates", "fixes", "reviews", "after_merge", "status"];

/** A repository as the server keys it in flows: "provider:name", a GitHub name in lower case. */
const linkRepoKey = (provider: string, repository: string): string =>
  `${provider}:${provider === "github" ? repository.toLowerCase() : repository}`;

/**
 * An older server's links, from list_subagents and list_repositories, by the rules list_agent_links uses:
 * a lead delegates to its sub-agents; on a repository, a coding agent with write access is reviewed by each
 * agent with the pull_request trigger, a reviewer's findings go to each agent with review_fix, and a merge
 * starts each agent with push. Without the coding profile's own repository, so links may be missing.
 */
function fallbackEdges(
  agents: LinkAgent[],
  children: Record<string, { boundName: string; agentId: string }[]>,
): LinkEdge[] {
  const ids = new Set(agents.map((a) => a.id));
  const edges = new Map<string, LinkEdge>();
  const add = (edge: LinkEdge) => {
    if (edge.from === edge.to) return;
    const id = `${edge.from}\u0000${edge.to}\u0000${edge.kind}\u0000${edge.repository ?? ""}`;
    if (!edges.has(id)) edges.set(id, edge);
  };
  for (const a of agents)
    for (const child of children[a.id] ?? [])
      if (ids.has(child.agentId))
        add({ from: a.id, to: child.agentId, kind: "delegates", repository: null, label: child.boundName });
  const on = (key: string, trigger: string): { agent: LinkAgent; link: LinkRepository }[] =>
    agents.flatMap((agent) =>
      agent.repositories
        .filter((link) => linkRepoKey(link.provider, link.repository) === key && link.triggers.includes(trigger))
        .map((link) => ({ agent, link })),
    );
  const keys = [
    ...new Set(agents.flatMap((a) => a.repositories.map((l) => linkRepoKey(l.provider, l.repository)))),
  ].sort();
  for (const key of keys) {
    const writers = agents.filter(
      (a) =>
        a.kind === "coding" &&
        a.repositories.some((l) => linkRepoKey(l.provider, l.repository) === key && l.access === "write"),
    );
    const reviewers = on(key, "pull_request");
    for (const w of writers)
      for (const v of reviewers)
        add({ from: w.id, to: v.agent.id, kind: "reviews", repository: key, label: "PR opened" });
    for (const v of reviewers)
      for (const f of on(key, "review_fix"))
        add({
          from: v.agent.id,
          to: f.agent.id,
          kind: "fixes",
          repository: key,
          label: `fix ≤${f.link.reviewFixMaxRounds ?? FIX_ROUNDS}`,
        });
    for (const w of writers)
      for (const p of on(key, "push"))
        add({ from: w.id, to: p.agent.id, kind: "after_merge", repository: key, label: "merged" });
  }
  return [...edges.values()].sort(
    (a, b) =>
      EDGE_ORDER.indexOf(a.kind) - EDGE_ORDER.indexOf(b.kind) ||
      a.from.localeCompare(b.from) ||
      a.to.localeCompare(b.to) ||
      (a.repository ?? "").localeCompare(b.repository ?? ""),
  );
}

/**
 * AgentLinks built on the pane from an older server's per-agent replies: entry points from mention
 * triggers ("manual" for an agent nothing starts), and flows as the groups the links connect, each named
 * by its one repository or its lead's name.
 */
function fallbackLinks(
  agents: LinkAgent[],
  children: Record<string, { boundName: string; agentId: string }[]>,
): AgentLinks {
  const edges = fallbackEdges(agents, children);
  const byId = new Map(agents.map((a) => [a.id, a]));
  const byName = (a: string, b: string) => byId.get(a)!.name.localeCompare(byId.get(b)!.name) || a.localeCompare(b);
  const withEntry = agents.map((a): LinkAgent => {
    const mentions = a.repositories
      .filter((l) => l.triggers.includes("mention"))
      .map((l) => `mention:${linkRepoKey(l.provider, l.repository)}`);
    const isStarted = edges.some((e) => e.to === a.id);
    return { ...a, entry: mentions.length > 0 ? mentions : isStarted ? [] : ["manual"] };
  });
  const entries = new Map(withEntry.map((a) => [a.id, a.entry]));

  // Union-find over every edge.
  const parent = new Map(agents.map((a) => [a.id, a.id]));
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(id, root);
    return root;
  };
  for (const e of edges) parent.set(find(e.from), find(e.to));
  const groups = new Map<string, string[]>();
  for (const a of agents) groups.set(find(a.id), [...(groups.get(find(a.id)) ?? []), a.id]);

  const flows: LinkFlow[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const ids = [...members].sort(byName);
    const incoming = new Set(edges.filter((e) => members.includes(e.to)).map((e) => e.to));
    const triggered = ids.filter((id) => entries.get(id)!.some((p) => p.startsWith("mention:")));
    const key = triggered[0] ?? ids.find((id) => !incoming.has(id)) ?? ids[0];
    const repos = new Set<string>();
    for (const e of edges) if (e.repository && members.includes(e.from)) repos.add(e.repository);
    for (const id of ids)
      for (const p of entries.get(id)!) if (p.startsWith("mention:")) repos.add(p.slice("mention:".length));
    const repositories = [...repos].sort();
    const lead = byId.get(key)!.name;
    const name =
      repositories.length === 1
        ? repositories[0].replace(/^github:/, "")
        : repositories.length === 0
          ? lead
          : `${lead} · ${repositories.length} repositories`;
    const entryAgentIds = ids.filter((id) => entries.get(id)!.length > 0);
    flows.push({ key, name, agentIds: ids, entryAgentIds, repositories, related: [] });
  }
  flows.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  const inFlow = new Set(flows.flatMap((f) => f.agentIds));
  const unlinked = agents
    .map((a) => a.id)
    .filter((id) => !inFlow.has(id))
    .sort(byName);
  return { agents: withEntry, edges, flows, unlinked, hidden: { agents: 0, edges: 0 } };
}

/** A repository key as the pane writes it: "github:your-org/app" is "your-org/app"; "local:app" stays as it is. */
function shortRepo(key: string): string {
  return key.startsWith("github:") ? key.slice("github:".length) : key;
}

/**
 * The status in "status:<provider>:<project>:<status>": a ticket status only a person sets (an approval
 * column, say) that starts the agent. Null for any other entry.
 */
function personStatus(entry: string): string | null {
  if (!entry.startsWith("status:")) return null;
  const parts = entry.split(":");
  return parts.length >= 4 ? parts.slice(3).join(":") : null;
}

/**
 * How an agent starts, as a short label: "@mention", "Jira KEY", "schedule", "webhook", "▶ manual", or for
 * a reviewer or after-merge agent whose pull requests come from people, "⚡ PR opened · <repo>" or "⚡ merged · <repo>".
 */
function entryLabel(entry: string): string {
  const gate = personStatus(entry);
  if (gate) return `◆ ${gate} · person`;
  if (entry.startsWith("mention:")) return "@mention";
  if (entry.startsWith("jira:")) return `Jira ${entry.slice("jira:".length)}`;
  if (entry.startsWith("pull_request:")) return `⚡ PR opened · ${shortRepo(entry.slice("pull_request:".length))}`;
  if (entry.startsWith("push:")) return `⚡ merged · ${shortRepo(entry.slice("push:".length))}`;
  if (entry === "manual") return "▶ manual";
  return entry;
}

/**
 * A flow as one line, from its key agent: how it starts, then whom the key agent delegates to, who reviews
 * their pull requests, how findings go back, and what a merge starts. Example:
 * "@mention → delivery ⇢ builder → PR → reviewer ↺ fix ≤2".
 */
function flowStrip(flow: LinkFlow, data: AgentLinks): string {
  const nameOf = (id: string) => data.agents.find((a) => a.id === id)?.name ?? id;
  const key = data.agents.find((a) => a.id === flow.key);
  const out = (from: Set<string>, kind: LinkEdge["kind"]) =>
    data.edges.filter((edge) => edge.kind === kind && from.has(edge.from));
  const parts: string[] = [];
  if (key?.entry[0]) parts.push(entryLabel(key.entry[0]), "→");
  parts.push(nameOf(flow.key));
  const children = [...new Set(out(new Set([flow.key]), "delegates").map((edge) => edge.to))];
  if (children.length > 0) parts.push("⇢", children.map(nameOf).join(" / "));
  const walked = new Set([flow.key, ...children]);
  const reviewers = [...new Set(out(walked, "reviews").map((edge) => edge.to))];
  for (const id of reviewers) parts.push("→ PR →", nameOf(id));
  for (const label of new Set(out(new Set(reviewers), "fixes").map((edge) => edge.label ?? "fix")))
    parts.push(`↺ ${label}`);
  for (const id of new Set(out(new Set([...walked, ...reviewers]), "after_merge").map((edge) => edge.to)))
    parts.push("→ merged →", nameOf(id));
  // Ticket hand-offs: an agent moves the ticket to a status that starts the next one.
  for (const edge of out(new Set([...walked, ...reviewers]), "status"))
    parts.push(`→ ${edge.label} →`, nameOf(edge.to));
  // The flow's other person-started agents, in the order they appear: "◆ Approved · person → builder".
  for (const id of flow.entryAgentIds) {
    if (id === flow.key) continue;
    const gate = data.agents
      .find((a) => a.id === id)
      ?.entry.map(personStatus)
      .find((s) => s !== null);
    if (gate) parts.push(`· ◆ ${gate} · person →`, nameOf(id));
  }
  return parts.join(" ");
}

/** One agent's runs in the pane's window: how many, their cost, the last three statuses (newest first), whether one is going. */
function agentStats(rows: RunRow[], agentId: string): { runs: number; cost: number; last: string[]; running: boolean } {
  const own = rows
    .filter((row) => row.agentId === agentId)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return {
    runs: own.length,
    cost: own.reduce((sum, row) => sum + row.costUsd, 0),
    last: own.slice(0, 3).map((row) => row.status),
    running: own.some((row) => row.status === "running" || row.status === "pending"),
  };
}

type AgentRole = "lead" | "reviewer" | "manual" | "sub" | "related";
/**
 * An agent's part in its flow, which sets its colour: a lead delegates (or is the flow's key agent), a
 * reviewer is started by a pull request, a manual agent is started by hand, a sub-agent is only delegated
 * to, and a related agent is shown beside the flow without a link into it.
 */
function agentRole(agent: LinkAgent, flow: LinkFlow | null, data: AgentLinks): AgentRole {
  if (flow?.related.includes(agent.id)) return "related";
  const out = data.edges.filter((edge) => edge.from === agent.id);
  const into = data.edges.filter((edge) => edge.to === agent.id);
  if (flow?.key === agent.id || out.some((edge) => edge.kind === "delegates")) return "lead";
  if (into.some((edge) => edge.kind === "reviews")) return "reviewer";
  if (agent.entry.includes("manual")) return "manual";
  if (into.length > 0 && into.every((edge) => edge.kind === "delegates")) return "sub";
  return agent.entry.length > 0 ? "lead" : "sub";
}

/** What starts an agent, as a chip: its own entry, or the link into it (a pull request, a merge); null for a sub-agent. */
function entryChip(agent: LinkAgent, data: AgentLinks): string | null {
  const entry = agent.entry[0];
  if (entry?.startsWith("mention:")) return "⚡ mention";
  if (entry === "manual") return "▶ manual";
  if (entry === "schedule") return "⏱ schedule";
  if (
    entry?.startsWith("jira:") ||
    entry?.startsWith("status:") ||
    entry?.startsWith("pull_request:") ||
    entry?.startsWith("push:")
  )
    return entryLabel(entry);
  if (entry) return `⚡ ${entry}`;
  const into = data.edges.filter((edge) => edge.to === agent.id);
  if (into.some((edge) => edge.kind === "reviews")) return "⚡ PR opened";
  if (into.some((edge) => edge.kind === "after_merge")) return "⚡ merged";
  const status = into.find((edge) => edge.kind === "status");
  if (status) return `⚡ ${status.label ?? "status"}`;
  return null;
}

/** An entry point as the Flow tab writes it: "@mention your-org/mobile", "Jira KEY", "▶ manual", "⏱ schedule". */
function entryLine(entry: string): string {
  if (entry.startsWith("mention:")) return `@mention ${entry.slice("mention:".length).replace(/^[a-z]+:/, "")}`;
  if (entry === "schedule") return "⏱ schedule";
  return entryLabel(entry);
}

/** An agent's entry points on one line for the map: several mentions read as a count of repositories. */
function entryText(agent: LinkAgent): string {
  const mentions = agent.entry.filter((entry) => entry.startsWith("mention:"));
  const rest = agent.entry.filter((entry) => !entry.startsWith("mention:"));
  const parts = [
    ...(mentions.length > 1 ? [`@mention · ${mentions.length} repositories`] : mentions.map(entryLine)),
    ...rest.map(entryLine),
  ];
  return parts.join(" · ") || "▶ manual";
}

/** One line of the terminal's Flow tree: its depth, the agent it names (null for an entry or an event). */
type TreeLine = { depth: number; agentId: string | null; text: string; ref?: boolean };
// The order an agent's links are walked in the tree: hand-offs first, the loop back last.
const TREE_ORDER: LinkEdge["kind"][] = ["delegates", "reviews", "after_merge", "status", "fixes"];

/**
 * A flow as a top-down tree, one block per entry agent (the key agent first): its entry line, then the
 * agent, then its links depth first. A delegation is "⇢ <label> <name>"; a review is "→ (PR opened)" and
 * the reviewer under it; a merge "→ (merged)" and the agent; a fix round "↺ <label> → back to <name>",
 * never walked into. An agent drawn in full already is written again as "<name>  (shared, shown above)".
 */
function flowTree(flow: LinkFlow, data: AgentLinks): TreeLine[] {
  const byId = new Map(data.agents.map((a) => [a.id, a]));
  const nameOf = (id: string) => byId.get(id)?.name ?? id;
  const members = new Set(flow.agentIds);
  const drawn = new Set<string>();
  const lines: TreeLine[] = [];
  const agentLine = (id: string, depth: number, prefix: string) => {
    if (drawn.has(id)) {
      lines.push({ depth, agentId: id, text: `${prefix}${nameOf(id)}  (shared, shown above)`, ref: true });
      return;
    }
    drawn.add(id);
    lines.push({ depth, agentId: id, text: `${prefix}${nameOf(id)}` });
    const seen = new Set<string>();
    const out = data.edges
      .filter((edge) => edge.from === id && members.has(edge.to))
      .sort((a, b) => TREE_ORDER.indexOf(a.kind) - TREE_ORDER.indexOf(b.kind));
    for (const edge of out) {
      const key = `${edge.kind}\u0000${edge.to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (edge.kind === "delegates") agentLine(edge.to, depth + 1, `⇢ ${edge.label ? `${edge.label} ` : ""}`);
      else if (edge.kind === "fixes")
        lines.push({ depth: depth + 1, agentId: null, text: `↺ ${edge.label ?? "fix"} → back to ${nameOf(edge.to)}` });
      else {
        const event =
          edge.kind === "reviews"
            ? (edge.label ?? "PR opened")
            : edge.kind === "status"
              ? `status: ${edge.label ?? "changed"}`
              : "merged";
        lines.push({ depth: depth + 1, agentId: null, text: `→ (${event})` });
        agentLine(edge.to, depth + 2, "");
      }
    }
  };
  const entries = [flow.key, ...flow.entryAgentIds.filter((id) => id !== flow.key)].filter(
    (id) => flow.entryAgentIds.includes(id) && byId.has(id),
  );
  for (const id of entries) {
    lines.push({ depth: 0, agentId: null, text: byId.get(id)!.entry.map(entryLine).join(" · ") || "▶ manual" });
    agentLine(id, 1, "");
  }
  // An agent no entry reaches still gets its own block.
  for (const id of flow.agentIds) if (!drawn.has(id) && byId.has(id)) agentLine(id, 0, "");
  return lines;
}

/** A node of the desktop Flow map: an agent's box, an event's pill, or an entry's text. */
type MapNode = {
  id: string;
  kind: "agent" | "event" | "entry";
  label: string;
  /** The names a lead hands to this agent by (its delegation's bound name), written in its box. */
  tag?: string;
  x: number;
  y: number;
  w: number;
  h: number;
};
type MapEdge = { from: string; to: string; dashed: boolean; label: string | null };
const MAP_PAD = 16;
// Room on the right for the fix rounds' curves back up.
const MAP_LOOP = 64;
const MAP_COL_GAP = 40;
const MAP_ROW_GAP = 56;
// Room for a node's text: about 7.2px a character at the name's 12px, 6.2px at the stats line's 10px,
// and 18px of padding either side, so neither line runs into the border.
const NODE_PAD = 18;
const nodeWidth = (label: string, detail = ""): number =>
  Math.ceil(Math.max(124, 7.2 * label.length + 2 * NODE_PAD, 6.2 * detail.length + 2 * NODE_PAD));

/**
 * A flow as a layered map: entries on top (text), then each agent in the row of its depth from the
 * entries over delegations, reviews and merges (not fix rounds), with a "PR opened" pill per reviewed
 * repository between writer and reviewer and a "merged" pill per merged repository. A row is ordered by
 * name and centred. Delegations and fix rounds are dashed; fix rounds curve back up.
 */
function flowMap(
  flow: LinkFlow,
  data: AgentLinks,
  /** The line under an agent's name, so its box is wide enough for it. */
  detail: (id: string) => string = () => "",
): { nodes: MapNode[]; edges: MapEdge[]; width: number; height: number } {
  const byId = new Map(data.agents.map((a) => [a.id, a]));
  const members = flow.agentIds.filter((id) => byId.has(id));
  const inFlow = new Set(members);
  const links = data.edges.filter((edge) => inFlow.has(edge.from) && inFlow.has(edge.to));
  const nodes = new Map<string, { kind: MapNode["kind"]; label: string }>();
  const edges: MapEdge[] = [];
  const row = new Map<string, number>();
  const addEdge = (edge: MapEdge) => {
    if (!edges.some((e) => e.from === edge.from && e.to === edge.to && e.dashed === edge.dashed)) edges.push(edge);
  };

  for (const id of members) nodes.set(id, { kind: "agent", label: byId.get(id)!.name });
  for (const id of flow.entryAgentIds.filter((id) => inFlow.has(id))) {
    const agent = byId.get(id)!;
    // A status only a person sets (an approval) gets a pill of its own; other entries share one line.
    const gates = agent.entry.map(personStatus).filter((s): s is string => s !== null);
    const rest = agent.entry.filter((e) => personStatus(e) === null);
    const starts = [
      ...(rest.length > 0 || gates.length === 0
        ? [{ node: `entry:${id}`, label: entryText({ ...agent, entry: rest }) }]
        : []),
      ...gates.map((gate) => ({ node: `gate:${id}:${gate}`, label: `◆ ${gate} · person` })),
    ];
    for (const { node, label } of starts) {
      nodes.set(node, { kind: "entry", label });
      row.set(node, 0);
      addEdge({ from: node, to: id, dashed: false, label: null });
    }
    row.set(id, 1);
  }
  const eventOf = (edge: LinkEdge): string => {
    const id = `event:${edge.kind}:${edge.repository ?? ""}${edge.kind === "status" ? `:${(edge.label ?? "").toLowerCase()}` : ""}`;
    const label =
      edge.kind === "reviews" ? "PR opened" : edge.kind === "status" ? `status: ${edge.label ?? "changed"}` : "merged";
    if (!nodes.has(id)) nodes.set(id, { kind: "event", label });
    return id;
  };
  // Shortest depth from the entries; an event takes a row of its own.
  const relax = (id: string, depth: number): boolean => {
    if ((row.get(id) ?? Infinity) <= depth) return false;
    row.set(id, depth);
    return true;
  };
  for (let changed = true, rounds = 0; changed && rounds <= nodes.size * 2; rounds++) {
    changed = false;
    for (const edge of links) {
      const from = row.get(edge.from);
      if (from === undefined || edge.kind === "fixes") continue;
      if (edge.kind === "delegates") changed = relax(edge.to, from + 1) || changed;
      else {
        const event = eventOf(edge);
        changed = relax(event, from + 1) || changed;
        changed = relax(edge.to, row.get(event)! + 1) || changed;
      }
    }
  }
  // Then push each node below everything that leads into it (bounded, so a status loop can't run away):
  // an agent that a later agent delegates to sits under that agent, not beside its earlier lead.
  const push = (id: string, depth: number): boolean => {
    if ((row.get(id) ?? -1) >= depth) return false;
    row.set(id, depth);
    return true;
  };
  for (let changed = true, rounds = 0; changed && rounds <= nodes.size; rounds++) {
    changed = false;
    for (const edge of links) {
      const from = row.get(edge.from);
      if (from === undefined || edge.kind === "fixes") continue;
      if (edge.kind === "delegates") changed = push(edge.to, from + 1) || changed;
      else {
        const event = eventOf(edge);
        changed = push(event, from + 1) || changed;
        changed = push(edge.to, row.get(event)! + 1) || changed;
      }
    }
  }
  for (const edge of links) {
    // The bound name is written in the sub-agent's box, so the line carries no label.
    if (edge.kind === "delegates") addEdge({ from: edge.from, to: edge.to, dashed: true, label: null });
    else if (edge.kind === "fixes") addEdge({ from: edge.from, to: edge.to, dashed: true, label: edge.label ?? "fix" });
    else {
      const event = eventOf(edge);
      addEdge({ from: edge.from, to: event, dashed: false, label: null });
      addEdge({ from: event, to: edge.to, dashed: false, label: null });
    }
  }
  // Whatever no entry reaches sits below the rest.
  const last = Math.max(0, ...row.values());
  for (const id of nodes.keys()) if (!row.has(id)) row.set(id, last + 1);

  const rows: string[][] = [];
  for (const [id, r] of row) (rows[r] ??= []).push(id);
  const placed: MapNode[] = [];
  const tags = new Map<string, string>();
  for (const edge of links)
    if (edge.kind === "delegates" && edge.label) {
      const had = tags.get(edge.to);
      const names = had ? had.slice(2).split(" · ") : [];
      if (!names.includes(edge.label)) tags.set(edge.to, `⇢ ${[...names, edge.label].join(" · ")}`);
    }
  const heightOf = (id: string) => (nodes.get(id)!.kind !== "agent" ? 28 : tags.has(id) ? 64 : 50);
  const widthOf = (id: string) => {
    const { kind, label } = nodes.get(id)!;
    return Math.max(nodeWidth(label, kind === "agent" ? detail(id) : ""), nodeWidth("", tags.get(id) ?? ""));
  };
  const rowWidth = (ids: string[]) =>
    ids.reduce((sum, id) => sum + widthOf(id), 0) + MAP_COL_GAP * Math.max(0, ids.length - 1);
  const used = rows.filter((ids) => ids && ids.length > 0);
  const inner = Math.max(0, ...used.map(rowWidth));
  // Each row under its parents: ordered by the mean centre of the nodes above that lead into it (fix
  // rounds, which loop back up, do not count), so arrows cross as little as they can; then by name.
  const centre = new Map<string, number>();
  const byName = (a: string, b: string) => nodes.get(a)!.label.localeCompare(nodes.get(b)!.label) || a.localeCompare(b);
  const pull = (id: string): number | null => {
    const above = edges.filter((e) => e.to === id && centre.has(e.from)).map((e) => centre.get(e.from)!);
    return above.length === 0 ? null : above.reduce((sum, x) => sum + x, 0) / above.length;
  };
  let y = MAP_PAD;
  for (const ids of used) {
    const keys = new Map(ids.map((id) => [id, pull(id)]));
    ids.sort((a, b) => {
      const ka = keys.get(a) ?? null;
      const kb = keys.get(b) ?? null;
      if (ka !== null && kb !== null && ka !== kb) return ka - kb;
      if ((ka === null) !== (kb === null)) return ka === null ? 1 : -1;
      return byName(a, b);
    });
    const tall = Math.max(...ids.map(heightOf));
    let x = MAP_PAD + (inner - rowWidth(ids)) / 2;
    for (const id of ids) {
      const { kind, label } = nodes.get(id)!;
      const w = widthOf(id);
      const h = heightOf(id);
      const tag = tags.get(id);
      placed.push({ id, kind, label, ...(tag ? { tag } : {}), x, y: y + (tall - h) / 2, w, h });
      centre.set(id, x + w / 2);
      x += w + MAP_COL_GAP;
    }
    y += tall + MAP_ROW_GAP;
  }
  return { nodes: placed, edges, width: inner + 2 * MAP_PAD + MAP_LOOP, height: y - MAP_ROW_GAP + MAP_PAD };
}

/** Text made safe inside SVG markup. */
const svgText = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const EVENT_STROKE = "#a8a29e";
// A ticket status only a person sets (an approval): wardby gold, readable on light and dark.
const PERSON_GOLD = "#c9aa70";
// Agent names on the map: a mid-tone that reads on light and dark (SVG takes no theme names).
const MAP_LABEL = "#8a94a6";

/**
 * The Flow map as one SVG: agent boxes filled with a tint of their role's colour and stroked in it (red
 * when their last run failed), the selected agent heavier, bold and ringed, the rest dimmed; events as
 * dashed pills with italic labels; entries as text. Arrows run down; fix rounds curve back up on the right.
 */
function flowMapSvg(
  map: ReturnType<typeof flowMap>,
  opts: {
    selected: string;
    colour: (id: string) => string;
    stats: (id: string) => string;
    failed: (id: string) => boolean;
    /** Dim every agent but the selected one; the larger browser page keeps them all at full strength. */
    dimOthers?: boolean;
  },
): string {
  const at = new Map(map.nodes.map((node) => [node.id, node]));
  const font = 'font-family="system-ui,sans-serif"';
  const parts: string[] = [
    `<defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 z" fill="${EVENT_STROKE}" /></marker></defs>`,
  ];
  // Straight arrows leave a box's bottom and enter a box's top at points spread across its width, in the
  // order of the box at the other end, so they neither meet in one point nor cross at the box. A box a fix
  // round loops back into keeps its right quarter for that loop.
  const isDown = (edge: MapEdge) => {
    const a = at.get(edge.from);
    const b = at.get(edge.to);
    return !!a && !!b && b.y > a.y;
  };
  const midX = (id: string) => {
    const node = at.get(id)!;
    return node.x + node.w / 2;
  };
  const port = (node: MapNode, list: string[], id: string, hasLoop: boolean) => {
    const span = hasLoop ? node.w * 0.66 : node.w;
    return node.x + (span * (list.indexOf(id) + 1)) / (list.length + 1);
  };
  const ins = new Map<string, string[]>();
  const outs = new Map<string, string[]>();
  for (const edge of map.edges.filter(isDown)) {
    (ins.get(edge.to) ?? ins.set(edge.to, []).get(edge.to)!).push(edge.from);
    (outs.get(edge.from) ?? outs.set(edge.from, []).get(edge.from)!).push(edge.to);
  }
  for (const list of [...ins.values(), ...outs.values()]) list.sort((p, q) => midX(p) - midX(q));
  const loopsInto = new Set(map.edges.filter((edge) => !isDown(edge)).map((edge) => edge.to));
  for (const edge of map.edges) {
    const a = at.get(edge.from);
    const b = at.get(edge.to);
    if (!a || !b) continue;
    const dash = edge.dashed ? ' stroke-dasharray="5 4"' : "";
    const line = `stroke="${EVENT_STROKE}" stroke-width="1.5" fill="none"${dash} marker-end="url(#arrow)"`;
    if (b.y <= a.y) {
      // A loop back up: out of the source's right edge, round the right of the map, over the target's row
      // and down into its top, so it crosses no other box.
      const sx = a.x + a.w;
      const sy = a.y + a.h / 2;
      const tx = b.x + (b.w * 3) / 4;
      const top = b.y - 22;
      // Square to the right margin (clear of every box), up it, across over the target and down.
      const bend = map.width - MAP_PAD - 8;
      const r = 10;
      parts.push(
        `<path d="M${sx},${sy} L${bend - r},${sy} Q${bend},${sy} ${bend},${sy - r} L${bend},${top + r} Q${bend},${top} ${bend - r},${top} L${tx + r},${top} Q${tx},${top} ${tx},${top + r} L${tx},${b.y - 2}" ${line} />`,
      );
      if (edge.label)
        parts.push(
          `<text x="${sx + 8}" y="${sy + 14}" font-size="10" fill="${EVENT_STROKE}" ${font}>${svgText(edge.label)}</text>`,
        );
      continue;
    }
    const sx = port(a, outs.get(a.id) ?? [a.id], b.id, false);
    const sy = a.y + a.h;
    const tx = port(b, ins.get(b.id) ?? [b.id], a.id, loopsInto.has(b.id));
    const ty = b.y - 2;
    parts.push(`<path d="M${sx},${sy} L${tx},${ty}" ${line} />`);
  }

  for (const node of map.nodes) {
    const cx = node.x + node.w / 2;
    if (node.kind === "entry") {
      // A status only a person sets (an approval) is a gold pill; other entries are plain text.
      const isPerson = node.label.includes("· person");
      if (isPerson)
        parts.push(
          `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="${node.h / 2}" fill="${PERSON_GOLD}2a" stroke="${PERSON_GOLD}" />`,
        );
      parts.push(
        `<text x="${cx}" y="${node.y + node.h / 2 + 4}" text-anchor="middle" font-size="12"${isPerson ? ' font-weight="600"' : ""} fill="${isPerson ? PERSON_GOLD : EVENT_STROKE}" ${font}>${svgText(node.label)}</text>`,
      );
      continue;
    }
    if (node.kind === "event") {
      parts.push(
        `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="${node.h / 2}" fill="none" stroke="${EVENT_STROKE}" stroke-dasharray="4 3" />`,
        `<text x="${cx}" y="${node.y + node.h / 2 + 4}" text-anchor="middle" font-size="11" font-style="italic" fill="${EVENT_STROKE}" ${font}>${svgText(node.label)}</text>`,
      );
      continue;
    }
    const colour = opts.colour(node.id).slice(0, 7);
    const stroke = opts.failed(node.id) ? SVG_FAILED : colour;
    const isSelected = node.id === opts.selected;
    const group: string[] = [];
    if (isSelected)
      group.push(
        `<rect x="${node.x - 4}" y="${node.y - 4}" width="${node.w + 8}" height="${node.h + 8}" rx="10" fill="none" stroke="${stroke}" stroke-opacity=".45" />`,
      );
    group.push(
      `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="7" fill="${colour}2a" stroke="${stroke}" stroke-width="${isSelected ? 2 : 1}" />`,
      ...(node.tag
        ? [
            `<text x="${cx}" y="${node.y + 17}" text-anchor="middle" font-size="10" font-style="italic" fill="${EVENT_STROKE}" ${font}>${svgText(node.tag)}</text>`,
          ]
        : []),
      `<text x="${cx}" y="${node.y + (node.tag ? 35 : 21)}" text-anchor="middle" font-size="12"${isSelected ? ' font-weight="700"' : ""} fill="${MAP_LABEL}" ${font}>${svgText(node.label)}</text>`,
      `<text x="${cx}" y="${node.y + (node.tag ? 52 : 38)}" text-anchor="middle" font-size="10" fill="${EVENT_STROKE}" ${font}>${svgText(opts.stats(node.id))}</text>`,
    );
    parts.push(isSelected || opts.dimOthers === false ? group.join("") : `<g opacity=".55">${group.join("")}</g>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${map.width}" height="${map.height}" viewBox="0 0 ${map.width} ${map.height}">${parts.join("")}</svg>`;
}

/** One agent's row under the larger map. */
type FlowPageAgent = { name: string; colour: string; kind: string; stats: string; budget: string; prompt: string };
/** One run under the larger map; `depth` > 0 for a sub-agent's run under its lead's. */
type FlowPageRun = { name: string; status: string; when: string; cost: string; depth: number; isFailed: boolean };

/**
 * The Flow map as a page of its own, for a browser: the map at the window's width, a legend, the flow's
 * agents and its recent runs. Only what the pane already shows (names, models, budgets, a prompt's
 * first line, run stats) goes in, every piece escaped; list_agent_links carries no secret values.
 */
function flowPageHtml(page: {
  title: string;
  svg: string;
  mapWidth: number;
  strip: string;
  agents: FlowPageAgent[];
  runs: FlowPageRun[];
  generated: string;
}): string {
  const esc = svgText;
  const agents = page.agents
    .map(
      (a) =>
        `<tr><td><span class="bar" style="background:${esc(a.colour.slice(0, 7))}"></span>${esc(a.name)}</td>` +
        `<td>${esc(a.kind)}</td><td>${esc(a.stats)}</td><td>${esc(a.budget)}</td><td class="dim">${esc(a.prompt)}</td></tr>`,
    )
    .join("");
  const runs =
    page.runs.length === 0
      ? `<p class="dim">No runs in the pane's window.</p>`
      : `<ul class="runs">${page.runs
          .map(
            (r) =>
              `<li style="margin-left:${r.depth * 20}px"><span class="dot${r.isFailed ? " failed" : ""}"></span>` +
              `${esc(r.name)} <span class="dim">· ${esc(r.status)} · ${esc(r.when)} · ${esc(r.cost)}</span></li>`,
          )
          .join("")}</ul>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(page.title)} · wardby flow</title>
<style>
:root{--bg:#fafaf9;--fg:#1c1917;--dim:#78716c;--line:#e7e5e4;--card:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#1c1917;--fg:#f5f5f4;--dim:#a8a29e;--line:#44403c;--card:#292524}}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,sans-serif}
main{max-width:1600px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:15px;margin:28px 0 8px}
.dim{color:var(--dim)}.strip{font-family:ui-monospace,monospace;font-size:13px;overflow-wrap:anywhere}
.map{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;overflow:auto;margin-top:16px}
.map svg{display:block;width:100%;height:auto;max-width:${Math.round(page.mapWidth * 2)}px;margin:0 auto}
.legend{display:flex;flex-wrap:wrap;gap:16px;font-size:12px;margin-top:8px}
.legend span{display:inline-flex;align-items:center;gap:6px}
.sw{width:12px;height:12px;border-radius:3px;display:inline-block}
table{border-collapse:collapse;width:100%}td{padding:6px 10px 6px 0;border-top:1px solid var(--line);vertical-align:top}
.bar{display:inline-block;width:4px;height:14px;border-radius:2px;margin-right:8px;vertical-align:-2px}
.runs{list-style:none;padding:0;margin:0}.runs li{padding:3px 0}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#15b982;margin-right:8px}.dot.failed{background:${SVG_FAILED}}
@media (max-width:700px){td:nth-child(5){display:none}}
</style></head><body><main>
<h1>${esc(page.title)}</h1>
<div class="strip dim">${esc(page.strip)}</div>
<div class="map">${page.svg}</div>
<div class="legend dim">
<span><i class="sw" style="background:${ROLE_COLOR.lead}"></i>lead</span>
<span><i class="sw" style="background:${ROLE_COLOR.reviewer}"></i>reviewer</span>
<span><i class="sw" style="background:${ROLE_COLOR.manual}"></i>manual</span>
<span><i class="sw" style="background:${ROLE_COLOR.sub}"></i>sub-agent</span>
<span>solid arrow: trigger or hand-off</span><span>dashed: delegation or fix round</span>
<span>red border: last run failed</span>
</div>
<h2>Agents</h2><table>${agents}</table>
<h2>Recent runs</h2>${runs}
<p class="dim" style="margin-top:32px">A snapshot from the wardby runs pane, ${esc(page.generated)}. Open it again from the pane for fresh numbers.</p>
</main></body></html>
`;
}

/** What openInBrowser needs of the engine. */
type BrowserHost = {
  env: { get: (name: string) => Promise<string | undefined> };
  fs: { write: (path: string, text: string) => Promise<void> };
  process: {
    run: (argv: readonly string[]) => Promise<{ exitCode: number | null; stdout: string }>;
  };
};

/**
 * Writes a page to the temporary folder and opens it in the person's browser: `open` on macOS,
 * `xdg-open` elsewhere, `start` on Windows (where `uname` does not run). Resolves with the file's path
 * and whether a browser started; rejects only when the file could not be written.
 */
async function openInBrowser($: BrowserHost, name: string, html: string): Promise<{ path: string; isOpened: boolean }> {
  const tmp = ((await $.env.get("TMPDIR")) || (await $.env.get("TEMP")) || "/tmp").replace(/[\\/]+$/, "");
  const path = `${tmp}/wardby-flows/${name.replace(/[^A-Za-z0-9_-]/g, "_")}.html`;
  await $.fs.write(path, html);
  let system = "";
  try {
    system = (await $.process.run(["uname"])).stdout.trim();
  } catch {
    system = "Windows";
  }
  const argv =
    system === "Darwin" ? ["open", path] : system === "Windows" ? ["cmd", "/c", "start", "", path] : ["xdg-open", path];
  let isOpened = false;
  try {
    isOpened = (await $.process.run(argv)).exitCode === 0;
  } catch {
    isOpened = false;
  }
  return { path, isOpened };
}

/** An agent's kind for its pill: the coding agent's provider, else native. */
const agentKind = (agent: LinkAgent): string =>
  agent.kind === "coding"
    ? agent.codingProvider === "codex"
      ? "Codex"
      : agent.codingProvider === "claude-code"
        ? "Claude Code"
        : "coding"
    : "native";
/** A model's short name: Claude models without the "claude-" prefix. */
const shortModel = (model: string): string => model.replace(/^claude-/, "");

/** What Detail shows from get_agent's reply: the prompt, the overrun, and the names of what is attached. */
type AgentConfig = {
  systemPrompt: string;
  model: string | null;
  budgetUsd: number | null;
  overrunPercent: number;
  mcpServers: string[];
  tools: string[];
  secrets: string[];
  // Claude Code agents only.
  claudeCode: { repoSkills: boolean; sessionResume: boolean } | null;
};
/**
 * get_agent's reply as Detail draws it. Secret names come from each attached tool's allowedSecrets, as
 * get_agent returns them: names only, never a value.
 */
function agentConfig(value: Record<string, unknown>): AgentConfig {
  const list = (v: unknown): Record<string, unknown>[] =>
    Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : [];
  const tools = list(value.tools);
  const profile = value.codingProfile && typeof value.codingProfile === "object" ? value.codingProfile : null;
  const p = (profile ?? {}) as Record<string, unknown>;
  return {
    systemPrompt: typeof value.systemPrompt === "string" ? plainText(value.systemPrompt) : "",
    model: str(value.model),
    budgetUsd: value.budgetUsd == null ? null : num(value.budgetUsd),
    overrunPercent: num(value.allowedOverrunPercent),
    mcpServers: list(value.mcpServers)
      .map((m) => str(m.serverName))
      .filter((n): n is string => n !== null),
    tools: tools
      .map((t) => (t.tool && typeof t.tool === "object" ? str((t.tool as Record<string, unknown>).name) : null))
      .filter((n): n is string => n !== null),
    secrets: [
      ...new Set(
        tools.flatMap((t) =>
          Array.isArray(t.allowedSecrets) ? t.allowedSecrets.filter((x) => typeof x === "string") : [],
        ),
      ),
    ] as string[],
    claudeCode:
      profile && p.provider === "claude-code"
        ? { repoSkills: p.repoSkills !== false, sessionResume: p.sessionResume === true }
        : null,
  };
}

/** The middle value (the mean of the two middle ones for an even count); 0 for none. */
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** An agent's finished runs in the window: their median cost, how many succeeded, of how many. */
function agentTypical(rows: RunRow[], agentId: string): { median: number; ok: number; n: number } {
  const done = rows.filter((row) => row.agentId === agentId && !ACTIVE.has(row.status));
  return {
    median: median(done.map((row) => row.costUsd)),
    ok: done.filter((row) => row.status === "succeeded").length,
    n: done.length,
  };
}

/** How an agent starts, one chip per entry (or the link into it), then its repositories' settings. */
function runsWhen(agent: LinkAgent, data: AgentLinks): string[] {
  const entries =
    agent.entry.length > 0
      ? agent.entry.map((entry) => entryChip({ ...agent, entry: [entry] }, data))
      : [entryChip(agent, data)];
  const notes = agent.repositories.flatMap((r) => [
    ...(r.triggers.includes("review_fix") ? [`↺ review_fix ≤${r.reviewFixMaxRounds ?? FIX_ROUNDS}`] : []),
    ...(r.waitForCi ? ["waits for CI"] : []),
    ...(r.markReadyWhenPassing ? ["ready when passing"] : []),
  ]);
  return [...new Set([...entries.filter((c): c is string => c !== null), ...notes])];
}

/**
 * The filter text's terms, lower case: commas separate terms, and a field matches when it holds any one
 * ("delivery, builder" keeps both agents' rows). Empty for no filter.
 */
const filterTerms = (text: string): string[] =>
  text
    .toLowerCase()
    .split(",")
    .map((term) => term.trim())
    .filter((term) => term !== "");
/** Whether any filter term is in one of the fields; true for no filter. */
const anyTerm = (text: string, fields: string[]): boolean => {
  const terms = filterTerms(text);
  return terms.length === 0 || fields.some((field) => terms.some((term) => field.toLowerCase().includes(term)));
};

/** Whether the filter text is in the agent's name, model or a repository. */
const agentMatches = (agent: LinkAgent, text: string): boolean =>
  anyTerm(text, [agent.name, agent.model, ...agent.repositories.map((r) => r.repository)]);

// The status filter's choices: label, hotkey, and which statuses each keeps.
const STATUS_FILTERS: { value: Filter["status"]; label: string; hotkey: string; keeps: (status: string) => boolean }[] =
  [
    { value: "all", label: "All", hotkey: "a", keeps: () => true },
    { value: "active", label: "Active", hotkey: "t", keeps: (status) => ACTIVE.has(status) },
    { value: "failed", label: "Failed", hotkey: "f", keeps: (status) => !ACTIVE.has(status) && status !== "succeeded" },
    { value: "done", label: "Done", hotkey: "d", keeps: (status) => status === "succeeded" },
  ];

/** The rows a filter keeps: its status choice, and text found in the agent's name, the status or the trigger. */
/**
 * The rows as run trees, built from the parentRunId each row carries: every lead run (or a run whose
 * lead isn't listed), newest first, each followed by its sub-agent runs in the order they started,
 * with their depth. Only runs the pane already lists appear; a child the caller can't see is absent.
 */
function asTrees(rows: RunRow[]): { row: RunRow; depth: number }[] {
  const ids = new Set(rows.map((row) => row.id));
  const children = new Map<string, RunRow[]>();
  for (const row of rows) {
    if (row.parentRunId && ids.has(row.parentRunId)) {
      children.set(row.parentRunId, [...(children.get(row.parentRunId) ?? []), row]);
    }
  }
  const out: { row: RunRow; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (row: RunRow, depth: number) => {
    if (seen.has(row.id)) return;
    seen.add(row.id);
    out.push({ row, depth });
    const kids = [...(children.get(row.id) ?? [])].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
    for (const kid of kids) walk(kid, depth + 1);
  };
  for (const row of rows) if (!row.parentRunId || !ids.has(row.parentRunId)) walk(row, 0);
  return out;
}

/** The listed tree a run belongs to: its topmost listed lead and everything under it. */
function treeOf(rows: RunRow[], runId: string): { row: RunRow; depth: number }[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  let top = byId.get(runId);
  while (top?.parentRunId && byId.has(top.parentRunId)) top = byId.get(top.parentRunId);
  if (!top) return [];
  const trees = asTrees(rows);
  const start = trees.findIndex((entry) => entry.row.id === top!.id);
  const end = trees.findIndex((entry, i) => i > start && entry.depth === 0);
  return trees.slice(start, end === -1 ? undefined : end);
}

/** One line of the list: a pull request heading, or a run at a depth with the event that started it. */
type ListEntry =
  | { kind: "heading"; pr: string; url: string | null }
  | { kind: "run"; row: RunRow; depth: number; event: string | null };

/**
 * The run trees grouped into pull-request chains, as the admin viewer draws them: every tree whose lead
 * was started by a pull request, or opened one, sits under that pull request, newest first, the event
 * that started it (review, mention) beside it. Trees that touch no pull request stand alone.
 * Newest chain or tree first. Without triggerInfo and outcomes (an older server) every tree stands alone.
 */
function asChains(rows: RunRow[]): ListEntry[] {
  const trees: { row: RunRow; depth: number }[][] = [];
  for (const entry of asTrees(rows)) {
    if (entry.depth === 0) trees.push([entry]);
    else trees[trees.length - 1]?.push(entry);
  }
  const keyOf = (tree: { row: RunRow }[]): { pr: string; url: string | null } | null => {
    const lead = tree[0].row;
    if (lead.via) return { pr: lead.via.pr, url: lead.via.url };
    for (const { row } of tree) {
      const opened = row.outcomes.find((o) => o.kind === "pull_request" && o.pr);
      if (opened?.pr) return { pr: opened.pr, url: opened.url };
    }
    return null;
  };
  type Unit = {
    key: { pr: string; url: string | null } | null;
    trees: { row: RunRow; depth: number }[][];
    newest: number;
  };
  const units = new Map<string, Unit>();
  const alone: Unit[] = [];
  for (const tree of trees) {
    const key = keyOf(tree);
    const newest = Math.max(...tree.map(({ row }) => Date.parse(row.startedAt)));
    if (!key) {
      alone.push({ key: null, trees: [tree], newest });
      continue;
    }
    const unit = units.get(key.pr) ?? { key, trees: [], newest: 0 };
    unit.trees.push(tree);
    unit.newest = Math.max(unit.newest, newest);
    if (!unit.key?.url && key.url) unit.key = key;
    units.set(key.pr, unit);
  }
  const ordered = [...units.values(), ...alone].sort((a, b) => b.newest - a.newest);
  return ordered.flatMap((unit) => {
    // A pull request touched by one tree only reads fine without a heading.
    if (!unit.key || unit.trees.length < 2) {
      return unit.trees.flat().map(({ row, depth }) => ({ kind: "run" as const, row, depth, event: null }));
    }
    const heading: ListEntry = { kind: "heading", pr: unit.key.pr, url: unit.key.url };
    const sorted = [...unit.trees].sort((a, b) => Date.parse(b[0].row.startedAt) - Date.parse(a[0].row.startedAt));
    return [
      heading,
      ...sorted.flat().map(({ row, depth }) => ({
        kind: "run" as const,
        row,
        depth: depth + 1,
        event: depth === 0 ? (row.via?.event ?? triggerLabel(row.trigger)) : null,
      })),
    ];
  });
}

/** One group of the desktop ledger: a pull request (or issue) and its runs, or the runs that touch none. */
type LedgerGroup = {
  key: string;
  label: string;
  url: string | null;
  rows: { row: RunRow; depth: number; event: string | null }[];
};

/** The short name of the event behind a step: opened, review, fix 1, or the trigger. */
function stepLabel(row: RunRow, event: string | null): string {
  if (event === "review") return "review";
  if (event === "mention") {
    const round = /fix round (\d+) of \d+/i.exec(row.task ?? "");
    return round ? `fix ${round[1]}` : "follow-up";
  }
  if (row.outcomes.some((o) => o.kind === "pull_request") && !row.parentRunId) return "opened";
  return "";
}

/**
 * The runs as ledger groups: every tree that a pull request started or that opened one sits in that
 * pull request's group, with its sub-agent runs under their lead; the rest go to "other". Groups,
 * "other" too, are ordered by their newest run, newest first. Within a group the trees are newest first
 * for the ledger, or oldest first ("oldest") for a strip, which reads left to right.
 */
function asLedger(rows: RunRow[], order: "newest" | "oldest" = "newest"): LedgerGroup[] {
  const groups = new Map<string, LedgerGroup & { newest: number; trees: { row: RunRow; depth: number }[][] }>();
  const trees: { row: RunRow; depth: number }[][] = [];
  for (const entry of asTrees(rows)) {
    if (entry.depth === 0) trees.push([entry]);
    else trees[trees.length - 1]?.push(entry);
  }
  for (const tree of trees) {
    const lead = tree[0].row;
    const opened = tree.flatMap(({ row }) => row.outcomes).find((o) => o.kind === "pull_request" && o.pr);
    const ref = lead.via ?? (opened?.pr ? { pr: opened.pr, url: opened.url, event: "" } : null);
    const key = ref?.pr ?? "other";
    const label = !ref
      ? "Other"
      : ref.pr.startsWith("issue:")
        ? ref.pr.slice("issue:".length)
        : ref.pr.replace(/^[^/]+\//, "");
    const group = groups.get(key) ?? { key, label, url: ref?.url ?? null, rows: [], newest: 0, trees: [] };
    if (!group.url && ref?.url) group.url = ref.url;
    group.trees.push(tree);
    group.newest = Math.max(group.newest, ...tree.map(({ row }) => Date.parse(row.startedAt)));
    groups.set(key, group);
  }
  return [...groups.values()]
    .sort((a, b) => b.newest - a.newest)
    .map((group) => ({
      key: group.key,
      label: group.label,
      url: group.url,
      rows: [...group.trees]
        .sort(
          (a, b) => (order === "newest" ? -1 : 1) * (Date.parse(a[0].row.startedAt) - Date.parse(b[0].row.startedAt)),
        )
        .flat()
        .map(({ row, depth }) => ({ row, depth, event: depth === 0 ? (row.via?.event ?? null) : null })),
    }));
}

/** A step's name in full, for a strip card's detail: "Opened PR #160", "Review", "Fix round 2 of 2". */
function stepName(row: RunRow, event: string | null): string {
  if (event === "review") return "Review";
  if (event === "mention") {
    const round = /fix round (\d+) of (\d+)/i.exec(row.task ?? "");
    return round ? `Fix round ${round[1]} of ${round[2]}` : "Follow-up";
  }
  const opened = row.outcomes.find((o) => o.kind === "pull_request");
  if (opened && !row.parentRunId) return opened.text.replace(/^opened/, "Opened");
  return taskLine(row.task) ?? row.agentName;
}

/** The most steps a strip draws; earlier ones are counted and the ledger shows them all. */
const STRIP_MAX = 6;
// A strip step's column, in cells, and its drawing, in pixels: drawn a little wider than the column
// so the lines from neighbouring steps meet whatever a cell measures, then clipped to the column.
const STRIP_CELLS = 10;
const STRIP_PX = 120;

/**
 * One step of a strip as SVG: its status mark centred, a line in from the left (green when the step
 * before it succeeded) and a line out to the right (green when this step succeeded), none at the
 * strip's ends; the shown step is ringed.
 */
function stepSvg(
  status: string,
  opts: { isFirst: boolean; isLast: boolean; isPicked: boolean; intoDone: boolean },
): string {
  const mid = STRIP_PX / 2;
  const parts: string[] = [];
  if (!opts.isFirst)
    parts.push(
      `<rect x="0" y="10" width="${mid - 9}" height="2" fill="${opts.intoDone ? SVG_STATUS.succeeded : SVG_TRACK}" />`,
    );
  if (!opts.isLast)
    parts.push(
      `<rect x="${mid + 9}" y="10" width="${mid - 9}" height="2" fill="${status === "succeeded" ? SVG_STATUS.succeeded : SVG_TRACK}" />`,
    );
  if (opts.isPicked)
    parts.push(`<circle cx="${mid}" cy="11" r="10" fill="none" stroke="${SVG_STATUS.running}" stroke-width="2" />`);
  const color = svgStatus(status);
  parts.push(
    status === "pending"
      ? `<circle cx="${mid}" cy="11" r="7" fill="none" stroke="${color}" stroke-width="1.5" />`
      : `<circle cx="${mid}" cy="11" r="7" fill="${color}" />`,
  );
  const glyph = status === "succeeded" ? "✓" : status === "running" || status === "pending" ? "" : "✕";
  if (glyph)
    parts.push(
      `<text x="${mid}" y="14.5" text-anchor="middle" font-size="9" font-weight="700" fill="#fff" font-family="system-ui,sans-serif">${glyph}</text>`,
    );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${STRIP_PX}" height="22" viewBox="0 0 ${STRIP_PX} 22">${parts.join("")}</svg>`;
}

/** A group's state in a few words: what its newest active run is doing, else how it ended. */
function groupState(group: LedgerGroup): string {
  const count = `${group.rows.length} ${group.rows.length === 1 ? "run" : "runs"}`;
  // The newest active lead run says what is happening; a sub-agent run only says "running".
  const leads = [...group.rows].reverse();
  const active =
    leads.find(({ row, depth }) => depth === 0 && ACTIVE.has(row.status)) ??
    leads.find(({ row }) => ACTIVE.has(row.status));
  if (active) {
    const label = stepLabel(active.row, active.event);
    return `${count}, ${label.startsWith("fix") ? "fixing" : label === "review" ? "in review" : "running"}`;
  }
  const last = group.rows.filter(({ depth }) => depth === 0).pop()?.row;
  return `${count}, ${last && last.status !== "succeeded" ? last.status.replaceAll("_", " ") : "done"}`;
}

/** A group's state as a colour, for the bar at its row's left edge: running, failed or done. */
function groupColor(group: LedgerGroup): string {
  const state = groupTone(group);
  return state === "running" ? STATUS_COLOR.running : state === "failed" ? FAILED_COLOR : STATUS_COLOR.succeeded;
}

/** A group's state: running while any run is, else its latest lead run's outcome (in either row order). */
function groupTone(group: LedgerGroup): "running" | "failed" | "succeeded" {
  if (group.rows.some(({ row }) => ACTIVE.has(row.status))) return "running";
  const latest = group.rows
    .filter(({ depth }) => depth === 0)
    .reduce<RunRow | undefined>(
      (best, { row }) => (!best || Date.parse(row.startedAt) > Date.parse(best.startedAt) ? row : best),
      undefined,
    );
  return latest && latest.status !== "succeeded" ? "failed" : "succeeded";
}

/** A ledger group's colour bar, in the wardby palette: sky running, red failed, mint done; Other in slate. */
function groupBarHex(group: LedgerGroup): string {
  if (group.key === "other") return WARDBY.slate;
  const state = groupTone(group);
  return state === "running" ? WARDBY.sky : state === "failed" ? WARDBY.red : WARDBY.mint;
}

/** The drawing of a depth: nothing at the top, then an indent and a branch mark. */
const branch = (depth: number): string => (depth === 0 ? "" : `${"   ".repeat(depth)}└ `);

function filtered(rows: RunRow[], f: Filter): RunRow[] {
  const keeps = STATUS_FILTERS.find((choice) => choice.value === f.status)?.keeps ?? (() => true);
  return rows.filter(
    (row) =>
      keeps(row.status) &&
      anyTerm(f.text, [row.agentName, row.status, row.trigger, triggerLabel(row.trigger), row.task ?? ""]),
  );
}

type Agent = { id: string; name: string; budgetUsd: number | null };
type Call = (tool: string, args: Record<string, unknown>) => Promise<unknown>;

/** One wardby server as the pane uses it, and what the pane has learned about it. */
type Connection = {
  server: string;
  /** False once the person switched to another server: late replies are then dropped. */
  isCurrent: boolean;
  call: Call;
  agents: Agent[];
  polls: number;
  isPolling: boolean;
  /** Whether the server lists runs across agents: unknown (null) until the first poll. */
  acrossAgents: boolean | null;
  /**
   * Whether the server has get_run_steps and records steps: unknown until asked, and asked again every
   * AGENTS_EVERY polls after a no or an off, since a server may be upgraded or reset.
   */
  stepsSupport: "unknown" | "yes" | "no" | "off";
  /** Whether list_runs takes query (wardby 0.9.7+): unknown until the first search, asked again like the above. */
  querySupport: "unknown" | "yes" | "no";
  /** When the next refresh is due, and the last successful one's time (the next `since`). */
  nextAt: number;
  lastOkAt: number;
  failures: number;
  /** See withFullTexts and loadFullText. */
  fullTexts: Map<string, string>;
  textInFlight: Map<string, Promise<RunDetail | null>>;
  moreInFlight: boolean;
  isLinking: boolean;
  agentLoading: string | null;
  /** Continue locally imports or clones in progress; the pane doesn't switch server meanwhile. */
  importing: number;
};

function newConnection(server: string, call: Call): Connection {
  return {
    server,
    isCurrent: true,
    call,
    agents: [],
    polls: 0,
    isPolling: false,
    acrossAgents: null,
    stepsSupport: "unknown",
    querySupport: "unknown",
    nextAt: 0,
    lastOkAt: 0,
    failures: 0,
    fullTexts: new Map(),
    textInFlight: new Map(),
    moreInFlight: false,
    isLinking: false,
    agentLoading: null,
    importing: 0,
  };
}

/** An update that changes nothing once its server is no longer the one in use. */
function ifCurrent<T>(conn: Connection, fn: (old: T) => T): (old: T) => T {
  return (old) => (conn.isCurrent ? fn(old) : old);
}

/**
 * The wardby servers among a session's tools: those with the tools the pane can't do without. The configured
 * one first and the rest by name; the configured and current ones are always listed, as they are spelled.
 */
function wardbyServers(toolNames: string[], configured: string, current: string): string[] {
  const found = new Map<string, Set<string>>();
  for (const name of toolNames) {
    const match = /^mcp__(.+)__(list_runs|list_agents|get_run)$/.exec(name);
    if (match) found.set(match[1], (found.get(match[1]) ?? new Set()).add(match[2]));
  }
  const bySpelling = new Map<string, string>();
  for (const [name, tools] of found) if (tools.size === 3) bySpelling.set(name, name);
  bySpelling.set(toolSpelling(current), current);
  bySpelling.delete(toolSpelling(configured));
  return [configured, ...[...bySpelling.values()].sort((a, b) => a.localeCompare(b))];
}

const num = (value: unknown): number => (value == null ? 0 : Number(value));
const str = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** A pull request's key and page: `owner/repo#12`, and its GitHub URL when the host is GitHub. */
function prRef(value: Record<string, unknown>): { pr: string; url: string | null } | null {
  const repository = str(value.repository);
  const number = typeof value.number === "number" ? value.number : null;
  if (!repository || number === null) return null;
  const url =
    str(value.url) ?? (value.provider === "github" ? `https://github.com/${repository}/pull/${number}` : null);
  return { pr: `${repository}#${number}`, url };
}

/** What started a run, from the server's triggerInfo (wardby 0.8.0+): the pull request and the event. */
function toVia(info: unknown): RunRow["via"] {
  if (typeof info !== "object" || info === null) return null;
  const trigger = info as Record<string, unknown>;
  if (trigger.kind === "code_host") {
    const ref = prRef(trigger);
    return ref ? { ...ref, event: str(trigger.event) ?? "event" } : null;
  }
  if (trigger.kind === "issue") {
    const key = str(trigger.issueKey);
    return key ? { pr: `issue:${key}`, url: str(trigger.url), event: "issue" } : null;
  }
  return null;
}

/** What a run produced, from the server's outcomes (wardby 0.8.0+), as short labelled links. */
function toOutcomes(value: unknown): RunRow["outcomes"] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const outcome = item as Record<string, unknown>;
    const ref = prRef(outcome);
    switch (outcome.kind) {
      case "pull_request":
        return ref
          ? [{ kind: "pull_request", text: `opened PR #${String(outcome.number)}`, url: ref.url, pr: ref.pr }]
          : [];
      case "code_host_comment":
        return [{ kind: "comment", text: "commented", url: ref?.url ?? null, pr: ref?.pr ?? null }];
      case "check":
        return [
          {
            kind: "check",
            text: outcome.completed ? "check completed" : "check pending",
            url: ref?.url ?? null,
            pr: ref?.pr ?? null,
          },
        ];
      case "issue_comment":
        return [
          { kind: "issue_comment", text: `commented on ${String(outcome.issueKey)}`, url: str(outcome.url), pr: null },
        ];
      default:
        return [];
    }
  });
}

/** The line the server wrote for a run's newest step (lastStep.line, wardby 0.9.0+); null without one. */
function lastLineOf(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  return str((value as Record<string, unknown>).line);
}

/** A row's last step is shown on running and failed rows only (where it is or where it went wrong). */
const showsLastLine = (row: RunRow): boolean =>
  row.lastLine != null && (row.status === "running" || row.status === "failed");

function toRow(run: Record<string, unknown>, agent: Agent): RunRow {
  return {
    id: String(run.id),
    agentId: agent.id,
    agentName: agent.name,
    status: String(run.status),
    trigger: String(run.trigger ?? ""),
    costUsd: num(run.costUsd),
    budgetUsd: agent.budgetUsd,
    startedAt: String(run.startedAt),
    finishedAt: str(run.finishedAt),
    heartbeatAt: str(run.heartbeatAt),
    turns: num(run.turns),
    // The task the trigger or lead gave the run (for example "Review pull request #12 in org/repo").
    task: str(run.taskOverride),
    parentRunId: str(run.parentRunId),
    via: toVia(run.triggerInfo),
    outcomes: toOutcomes(run.outcomes),
    lastLine: lastLineOf(run.lastStep),
  };
}

/** get_run's repositories (a multi-repository run); an older server, or a single-repository run, sends none. */
function toRepositories(value: unknown): RunRepository[] {
  if (!Array.isArray(value)) return [];
  const found: RunRepository[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    const repository = str(r.repository);
    if (!repository) continue;
    found.push({
      name: str(r.name) ?? repository,
      access: r.access === "write" ? "write" : "read",
      repository,
      requestedRef: str(r.requestedRef),
      resolvedSha: str(r.resolvedSha),
      pullRequestNumber: typeof r.pullRequestNumber === "number" ? r.pullRequestNumber : null,
      pullRequestUrl: str(r.pullRequestUrl),
      resultBranch: str(r.resultBranch),
    });
  }
  return found;
}

/** The repositories of a multi-repository run other than the default one, which the run's own fields describe. */
function extraRepositories(info: RunDetail): RunRepository[] {
  return info.repositories.filter((r) => r.repository !== info.repository);
}

/** An https clone URL for a repository, or null when its host is not known from its name or pull request link. */
function cloneUrlOfRepository(r: RunRepository): string | null {
  const fromPr = cloneUrlOf(r.pullRequestUrl);
  if (fromPr) return fromPr;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(r.repository)
    ? `https://github.com/${r.repository}.git`
    : null;
}

/** What to check out for an extra repository: its branch (writable) or its commit (read), as `name branch` or `name @ sha`. */
function checkoutLine(r: RunRepository): string {
  if (r.access === "write") return `${r.repository} ${r.resultBranch ?? r.requestedRef ?? ""}`.trim();
  const at = r.resolvedSha ? r.resolvedSha.slice(0, 7) : r.requestedRef;
  return at ? `${r.repository} @ ${at}` : r.repository;
}

function toDetail(run: Record<string, unknown>): RunDetail {
  const coding = (run.codingResult ?? {}) as Record<string, unknown>;
  const lastStep = (run.lastStep ?? {}) as Record<string, unknown>;
  const pricing = (run.pricingSnapshot ?? {}) as Record<string, unknown>;
  // Each service's start-up state (serviceReadiness, wardby 0.8.0+), by name; none from an older server.
  const readiness = Array.isArray(run.serviceReadiness) ? (run.serviceReadiness as unknown[]) : [];
  const serviceStates: Record<string, string> = {};
  for (const item of readiness) {
    if (typeof item !== "object" || item === null) continue;
    const entry = item as Record<string, unknown>;
    const name = str(entry.name);
    const state = str(entry.state);
    if (name && state) serviceStates[name] = state;
  }
  // A long field's first page says where the rest starts (wardby 0.9.4+); an older server sends it whole.
  const more: RunDetail["more"] = {};
  for (const field of TEXT_FIELDS) {
    const page = run[`${field}More`];
    if (typeof page !== "object" || page === null) continue;
    const { next, total } = page as Record<string, unknown>;
    if (typeof next === "number" && typeof total === "number" && typeof run[field] === "string") {
      more[field] = { next, total };
    }
  }
  return {
    id: String(run.id),
    request: str(run.request),
    task: str(run.taskOverride),
    more,
    finalText: str(run.finalText),
    error: str(run.error),
    failureCategory: str(run.failureCategory),
    outcome: str(coding.outcome),
    repository: str(coding.repository),
    pullRequestUrl: str(coding.pullRequestUrl),
    resultBranch: str(run.resultBranch),
    repositories: toRepositories(run.repositories),
    services: Array.isArray(run.services) ? run.services.map(String) : [],
    serviceStates,
    // The model the run was billed at (its catalog entry), when the server recorded one.
    model: str(pricing.modelId),
    parentRunId: str(run.parentRunId),
    lastStepSeq: typeof lastStep.seq === "number" ? lastStep.seq : null,
  };
}

/** A detail's text for one of get_run's long fields. */
function fieldText(info: RunDetail, field: TextField): string | null {
  return field === "taskOverride" ? info.task : info[field];
}

/** The detail with one long field's text set. */
function withFieldText(info: RunDetail, field: TextField, text: string): RunDetail {
  return field === "taskOverride" ? { ...info, task: text } : { ...info, [field]: text };
}

/** get_run_steps' steps, keeping only well-formed ones. */
function toSteps(value: unknown): Step[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const s = item as Record<string, unknown>;
    if (typeof s.seq !== "number" || typeof s.summary !== "string") return [];
    return [
      {
        seq: s.seq,
        at: String(s.at ?? ""),
        kind: String(s.kind ?? ""),
        tool: str(s.tool),
        summary: plainText(s.summary),
        status: str(s.status),
        // An empty detail is no detail: nothing to expand.
        detail: typeof s.detail === "string" && plainText(s.detail) !== "" ? plainText(s.detail) : null,
        agent: typeof s.agent === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(s.agent) ? s.agent : null,
      },
    ];
  });
}

/** get_run_steps' workflow tree (#582), keeping only well-formed parts; null when there is none. */
function toWorkflow(value: unknown): WorkflowTree | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const list = (x: unknown) => (Array.isArray(x) ? (x as Record<string, unknown>[]) : []);
  const phases = list(v.phases).flatMap((p) =>
    typeof p === "object" && p !== null && typeof p.index === "number"
      ? [{ index: p.index, title: plainText(String(p.title ?? "")) }]
      : [],
  );
  const agents = list(v.agents).flatMap((a) =>
    typeof a === "object" && a !== null && typeof a.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(a.id)
      ? [
          {
            id: a.id,
            label: plainText(String(a.label ?? "")),
            phaseIndex: typeof a.phaseIndex === "number" ? a.phaseIndex : null,
            state: plainText(String(a.state ?? "")),
            attempt: typeof a.attempt === "number" ? a.attempt : 0,
          },
        ]
      : [],
  );
  return phases.length > 0 || agents.length > 0 ? { phases, agents } : null;
}

/** A row of the steps card: a step, or a heading for a workflow phase or sub-agent. */
type StepRow = { step: Step } | { heading: { key: string; text: string; sub: string | null; level: 1 | 2 } };

/**
 * A workflow run's steps grouped for reading (#582). A finished run: the main session's steps, then
 * each phase in order with each of its sub-agents (label, state, retry) and that agent's own steps
 * in order, so parallel agents read apart. A running run: in time order, with a heading wherever the
 * sub-agent changes. Any other run: the steps as they are.
 */
function groupSteps(steps: Step[], workflow: WorkflowTree | null, mode: Steps["mode"]): StepRow[] {
  if (!workflow) return steps.map((step) => ({ step }));
  const agents = new Map(workflow.agents.map((agent) => [agent.id, agent]));
  const phaseTitle = (index: number | null) =>
    workflow.phases.find((phase) => phase.index === index)?.title ?? (index === null ? "Other" : `Phase ${index}`);
  const agentSub = (id: string) => {
    const agent = agents.get(id);
    if (!agent) return null;
    return [agent.state, agent.attempt > 1 ? `attempt ${agent.attempt}` : ""].filter(Boolean).join(" · ") || null;
  };
  const agentHeading = (id: string | null): StepRow => {
    if (id === null) return { heading: { key: "main", text: "Main session", sub: null, level: 1 } };
    const agent = agents.get(id);
    const text = agent ? `${phaseTitle(agent.phaseIndex)} · ${agent.label || "agent"}` : "Sub-agent";
    return { heading: { key: `agent-${id}`, text, sub: agentSub(id), level: 2 } };
  };
  if (mode === "recent") {
    const rows: StepRow[] = [];
    let current: string | null | undefined;
    for (const step of steps) {
      if (step.agent !== current) rows.push(agentHeading(step.agent));
      current = step.agent;
      rows.push({ step });
    }
    return rows;
  }
  const byAgent = new Map<string | null, Step[]>();
  for (const step of steps) byAgent.set(step.agent, [...(byAgent.get(step.agent) ?? []), step]);
  const rows: StepRow[] = [];
  const main = byAgent.get(null) ?? [];
  if (main.length > 0) rows.push(agentHeading(null), ...main.map((step) => ({ step })));
  const phases = [...workflow.phases].sort((a, b) => a.index - b.index);
  const placed = new Set<string | null>([null]);
  for (const phase of phases) {
    const inPhase = workflow.agents.filter((agent) => agent.phaseIndex === phase.index);
    rows.push({
      heading: { key: `phase-${phase.index}`, text: phase.title || `Phase ${phase.index}`, sub: null, level: 1 },
    });
    for (const agent of inPhase) {
      placed.add(agent.id);
      const own = byAgent.get(agent.id) ?? [];
      rows.push({
        heading: { key: `agent-${agent.id}`, text: agent.label || "agent", sub: agentSub(agent.id), level: 2 },
      });
      rows.push(...own.map((step) => ({ step })));
    }
  }
  // Sub-agents outside every phase, or steps from an agent the tree does not name yet.
  for (const [id, own] of byAgent) {
    if (placed.has(id)) continue;
    rows.push(agentHeading(id), ...own.map((step) => ({ step })));
  }
  return rows;
}

/* eslint-disable no-control-regex -- matching control characters is the point */
// A copy of src/core/run-steps/control-chars.ts (the plugin cannot import src/): servers strip step
// text before storing it, but rows stored by an older server can still hold escape sequences.
const STRING_SEQUENCE = /(?:\x1b[\]PX^_]|[\x90\x98\x9d\x9e\x9f])[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)/g;
const CSI_SEQUENCE = /(?:\x1b\[|\x9b)[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]/g;
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
/* eslint-enable no-control-regex */

/** Step text without terminal control sequences or control characters other than \n and \t. */
function plainText(text: string): string {
  return text.replace(STRING_SEQUENCE, "").replace(CSI_SEQUENCE, "").replace(/\r\n/g, "\n").replace(CONTROL, "");
}

/** The most lines of a step's detail the pane shows: its end, as a detail ends in the output's end. */
const DETAIL_LINES = 40;

/** The last DETAIL_LINES lines of `detail`, and how many lines before them are not shown. */
function detailTail(detail: string): { text: string; hidden: number } {
  const lines = detail.split("\n");
  const hidden = Math.max(0, lines.length - DETAIL_LINES);
  return { text: lines.slice(hidden).join("\n"), hidden };
}

/** The cursor moved by `delta` among `seqs` (from the first or last when there is none). */
function moveCursor(current: OpenStep | null, runId: string, seqs: number[], delta: 1 | -1): OpenStep | null {
  if (seqs.length === 0) return current;
  const at = current?.runId === runId ? seqs.indexOf(current.seq) : -1;
  const next = at < 0 ? (delta > 0 ? 0 : seqs.length - 1) : Math.min(seqs.length - 1, Math.max(0, at + delta));
  // An expanded step stays expanded as the cursor moves: the detail follows the cursor.
  return { runId, seq: seqs[next], open: current?.runId === runId && current.open };
}

/** A tool step's text for the terminal's one-line row: "Bash: npm test"; what the model said for the rest. */
function stepText(step: Step): string {
  return step.kind === "tool" ? `${step.tool ?? "tool"}: ${step.summary}` : step.summary;
}

/** A tool step's result in its row's gutter: ✓ for ok, the exit code, ! for an error, … while it runs. */
function stepMark(step: Step): { mark: string; failed: boolean } | null {
  if (step.kind !== "tool") return null;
  if (step.status === null) return { mark: "…", failed: false };
  if (step.status === "ok") return { mark: "✓", failed: false };
  const code = /^exit (\d+)$/.exec(step.status)?.[1];
  return { mark: code ?? "!", failed: true };
}

/** The first DETAIL_LINES lines of `text`, and how many lines after them are not shown (what a model said reads from its start). */
function detailHead(text: string): { text: string; hidden: number } {
  const lines = text.split("\n");
  const hidden = Math.max(0, lines.length - DETAIL_LINES);
  return { text: lines.slice(0, DETAIL_LINES).join("\n"), hidden };
}

// The detail's input and output halves (src/core/run-steps/types.ts DETAIL_OUTPUT_HEADING); a JSON input
// has no raw newline, so the first match is the heading.
const OUTPUT_HEADING = /\n--- output \(end\) ---(?:\n|$)/;
// Codex's framing at the head of a command's output: dropped for display, the exit code kept.
const CODEX_FRAME = /^(?:Chunk ID: .*|Wall time: .*|Original token count: .*)$/;
const CODEX_EXIT = /^Process exited with code (-?\d{1,6})$/;
const SHELL = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z|da)?sh$/;

/** A command input as one line: a string, or an argv (a shell's -c / -lc script read as its script). */
function commandOf(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (!Array.isArray(value) || value.length === 0 || !value.every((part) => typeof part === "string")) return null;
  const argv = value as string[];
  if (argv.length === 3 && SHELL.test(argv[0]) && (argv[1] === "-c" || argv[1] === "-lc"))
    return argv[2].trim() || null;
  return argv.join(" ");
}

/**
 * A step's stored detail as the open step shows it: the command (the input JSON's `cmd` or `command`),
 * the exit code when the output says it, and the output without Codex's framing lines. Display only:
 * Copy copies the stored detail unchanged. Null when the input is not a command, to show the detail as is.
 */
function detailParts(detail: string): { command: string; exit: string | null; output: string } | null {
  const heading = OUTPUT_HEADING.exec(detail);
  const input = (heading ? detail.slice(0, heading.index) : detail).trim();
  let command: string | null = null;
  try {
    const parsed: unknown = JSON.parse(input);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const fields = parsed as Record<string, unknown>;
      command = commandOf(fields.cmd) ?? commandOf(fields.command);
    }
  } catch {
    return null;
  }
  if (command === null) return null;
  const lines = heading ? detail.slice(heading.index + heading[0].length).split("\n") : [];
  let exit: string | null = null;
  // Only the framing at the head goes: once "Output:" is passed, or a line is not framing, the rest is output.
  let at = 0;
  for (; at < lines.length; at++) {
    const code = CODEX_EXIT.exec(lines[at])?.[1];
    if (code !== undefined) exit = code;
    else if (lines[at] === "Output:") {
      at++;
      break;
    } else if (!CODEX_FRAME.test(lines[at])) break;
  }
  return { command, exit, output: lines.slice(at).join("\n").replace(/\n+$/, "") };
}

/** Runs that are active, or finished within RECENT_MS, newest first. */
function visible(rows: RunRow[], now: number): RunRow[] {
  return rows
    .filter((row) => ACTIVE.has(row.status) || now - Date.parse(row.finishedAt ?? row.startedAt) < RECENT_MS)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

function ago(iso: string | null, now: number): string {
  if (!iso) return "-";
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

function took(row: RunRow, now: number): string {
  const end = row.finishedAt ? Date.parse(row.finishedAt) : now;
  return ago(row.startedAt, end);
}

const usd = (value: number): string => `$${value.toFixed(2)}`;

// The desktop palette: colour carries a run's status, and nothing else is coloured.
// Text colours are the theme's own names, so they follow light and dark mode.
const STATUS_COLOR: Record<string, string> = { running: "suggestion", succeeded: "success", pending: "inactive" };
const FAILED_COLOR = "error";
const WARN_COLOR = "warning";
// SVG can't take theme names: mid-tone colours that read on light and dark, and a see-through grey track.
const SVG_STATUS: Record<string, string> = { running: "#3b82f6", succeeded: "#22c55e", pending: "#a8a29e" };
const SVG_FAILED = "#ef4444";
const SVG_WARN = "#f59e0b";
const SVG_TRACK = "#8884";
const svgStatus = (status: string): string => SVG_STATUS[status] ?? SVG_FAILED;
// Each ledger group sits in a soft box: a light rounded border and a little room inside.
// The theme's prompt-box border: visible in light and dark, where a dim border all but disappears.
const BORDER_COLOR = "promptBorder";
const GROUP_BOX = { borderStyle: "round", borderColor: BORDER_COLOR, paddingX: 1 } as const;

// Pills: a word on a soft tint of its colour. The word takes a theme name, so it follows light and dark
// mode; the tint is the same hue at 16% opacity, so it reads as a pale wash on a light panel and a deep
// one on a dark panel, never a fixed light fill. Only the desktop paints the tint; the terminal draws the
// word in its colour alone.
type Tone = "blue" | "green" | "red" | "amber" | "grey";
const TONES: Record<Tone, { fg: string; bg: string }> = {
  blue: { fg: "suggestion", bg: "#3b82f629" },
  green: { fg: "success", bg: "#22c55e29" },
  red: { fg: "error", bg: "#ef444429" },
  amber: { fg: "warning", bg: "#f59e0b29" },
  grey: { fg: "inactive", bg: "#a8a29e29" },
};
// The current run's row in a run tree: a faint wash, the same on light and dark.
const HIGHLIGHT_BG = "#a8a29e1f";
// The wardby.com palette, for the detail cards' colour bars (one colour per kind of section) and the
// desktop's step gutter. The mod cannot tell light from dark mode, so navy is a mid-tone that reads on both.
const WARDBY = {
  sky: "#75d4ff",
  mint: "#15b982",
  navy: "#3d6aa3",
  gold: "#c9aa70",
  slate: "#657287",
  red: "#e33d37",
} as const;
/** Each detail card's colour, by kind of section. */
const CARD_COLOR = {
  started: WARDBY.sky,
  produced: WARDBY.mint,
  tree: WARDBY.navy,
  final: WARDBY.navy,
  services: WARDBY.gold,
  steps: WARDBY.slate,
  error: WARDBY.red,
  continue: WARDBY.slate,
} as const;
type CardKind = keyof typeof CARD_COLOR;
/** Each agent role's colour on the Agents tab: its card's bar on the desktop, its row's ▎ in the terminal. */
const ROLE_COLOR: Record<AgentRole, string> = {
  lead: WARDBY.sky,
  reviewer: WARDBY.mint,
  manual: WARDBY.gold,
  sub: WARDBY.slate,
  // Grey at 80% opacity.
  related: "#a8a29ecc",
};
/** The same roles as theme colour names, for the terminal, which takes no hex colour on text. */
const ROLE_THEME: Record<AgentRole, string> = {
  lead: "suggestion",
  reviewer: "success",
  manual: "warning",
  sub: "inactive",
  related: "inactive",
};
// What each card's bar stands for, as its SVG's alt (the element needs one to be drawn).
const CARD_ALT: Record<CardKind, string> = {
  started: "Started by",
  produced: "What it produced",
  tree: "Run tree",
  final: "Final answer",
  services: "Services",
  steps: "Steps",
  error: "Error",
  continue: "Continue locally",
};
/** The Detail tab's sections: each card's colour bar on the desktop, and its heading. */
const AGENT_SECTIONS = {
  prompt: { colour: WARDBY.navy, title: "System prompt" },
  when: { colour: WARDBY.sky, title: "Runs when" },
  budget: { colour: WARDBY.gold, title: "Model & budget" },
  tools: { colour: WARDBY.mint, title: "Tools & connections" },
  last: { colour: WARDBY.slate, title: "Last runs" },
} as const;
type AgentSection = keyof typeof AGENT_SECTIONS;
// How many of an agent's runs Detail lists, and the rows of its system prompt shown before Show all.
const AGENT_LAST_RUNS = 5;
const PROMPT_ROWS = 6;
// Shell tools: their rows show the command alone, since nearly every step is one.
const SHELL_TOOLS = new Set(["Bash", "shell", "exec", "exec_command", "run_command", "local_shell"]);
// A failed step's exit code sits on a soft tint of wardby red (14%, see-through on light and dark).
const FAIL_TINT = "#e33d3724";
// The open step's inset panel, and a said step's quiet left rule.
const WELL_BG = "#a8a29e14";
// A desktop card's panel: a faint see-through grey that reads on light and dark, in place of a border.
const CARD_BG = "#a8a29e12";
const RULE_BG = "#a8a29e33";

/**
 * A card's colour bar for the desktop: a line stretched to the width it is drawn at, with round ends. The
 * stroke does not scale (vector-effect), so its 3px width and round caps stay round however far it stretches;
 * the ends sit a little in from each side so a cap is never cut off.
 */
function cardBarSvg(fill: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="3" viewBox="0 0 1000 3" preserveAspectRatio="none">` +
    `<line x1="8" y1="1.5" x2="992" y2="1.5" stroke="${fill}" stroke-width="3" stroke-linecap="round" ` +
    `vector-effect="non-scaling-stroke" /></svg>`
  );
}
/** A run status's tone: running blue, pending grey, succeeded green, anything else (failed, stopped, …) red. */
const statusTone = (status: string): Tone =>
  status === "running" ? "blue" : status === "pending" ? "grey" : status === "succeeded" ? "green" : "red";

/** What a run produced, as a pill: a pull request, a comment, a check or a Jira comment. */
function outcomeTag(kind: string, text: string): { label: string; tone: Tone } {
  if (kind === "pull_request") return { label: "PR", tone: "blue" };
  if (kind === "check") return { label: "check", tone: text.includes("pending") ? "amber" : "green" };
  if (kind === "issue_comment") return { label: "Jira", tone: "blue" };
  return { label: kind || "comment", tone: "grey" };
}

/** A coding-run service's state as a pill: ready, starting (pending or probing), failed. */
function serviceTag(state: string): { label: string; tone: Tone } | null {
  if (state === "ready") return { label: "ready", tone: "green" };
  if (state === "pending" || state === "probing") return { label: "starting", tone: "amber" };
  if (state === "failed") return { label: "failed", tone: "red" };
  return null;
}

/** A run id cut to its ends for the detail header: "cmw8…xqqw". */
const shortId = (id: string): string => (id.length > 10 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id);

/**
 * Text cut to about `max` rows of `width` columns, for a collapsed Request or Final answer: whole lines
 * while they fit, then the next one cut at a word, and how many rows are left. A row is a line, or a
 * width's worth of a long one; blank lines are kept between shown lines but not counted.
 */
function collapse(text: string, width: number, max = 3): { text: string; more: number } {
  const cols = Math.max(20, width);
  const rowsOf = (line: string) => Math.max(1, Math.ceil(line.length / cols));
  const lines = text.split("\n");
  const total = lines.reduce((sum, line) => sum + (line.trim() === "" ? 0 : rowsOf(line)), 0);
  const out: string[] = [];
  let used = 0;
  for (const line of lines) {
    if (line.trim() === "") {
      if (out.length > 0) out.push("");
      continue;
    }
    const rows = rowsOf(line);
    if (used + rows <= max) {
      out.push(line);
      used += rows;
      if (used === max) break;
      continue;
    }
    const room = (max - used) * cols;
    const cut = line.lastIndexOf(" ", room);
    out.push(`${line.slice(0, cut > room / 2 ? cut : room).trimEnd()}…`);
    used = max;
    break;
  }
  return { text: out.join("\n").trimEnd(), more: Math.max(0, total - used) };
}

/** The share of its budget a run has spent (0 without a budget). */
const budgetShare = (row: RunRow): number => (row.budgetUsd ? row.costUsd / row.budgetUsd : 0);

/** A budget's colour: the run's status, amber from 80% of the budget, red at it (a theme name). */
function budgetColor(row: RunRow): string {
  const share = budgetShare(row);
  if (share >= 1) return FAILED_COLOR;
  if (share >= 0.8) return WARN_COLOR;
  return statusColor(row.status);
}

/** The same, as a colour an SVG bar can draw. */
function budgetHex(row: RunRow): string {
  const share = budgetShare(row);
  if (share >= 1) return SVG_FAILED;
  if (share >= 0.8) return SVG_WARN;
  return svgStatus(row.status);
}

const statusColor = (status: string): string => STATUS_COLOR[status] ?? FAILED_COLOR;

/** A list row's spend: "$0.21 of $1.00", or "$0.21" without a budget. */
const costOf = (row: RunRow): string =>
  row.budgetUsd ? `${usd(row.costUsd)} of ${usd(row.budgetUsd)}` : usd(row.costUsd);

/** A desktop list row's meta line: what started it, its task as one short line, and how long it ran. */
function metaOf(row: RunRow, now: number): string {
  const trigger = `${triggerLabel(row.trigger)}${row.parentRunId ? " (from a lead run)" : ""}`;
  const task = taskLine(row.task);
  return [trigger.charAt(0).toUpperCase() + trigger.slice(1), task, took(row, now)].filter(Boolean).join(" · ");
}
const statusMark = (status: string): string =>
  status === "running" ? "●" : status === "pending" ? "○" : status === "succeeded" ? "✓" : "✗";

/** The address a run's name links to in the desktop list; the pane catches the press, and .invalid never resolves. */
const runHref = (id: string): string => `https://wardby.invalid/run/${encodeURIComponent(id)}`;

/**
 * A task as one short line: wardby wraps follow-up tasks in bracketed context and quotes whole reviews,
 * so the first plain line is kept, without a trailing "(head <sha>)." and cut to `max` characters.
 */
function taskLine(task: string | null, max = 90): string | null {
  if (!task) return null;
  const line = task
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part !== "" && !part.startsWith("[") && !part.startsWith("<"));
  if (!line) return null;
  const tidy = line.replace(/\s*\(head [0-9a-f]{7,40}\)\.?$/i, "").replace(/[.:]$/, "");
  return tidy.length > max ? `${tidy.slice(0, max - 1)}…` : tidy;
}

/** A budget bar as SVG for the desktop: a rounded track and the share spent, in the run's status colour. */
function budgetSvg(cost: number, budget: number, widthPx: number, fill: string, heightPx = 6): string {
  const share = Math.max(0, Math.min(1, cost / budget));
  const filled = share > 0 ? Math.max(3, Math.round(share * widthPx)) : 0;
  const r = heightPx / 2;
  // Stretched to the width it is drawn at: drawn without a width, it takes the room it has.
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" ` +
    `viewBox="0 0 ${widthPx} ${heightPx}" preserveAspectRatio="none">` +
    `<rect width="${widthPx}" height="${heightPx}" rx="${r}" fill="${SVG_TRACK}" />` +
    `<rect width="${filled}" height="${heightPx}" rx="${r}" fill="${fill}" /></svg>`
  );
}

function bar(cost: number, budget: number | null, width: number): string {
  if (!budget || budget <= 0) return "";
  const filled = Math.min(width, Math.round((cost / budget) * width));
  return "▓".repeat(filled) + "░".repeat(width - filled);
}

/** The tool names the session lists now; none when there is no list (an older engine, or a refusal). */
async function toolNamesOf($: { tool: { list: () => Promise<readonly { name: string }[]> } }): Promise<string[]> {
  try {
    return (await $.tool.list()).map((tool) => tool.name);
  } catch {
    return [];
  }
}

/** The names Claude gave these servers (R8), by server; a server with none is left out. */
async function namesOf(
  $: { store: { get: (key: string) => Promise<unknown> } },
  list: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const server of new Set(list)) {
    const name = readName(await $.store.get(nameKey(server)).catch(() => null));
    if (name) out.set(server, name);
  }
  return out;
}

/** Whether someone can answer a question now: a person attends the session (`isAttended`), or something draws it. */
async function canAsk($: EngineInterface, isAttended: boolean): Promise<boolean> {
  return isAttended || (await $.session.surfaces().catch(() => [])).length > 0;
}

/**
 * The question of the server Claude proposes for this folder (R7, R13): what the person picked, kept, or typed. A pick
 * is saved by `save`, as the pane's `s` saves it; `current` is the server the folder's pane uses now.
 */
async function chooseServer(
  $: EngineInterface,
  input: unknown,
  current: string,
  save: (server: string) => Promise<{ ok: boolean; text: string }>,
): Promise<{ result: ServerToolResult; names: Map<string, string> }> {
  const args = (typeof input === "object" && input !== null ? input : {}) as { server?: unknown; labels?: unknown };
  const found = compatibleServers(await toolNamesOf($));
  const names = await namesOf($, [current, ...found]);
  if (found.length === 0) return { result: { kind: "none" }, names };
  // Claude's names for the servers found (and the current one): shown beside each short id, kept once answered.
  const given = new Map<string, string>();
  if (typeof args.labels === "object" && args.labels !== null) {
    for (const [key, value] of Object.entries(args.labels as Record<string, unknown>)) {
      const server = [current, ...found].find((s) => s === key || toolSpelling(s) === toolSpelling(key));
      const name = cleanName(value);
      if (server !== undefined && name !== null) given.set(server, name);
    }
  }
  for (const [server, name] of given) names.set(server, name);
  const isCurrent = (server: string) => toolSpelling(server) === toolSpelling(current);
  const others = found.filter((server) => !isCurrent(server));
  if (others.length === 0) return { result: { kind: "only", server: current }, names };
  const suggested = typeof args.server === "string" ? args.server : "";
  // The current server once, whether or not it is connected: twice would make every name of it ambiguous.
  const known = found.some(isCurrent) ? found : [current, ...found];
  const suggestion = suggested === "" ? null : (serverNamed(suggested, known, names) ?? null);
  // Claude suggests the server this folder already uses, and it is connected: nothing to choose, so nothing asked.
  if (suggestion !== null && isCurrent(suggestion) && found.some(isCurrent)) {
    return { result: { kind: "current", server: current }, names };
  }
  const question = serverQuestion({
    found: others,
    names,
    first: suggestion,
    note: "Claude's suggestion",
    // Keep only a server that is connected: keeping one that isn't means nothing, and Esc changes nothing anyway.
    ...(found.some(isCurrent)
      ? { keep: { server: current, isFound: true, isSuggested: suggestion !== null && isCurrent(suggestion) } }
      : {}),
  });
  let answer: string;
  try {
    answer = await $.ui.ask(
      `Which Wardby server should this folder use? The runs pane here uses it, and /wardby-sync on offers it first for this workspace's new document sets.${extrasLine(question.extras, names)}`,
      { options: question.options, header: "Wardby" },
    );
  } catch {
    // Esc, or nobody answered: nothing changes.
    return { result: { kind: "kept", server: current }, names };
  }
  // An answer: the names Claude gave are kept for the next question and the status lines.
  const at = await $.clock.now().catch(() => 0);
  for (const [server, name] of given) await $.store.set(nameKey(server), { name, at }).catch(() => {});
  const pick = question.picks.get(answer) ?? serverNamed(answer, found, names);
  if (pick === null) return { result: { kind: "unread", answer }, names };
  if (pick === "keep" || isCurrent(pick)) return { result: { kind: "kept", server: current }, names };
  // The folder's choice, as pressing s saves it: never the plugin's option (R13).
  const saved = await save(pick);
  return { result: saved.ok ? { kind: "chosen", server: pick } : { kind: "busy", server: pick }, names };
}

/**
 * The server a workspace's sync goes to, asked at /wardby-sync on (R3, R7): only when several Wardby servers are
 * connected, this folder's server first. Esc, or an answer that names no server, picks none.
 */
async function askSyncServer(
  $: EngineInterface,
  folder: string,
): Promise<{ kind: "picked"; server: string } | { kind: "none" }> {
  const found = compatibleServers(await toolNamesOf($));
  if (found.length < 2) return { kind: "picked", server: found.length === 1 && found[0] ? found[0] : folder };
  const names = await namesOf($, [folder, ...found]);
  const question = serverQuestion({
    found,
    names,
    first: found.find((server) => toolSpelling(server) === toolSpelling(folder)) ?? null,
    note: "this folder's server",
  });
  let answer: string;
  try {
    answer = await $.ui.ask(
      `Sync this workspace's Markdown to which Wardby server? New document sets here go to it, and stay there.${extrasLine(question.extras, names)}${unnamedLine(found, names)}`,
      { options: question.options, header: "Wardby sync" },
    );
  } catch {
    return { kind: "none" };
  }
  const pick = question.picks.get(answer) ?? serverNamed(answer, found, names);
  return pick === null || pick === "keep" ? { kind: "none" } : { kind: "picked", server: pick };
}

export const register: Register = (on, options) => {
  // The server a folder with no choice uses (R14): the option, else the only Wardby server connected, else
  // wardby-mcp, falling back to wardby. Read from the tool list at each start, and again when the pane looks.
  let configured = defaultServer(options.server, []);
  // The option as folders' choices are saved under (R11): only a /config change drops them.
  const setting = optionSetting(options.server);
  // The server in use; replaced whole on a switch, so nothing learned from one server is used for another.
  let connection: Connection = newConnection(configured, async () => {
    throw new Error("the session has not started");
  });
  // While a run is active the pane refreshes every pollSeconds; with nothing active, every idleSeconds.
  const activeMs = Math.max(5, Number(options.pollSeconds ?? 10)) * 1000;
  const idleMs = Math.max(activeMs / 1000, Number(options.idleSeconds ?? 60)) * 1000;
  // The last start or switch: each waits for the one before.
  let switching: Promise<unknown> = Promise.resolve();
  // Each search's number: a search that a later keystroke replaced never writes its reply.
  let searchSeq = 0;
  // Polls only while the pane is open, so a closed pane never keeps a server
  // that sleeps when idle awake.
  let timer: { cancel: () => void } | null = null;
  // The Markdown sync of this session (doc-sync/): null while the syncRoots setting is empty, or before a start.
  let sync: DocSync | null = null;
  // The full name `$.tool.register` gave wardby_sync_settings; null until registered, or when sync is off.
  let settingsTool: string | null = null;
  // The full name it gave wardby_choose_server; null until registered, or when the engine refused it.
  let serverTool: string | null = null;
  // A call of a tool on any server by name, bound at each start: Markdown sync calls each set's own server.
  let callOn = async (_server: string, _tool: string, _args: Record<string, unknown>): Promise<unknown> => {
    throw new Error("the session has not started");
  };
  // Whether a person attends this session (set at its start): nobody is there to answer a proposal when not.
  let isAttended = false;
  // The sync's 5 s tick (lease, and changes other sessions handed over); replaced at each start.
  let syncTimer: { cancel: () => void } | null = null;
  // The project root `sync` was made for. A host moves a session after its start (the desktop app's spare folder,
  // `/cd`, a worktree move): each sync call reads the root first, and a new root gets a sync of its own.
  let syncRoot = "";
  // Makes the sync for a root, and stops one made by it (its timers); set at the start, null while sync is off.
  let makeSync: ((workspace: string) => { sync: DocSync; stop: () => void }) | null = null;
  let stopSync: () => void = () => {};
  // A move to a new root under way: calls that come meanwhile wait for it, so only one sync is made.
  let moving: Promise<DocSync | null> | null = null;
  /**
   * The sync for the session's root as it is now. When the root moved, the old sync stops (its timers, and its
   * leases go) and a new one starts at the new root. What the old one stored under the old root stays.
   */
  async function syncNow(root: () => Promise<string>): Promise<DocSync | null> {
    if (moving) return moving;
    const make = makeSync;
    if (!sync || !make) return sync;
    const now = await root().catch(() => syncRoot);
    if (now === "" || now === syncRoot || moving) return moving ?? sync;
    const old = sync;
    moving = (async () => {
      stopSync();
      await old.release().catch(() => {});
      const made = make(now);
      sync = made.sync;
      stopSync = made.stop;
      syncRoot = now;
      await made.sync.start().catch(() => {});
      return made.sync;
    })().finally(() => {
      moving = null;
    });
    return moving;
  }
  // The plugin's two options as typed; empty: no default. A changed option reloads the plugin with new `options`.
  const optionNames = () => ({
    owner: String(options.defaultOwner ?? ""),
    writerAgent: String(options.defaultWriterAgent ?? ""),
  });
  // What the options come to against each server's lists, read once per session and kept; a failed read is not kept.
  const resolvedDefaults = new Map<string, Promise<Defaults>>();
  function defaultsOf(server: string): Promise<Defaults> {
    const names = optionNames();
    const needsTeams = names.owner.trim() !== "";
    const needsAgents = names.writerAgent.trim() !== "" && names.writerAgent.trim().toLowerCase() !== "none";
    if (!needsTeams && !needsAgents) return Promise.resolve(NO_DEFAULTS);
    const known = resolvedDefaults.get(server);
    if (known) return known;
    const made = (async () => {
      const remote = remoteOf((tool, args) => callOn(server, tool, args));
      // Only what an option needs is asked of Wardby.
      const [me, teams, agents] = await Promise.all([
        needsTeams ? remote.whoami() : { id: "", name: "you", teamIds: [] as string[] },
        needsTeams ? remote.listTeams() : [],
        needsAgents ? remote.listWriterAgents() : [],
      ]);
      return readDefaults(names, listsFrom(me, teams, agents));
    })().catch((error: unknown) => {
      resolvedDefaults.delete(server);
      throw error;
    });
    resolvedDefaults.set(server, made);
    return made;
  }

  on("session.start", async ($, e, next) => {
    const connect = (name: string): Connection =>
      newConnection(name, async (tool, args) => parseResult(tool, await $.mcp.call(name, tool, args)));
    callOn = async (server, tool, args) => parseResult(tool, await $.mcp.call(server, tool, args));
    // The default as the tool list has it now: wardby-mcp once it is listed (R9).
    configured = defaultServer(options.server, await toolNamesOf($));
    /** The store's key for this folder's chosen server; null when the folder isn't known. */
    async function savedKey(): Promise<string | null> {
      const cwd = await $.session.cwd().catch(() => "");
      return cwd ? `server:${cwd}` : null;
    }

    /** The server chosen in this folder before, unless the plugin's server setting has changed since. */
    async function savedServer(): Promise<string | null> {
      try {
        const key = await savedKey();
        const saved = key ? ((await $.store.get(key)) as { server?: unknown; setting?: unknown } | null) : null;
        return saved && isSameSetting(saved.setting, setting) ? str(saved.server) || null : null;
      } catch {
        return null;
      }
    }

    /**
     * Makes `to` the server in use: late replies of the old one are dropped, and all it sent is cleared. No
     * poll runs until then, as its rows would be cleared too.
     */
    async function moveTo(to: string): Promise<Connection> {
      connection.isCurrent = false;
      const conn = connect(to);
      conn.nextAt = Infinity;
      connection = conn;
      searchSeq += 1;
      await update($, selected, () => null);
      await update($, runs, () => []);
      await update($, detail, () => null);
      await update($, runSteps, () => null);
      await update($, openStep, () => null);
      await update($, poll, (): Poll => ({ at: 0, error: null }));
      await update($, older, () => IDLE_OLDER);
      await update($, resume, () => null);
      await update($, expanded, () => null);
      await update($, groupOpen, () => ({}));
      await update($, picked, () => ({}));
      await update($, agentOpen, () => null);
      await update($, links, (): LinksState => ({ at: 0, data: null, error: null, notice: null }));
      await update($, flowOpen, () => ({}));
      await update($, agentInfo, () => null);
      await update($, promptOpen, () => null);
      await update($, flowCursor, () => null);
      await update($, serverInUse, () => to);
      await update($, serverSetting, () => setting);
      $.ui.status(undefined);
      conn.nextAt = 0;
      return conn;
    }

    /**
     * The server this start uses: the one in use, unless the setting changed since (then the folder's saved
     * choice, else the setting). A later start, or a reload, never moves the pane otherwise.
     */
    async function resolveServer(): Promise<void> {
      const inUse = await read($, serverInUse);
      const isKept = inUse !== null && isSameSetting(await read($, serverSetting), setting);
      const to = isKept ? inUse : ((await savedServer()) ?? configured);
      if (inUse !== to) {
        await moveTo(to);
      } else if (connection.server === to) {
        // The same module: its connection stays, with a call bound to this start.
        connection.call = connect(to).call;
      } else {
        connection.isCurrent = false;
        connection = connect(to);
      }
      if (!isKept) await update($, serverSetting, () => setting);
    }
    // One switch at a time, so one's clearing never removes what the next one loaded.
    const resolving = switching.then(resolveServer);
    switching = resolving.catch(() => {});
    await resolving;

    async function findServers(): Promise<string[]> {
      // No tool list (an older engine, or a refusal): the configured and current servers alone.
      const names = await toolNamesOf($);
      // The fallback follows the tool list (R14): a server connected after the start (the only one, or wardby-mcp)
      // becomes it, and a pane on the old fallback, with no choice of its own in this folder, moves to it. Never to
      // a server that isn't listed.
      const resolved = defaultServer(options.server, names);
      const isUp = toolsOfServer(names, resolved).length > 0;
      if (resolved !== configured && isUp) {
        const saved = await savedServer();
        const was = configured;
        configured = resolved;
        if (connection.server === was && saved === null && connection.importing === 0) await moveTo(resolved);
      }
      const found = wardbyServers(names, configured, connection.server);
      const listed = compatibleServers(names);
      await update($, servers, () => found);
      await update($, serversListed, () => listed);
      const named = await namesOf($, [...found, ...listed]);
      await update($, serverNames, () => Object.fromEntries(named));
      return found;
    }

    /** Moves the pane to another server: everything the old one sent is cleared, and its late replies are dropped. */
    async function switchServer(name: string): Promise<{ ok: boolean; text: string }> {
      const found = await findServers();
      const labels = new Map(Object.entries(await read($, serverNames)));
      // By its name, its tool-name spelling, or the name Claude gave it (or its short id).
      const to =
        found.find((s) => s === name) ??
        found.find((s) => toolSpelling(s) === name) ??
        serverNamed(name, found, labels) ??
        undefined;
      if (to === undefined) {
        const available = found.map((s) => serverLabel(s, labels)).join(", ");
        return { ok: false, text: `No wardby server named ${name}. Available: ${available}.` };
      }
      if (to === connection.server) return { ok: true, text: `The wardby runs pane already uses ${to}.` };
      if (connection.importing > 0) {
        return { ok: false, text: "Finish or wait for Continue locally before switching servers." };
      }
      await moveTo(to);
      // Only for the next session here; the switch stands without it.
      try {
        const key = await savedKey();
        if (key) await $.store.set(key, { server: to, setting });
      } catch {
        // No store: the choice lasts for this session.
      }
      // A closed pane calls no server.
      if (timer) {
        void refresh();
        if ((await read($, tab)) === "agents") void refreshLinks(true);
        else void pane.searchOlder((await read($, filter)).text, false);
      }
      return { ok: true, text: `The wardby runs pane now uses ${to}.` };
    }
    async function refresh(): Promise<void> {
      const conn = connection;
      if (conn.isPolling) return;
      conn.isPolling = true;
      try {
        const now = await $.clock.now();
        let rows: RunRow[];
        // An older server may be upgraded under the pane: ask again now and then.
        if (conn.acrossAgents === false && conn.polls % AGENTS_EVERY === 0) conn.acrossAgents = null;
        if ((conn.stepsSupport === "no" || conn.stepsSupport === "off") && conn.polls % AGENTS_EVERY === 0)
          conn.stepsSupport = "unknown";
        if (conn.querySupport === "no" && conn.polls % AGENTS_EVERY === 0) conn.querySupport = "unknown";
        if (conn.acrossAgents !== false) {
          // One call: list_runs without an agentId (wardby 0.8.0+).
          try {
            const isFull = conn.lastOkAt === 0 || conn.polls % FULL_EVERY === 0;
            const since = new Date(isFull ? now - RECENT_MS : conn.lastOkAt - OVERLAP_MS).toISOString();
            const list = isFull
              ? await fullDay(conn, since)
              : ((await conn.call("list_runs", { since, limit: 100 })) as Record<string, unknown>[]);
            const changed = list.map((run) =>
              toRow(run, {
                id: String(run.agentId),
                name: String(run.agentName ?? run.agentId),
                budgetUsd: run.agentBudgetUsd == null ? null : Number(run.agentBudgetUsd),
              }),
            );
            // An incremental reply holds only what changed (plus anything active): merge it in.
            const merged = new Map(isFull ? [] : (await read($, runs)).map((row) => [row.id, row]));
            for (const row of changed) merged.set(row.id, row);
            rows = [...merged.values()];
            conn.acrossAgents = true;
          } catch (err) {
            // An older server requires agentId: fall back to one call per agent.
            if (conn.acrossAgents === true || !/agentId/i.test(err instanceof Error ? err.message : "")) throw err;
            conn.acrossAgents = false;
            rows = await perAgentRows(conn);
          }
        } else {
          rows = await perAgentRows(conn);
        }
        conn.polls += 1;
        if (!conn.isCurrent) return;
        const fresh = visible(rows, now);
        const before = new Map((await read($, runs)).map((row) => [row.id, row.status]));
        if (!conn.isCurrent) return;
        for (const row of fresh) {
          const was = before.get(row.id);
          if (was && ACTIVE.has(was) && !ACTIVE.has(row.status)) {
            $.ui.toast(`wardby · ${row.agentName} ${row.status} in ${took(row, now)} (${usd(row.costUsd)})`);
          }
        }
        await update(
          $,
          runs,
          ifCurrent(conn, () => fresh),
        );
        await update(
          $,
          poll,
          ifCurrent(conn, (): Poll => ({ at: now, error: null, limited: conn.acrossAgents === false })),
        );
        conn.failures = 0;
        conn.lastOkAt = now;
        const active = fresh.filter((row) => ACTIVE.has(row.status)).length;
        conn.nextAt = now + (active > 0 ? activeMs : idleMs);
        if (!conn.isCurrent) return;
        $.ui.status(active > 0 ? `wardby: ${active} running` : undefined);
        const open = await read($, selected);
        // The open run: while it runs, and once more when it has just finished (its final answer, its steps).
        const openRow = open ? fresh.find((row) => row.id === open) : undefined;
        if (openRow && (ACTIVE.has(openRow.status) || ACTIVE.has(before.get(openRow.id) ?? ""))) {
          await loadDetail(openRow.id, conn);
        }
      } catch (err) {
        const now = await $.clock.now();
        const raw = err instanceof Error ? err.message : "could not reach the wardby server";
        // Auto mode gates a mod's MCP calls too; say how to allow the read-only tools.
        const message = /auto mode/i.test(raw)
          ? `auto mode refused the call. Allow mcp__${toolSpelling(conn.server)}__list_runs, mcp__${toolSpelling(conn.server)}__list_agents, mcp__${toolSpelling(conn.server)}__get_run, mcp__${toolSpelling(conn.server)}__get_run_steps, mcp__${toolSpelling(conn.server)}__get_run_text, mcp__${toolSpelling(conn.server)}__list_agent_links and mcp__${toolSpelling(conn.server)}__get_agent in /permissions, then press r.`
          : raw;
        await update(
          $,
          poll,
          ifCurrent(conn, (p): Poll => ({ ...p, at: now, error: message })),
        );
        conn.failures += 1;
        // Back off a failing or rate-limiting server: double the wait each time, up to MAX_BACKOFF_MS.
        conn.nextAt = now + Math.min(MAX_BACKOFF_MS, activeMs * 2 ** (conn.failures - 1));
      } finally {
        conn.isPolling = false;
      }
    }

    /**
     * The whole day across agents, a page at a time (`before`: the previous page's last id; wardby 0.9.2+).
     * Stops at a short page or after MAX_PAGES. An older server ignores `before` and sends the first page
     * again: a page with an id already seen ends the listing, keeping what came before.
     */
    async function fullDay(conn: Connection, since: string): Promise<Record<string, unknown>[]> {
      const all: Record<string, unknown>[] = [];
      const seen = new Set<string>();
      let before: string | undefined;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const list = (await conn.call("list_runs", {
          since,
          limit: PAGE_SIZE,
          ...(before === undefined ? {} : { before }),
        })) as Record<string, unknown>[];
        if (list.some((run) => seen.has(String(run.id)))) break;
        for (const run of list) {
          seen.add(String(run.id));
          all.push(run);
        }
        if (list.length < PAGE_SIZE) break;
        before = String(list[list.length - 1].id);
      }
      return all;
    }

    /** The older server's path: list_agents (summary when the server has it), then list_runs per agent. */
    async function perAgentRows(conn: Connection): Promise<RunRow[]> {
      if (conn.agents.length === 0 || conn.polls % AGENTS_EVERY === 0) {
        const list = (await conn.call("list_agents", { summary: true })) as Record<string, unknown>[];
        conn.agents = list.map((agent) => ({
          id: String(agent.id),
          name: String(agent.name),
          budgetUsd: agent.budgetUsd == null ? null : Number(agent.budgetUsd),
        }));
      }
      const perAgent = await Promise.all(
        conn.agents.map(async (agent) => {
          try {
            const list = (await conn.call("list_runs", { agentId: agent.id, limit: PER_AGENT })) as Record<
              string,
              unknown
            >[];
            return list.map((run) => toRow(run, agent));
          } catch {
            return [];
          }
        }),
      );
      return perAgent.flat();
    }

    async function loadDetail(runId: string, conn: Connection = connection): Promise<void> {
      try {
        const run = (await conn.call("get_run", { runId })) as Record<string, unknown>;
        const info = withFullTexts(conn, toDetail(run));
        // A late reply for a run that is no longer open must not overwrite the open run's detail.
        if ((await read($, selected)) !== runId) return;
        await update(
          $,
          detail,
          ifCurrent(conn, () => info),
        );
        await loadSteps(conn, runId, ACTIVE.has(String(run.status)), info.lastStepSeq);
      } catch (err) {
        const now = await $.clock.now();
        await update(
          $,
          poll,
          ifCurrent(conn, (p): Poll => ({
            ...p,
            at: p.at || now,
            error: err instanceof Error ? err.message : "get_run failed",
          })),
        );
      }
    }

    /**
     * The whole text of each field the server sent a first page of, read with get_run_text a piece at a
     * time, keyed by run and field. A later get_run (each poll of a running run) sends the first page
     * again; a held text of the same length replaces it, so the shown text doesn't shrink back.
     */
    const textKey = (runId: string, field: TextField) => `${runId}\u0000${field}`;
    function withFullTexts(conn: Connection, info: RunDetail): RunDetail {
      let out = info;
      for (const field of TEXT_FIELDS) {
        const page = info.more[field];
        const held = conn.fullTexts.get(textKey(info.id, field));
        const first = fieldText(info, field);
        if (!page || held === undefined || first === null) continue;
        if (held.length !== page.total || !held.startsWith(first)) continue;
        const { [field]: _done, ...rest } = out.more;
        out = { ...withFieldText(out, field, held), more: rest };
      }
      return out;
    }

    /**
     * The rest of the open run's long fields, through get_run_text, for Show full text and Copy. Pieces are
     * joined at the offsets the server gives until next is null, and the detail is updated once with the
     * whole text. An older server without get_run_text keeps the first page it sent, with no error; under
     * auto mode a toast names the rule to allow. Resolves the detail as it then is.
     */
    function loadFullText(runId: string): Promise<RunDetail | null> {
      const conn = connection;
      const pending = conn.textInFlight.get(runId);
      if (pending) return pending;
      const work = (async (): Promise<RunDetail | null> => {
        const info = await read($, detail);
        if (!info || info.id !== runId) return null;
        let out = info;
        for (const field of TEXT_FIELDS) {
          const page = out.more[field];
          let text = fieldText(out, field);
          if (!page || text === null) continue;
          let offset: number | null = page.next;
          let isUnsupported = false;
          try {
            for (let piece = 0; offset !== null && piece < MAX_TEXT_PIECES; piece += 1) {
              const reply = (await conn.call("get_run_text", { runId, field, offset })) as Record<string, unknown>;
              if (typeof reply.text !== "string" || typeof reply.offset !== "number") break;
              text = text.slice(0, reply.offset) + reply.text;
              offset = typeof reply.next === "number" && reply.next > reply.offset ? reply.next : null;
            }
          } catch (err) {
            const message = err instanceof Error ? err.message : "";
            if (UNKNOWN_TOOL.test(message)) isUnsupported = true;
            else if (/auto mode/i.test(message) && conn.isCurrent) {
              $.ui.toast(
                `Allow mcp__${toolSpelling(conn.server)}__get_run_text in /permissions to read the rest of this run's text.`,
              );
            }
            // Anything else (a network blip): keep what came, and ask again on the next press.
          }
          const { [field]: _page, ...rest } = out.more;
          if (offset === null) {
            conn.fullTexts.set(textKey(runId, field), text);
            out = { ...withFieldText(out, field, text), more: rest };
          } else if (isUnsupported) {
            // This server can't send the rest: show the first page as the text, with nothing more to fetch.
            out = { ...withFieldText(out, field, text), more: rest };
          } else {
            out = { ...withFieldText(out, field, text), more: { ...out.more, [field]: { ...page, next: offset } } };
          }
        }
        // A late reply for a run that is no longer open must not overwrite the open run's detail.
        if ((await read($, selected)) !== runId) return out;
        const current = await read($, detail);
        if (current?.id === runId)
          await update(
            $,
            detail,
            ifCurrent(conn, () => out),
          );
        return out;
      })().finally(() => conn.textInFlight.delete(runId));
      conn.textInFlight.set(runId, work);
      return work;
    }

    /**
     * A run's steps, through get_run_steps. A running run: the window of its last RECENT_STEPS, from
     * its newest seq, read again on every poll so a status that arrives later shows. A finished run:
     * from the start, a page at a time (`more` asks for the next). Steps are drawn as the server stored
     * them, already redacted; the pane adds only fixed wording. Never throws: a failure here never
     * hides the run or sets the pane's error line.
     */
    async function loadSteps(
      conn: Connection,
      runId: string,
      isActive: boolean,
      lastSeq: number | null,
      more = false,
    ): Promise<void> {
      const mode: Steps["mode"] = isActive ? "recent" : "all";
      const blank: Steps = {
        runId,
        mode,
        level: null,
        steps: [],
        next: null,
        dropped: 0,
        expired: false,
        notice: null,
        workflow: null,
      };
      try {
        if (conn.stepsSupport === "no") {
          await update(
            $,
            runSteps,
            ifCurrent(conn, () => null),
          );
          return;
        }
        if (conn.stepsSupport === "off") {
          await update(
            $,
            runSteps,
            ifCurrent(conn, (): Steps => ({ ...blank, level: "off" })),
          );
          return;
        }
        const current = await read($, runSteps);
        const same = current?.runId === runId && current.mode === mode;
        if (mode === "all" && same && !more && current.notice === null) return;
        const after =
          mode === "recent" ? Math.max(0, (lastSeq ?? 0) - RECENT_STEPS) : more && same ? (current.next ?? 0) : 0;
        if (more) {
          // A second press before the first reply would read the same cursor and append the page twice.
          if (conn.moreInFlight) return;
          conn.moreInFlight = true;
        }
        let reply: Record<string, unknown>;
        try {
          reply = (await conn.call("get_run_steps", { runId, after, limit: STEPS_PAGE })) as Record<string, unknown>;
        } finally {
          if (more) conn.moreInFlight = false;
        }
        conn.stepsSupport = reply.level === "off" ? "off" : "yes";
        // A late reply for a run that is no longer open is dropped: it must not replace the open run's steps.
        if ((await read($, selected)) !== runId) return;
        const got = toSteps(reply.steps);
        const fresh = await read($, runSteps);
        const kept = more && fresh?.runId === runId && fresh.mode === mode ? fresh.steps : [];
        const seen = new Set(kept.map((st) => st.seq));
        await update(
          $,
          runSteps,
          ifCurrent(conn, (): Steps => ({
            ...blank,
            level: str(reply.level),
            steps: mode === "recent" ? got.slice(-RECENT_STEPS) : [...kept, ...got.filter((st) => !seen.has(st.seq))],
            next: typeof reply.next === "number" ? reply.next : null,
            dropped: num(reply.dropped),
            expired: reply.expired === true,
            workflow: toWorkflow(reply.workflow),
          })),
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : "";
        if (/auto mode/i.test(message)) {
          await update(
            $,
            runSteps,
            ifCurrent(conn, (): Steps => ({
              ...blank,
              notice: `Allow mcp__${toolSpelling(conn.server)}__get_run_steps in /permissions to see this run's steps.`,
            })),
          ).catch(() => {});
        } else if (UNKNOWN_TOOL.test(message)) {
          // An older server: no steps UI for it until the next re-probe.
          conn.stepsSupport = "no";
          await update(
            $,
            runSteps,
            ifCurrent(conn, () => null),
          ).catch(() => {});
        }
        // Anything else (a network blip): keep what is shown; the next poll asks again.
      }
    }

    /**
     * Continue locally: get the run's transcript link and hand it to `wardby resume - --print` on stdin,
     * run in a clone of the repository. The link stays in this function: it is never drawn, stored or
     * logged, and is cut out of the command's output before that is kept.
     */
    // The login shell's npx and PATH, read once (see continueLocally).
    let shellNpxFound: { npx: string; path: string } | null | undefined;
    async function shellNpx(): Promise<{ npx: string; path: string } | null> {
      if (shellNpxFound !== undefined) return shellNpxFound;
      const shell = (await $.env.get("SHELL")) || "/bin/zsh";
      // Interactive and login, so version managers set up in the shell's rc files (nvm, fnm) are loaded;
      // markers keep whatever the rc files print apart from the answer.
      const probe = 'printf "\\n@@wardby-npx@@%s@@%s@@\\n" "$(command -v npx)" "$PATH"';
      try {
        const { stdout } = await $.process.run([shell, "-lic", probe], { timeoutMs: 20_000 });
        const match = /@@wardby-npx@@([^@\n]*)@@([^@\n]*)@@/.exec(stdout);
        shellNpxFound = match && match[1].startsWith("/") ? { npx: match[1], path: match[2] } : null;
      } catch {
        shellNpxFound = null;
      }
      return shellNpxFound;
    }

    /**
     * Folders beside `dir` and beside this session's folder, and one level inside those, whose git remote is
     * `repository` (owner/name): a clone the person already has, under another name or in a subfolder. A
     * git repository is not searched inside, nor are hidden folders and node_modules; the search stops
     * after 1,000 folders and 5 matches.
     */
    async function findClones(repository: string, dir: string): Promise<string[]> {
      const want = repository.toLowerCase().replace(/\.git$/, "");
      const roots = [...new Set([parentOf(dir), parentOf(pane.cwd)].filter((root) => root !== ""))];
      const found: string[] = [];
      let budget = 1000;
      const remoteIsWanted = (config: string) =>
        [...config.matchAll(/^\s*url\s*=\s*(\S+)\s*$/gm)]
          .map((m) =>
            m[1]
              .toLowerCase()
              .replace(/\.git$/, "")
              .replace(/\/$/, ""),
          )
          .some((url) => url.endsWith(`/${want}`) || url.endsWith(`:${want}`));
      const search = async (folder: string, depth: number): Promise<void> => {
        const entries = await $.fs.list(folder).catch(() => []);
        for (const entry of entries) {
          if (found.length >= 5 || budget <= 0) return;
          if (entry.kind !== "dir" || entry.name.startsWith(".") || entry.name === "node_modules") continue;
          budget -= 1;
          const path = `${folder}/${entry.name}`;
          const config = await $.fs.read(`${path}/.git/config`).catch(() => null);
          if (typeof config === "string") {
            if (remoteIsWanted(config) && !found.includes(path)) found.push(path);
          } else if (depth > 0) {
            await search(path, depth - 1);
          }
        }
      };
      for (const root of roots) await search(root, 1);
      return found;
    }

    /** Clones the repository into `dir` with the person's own git and credentials, then continues there. */
    async function cloneAndContinue(runId: string, dir: string, repo: ResumeRepo): Promise<void> {
      const conn = connection;
      const cloneUrl = cloneUrlOf(repo?.pullRequestUrl ?? null);
      if (!cloneUrl) return;
      await update(
        $,
        resume,
        ifCurrent(conn, (old): Resume => ({
          runId,
          dir,
          phase: "cloning",
          output: "",
          command: null,
          clones: old?.runId === runId ? old.clones : [],
          cloneUrl,
        })),
      );
      let result: Awaited<ReturnType<typeof $.process.run>> | null = null;
      let failure: string | null = null;
      try {
        // No terminal answers a password prompt here: one that needs a login fails at once instead of waiting.
        result = await $.process.run(["git", "clone", "--", cloneUrl, dir], {
          env: { GIT_TERMINAL_PROMPT: "0" },
          timeoutMs: 10 * 60 * 1000,
        });
      } catch (err) {
        failure = err instanceof Error ? err.message : "git clone could not start";
      }
      if (failure !== null || result?.exitCode !== 0) {
        const why = failure ?? (result?.stderr.trim().slice(-600) || `git clone exited ${result?.exitCode}`);
        await update(
          $,
          resume,
          ifCurrent(conn, (): Resume => ({
            runId,
            dir,
            phase: "error",
            output: `could not clone ${cloneUrl}: ${why}`.slice(0, 800),
            command: null,
          })),
        );
        return;
      }
      await continueLocally(runId, dir, repo);
    }

    async function continueLocally(runId: string, dir: string, repo: ResumeRepo): Promise<void> {
      const conn = connection;
      await update(
        $,
        resume,
        ifCurrent(conn, (): Resume => ({ runId, dir, phase: "running", output: "", command: null })),
      );
      let url: string | null = null;
      try {
        // A missing working folder fails to start the command with the same ENOENT as a missing npx,
        // so check it first and say which it is.
        const kind = await $.fs.stat(dir).then(
          (s) => s.kind,
          () => null,
        );
        if (kind === "other" || kind === "file") {
          throw new Error(`${dir} is not a folder: enter the path of your clone of the repository`);
        }
        if (kind === null) {
          const clones = repo?.repository ? await findClones(repo.repository, dir) : [];
          const cloneUrl = cloneUrlOf(repo?.pullRequestUrl ?? null);
          await update(
            $,
            resume,
            ifCurrent(conn, (): Resume => ({
              runId,
              dir,
              phase: "missing",
              output: `no folder at ${dir}: ${
                clones.length > 0 ? "use a clone found nearby, " : ""
              }${cloneUrl ? "clone the repository there, " : "clone the repository there yourself, "}or enter the path of your clone`,
              command: null,
              clones,
              cloneUrl,
            })),
          );
          return;
        }
        const info = (await conn.call("get_run_transcript", { runId })) as Record<string, unknown>;
        const download = info.download as { url?: unknown } | undefined;
        if (info.status !== "stored" || typeof download?.url !== "string") {
          const why = [info.status, info.reason].filter(Boolean).join(": ") || "no transcript stored";
          throw new Error(`no transcript to continue (${why})`);
        }
        url = download.url;
        const args = ["-y", "@wardby/cli@latest", "resume", "-", "--print"];
        const init = { cwd: dir, stdin: `${url}\n`, timeoutMs: 5 * 60 * 1000 };
        let result: Awaited<ReturnType<typeof $.process.run>>;
        try {
          result = await $.process.run(["npx", ...args], init);
        } catch (err) {
          // A session started outside a shell (a desktop app opened from the Dock) may have no npx on its
          // PATH: ask the login shell where npx is, and run it with that shell's PATH (npx needs node on it).
          if (!/ENOENT|failed to start/i.test(err instanceof Error ? err.message : "")) throw err;
          const found = await shellNpx();
          if (!found) {
            throw new Error(
              "npx was not found on this session's PATH or your login shell's: install Node.js, or start Claude Code from a terminal",
            );
          }
          result = await $.process.run([found.npx, ...args], { ...init, env: { PATH: found.path } });
        }
        const scrub = (text: string) => (url ? text.split(url).join("[link]") : text);
        const output = scrub(`${result.stdout}\n${result.stderr}`).trim().slice(-3000);
        // The printed command (`cd '<checkout>' && claude ...`) is the end of stdout; its quoted note may span lines.
        const stdout = scrub(result.stdout);
        const start = stdout.search(/(^|\n)cd .* && claude /);
        const command = start >= 0 ? stdout.slice(start).trim() : null;
        await update(
          $,
          resume,
          ifCurrent(conn, (): Resume => ({
            runId,
            dir,
            phase: result.exitCode === 0 ? "done" : "error",
            output,
            command,
            cleanup: result.exitCode === 0 ? cleanupOf(scrub(result.stderr)) : null,
          })),
        );
      } catch (err) {
        const raw = err instanceof Error ? err.message : "could not continue the run";
        const message = url ? raw.split(url).join("[link]") : raw;
        await update(
          $,
          resume,
          ifCurrent(conn, (): Resume => ({
            runId,
            dir,
            phase: "error",
            output: /auto mode/i.test(message)
              ? `auto mode refused the call. Allow mcp__${toolSpelling(conn.server)}__get_run_transcript in /permissions, then try again.`
              : message.slice(0, 600),
            command: null,
          })),
        );
      } finally {
        url = null;
      }
    }

    /**
     * The server's runs for the filter text, at any date (list_runs' query, wardby 0.9.7+): a fresh search
     * waits for typing to pause; `more` reads the next page of the current one. A reply that arrives after
     * the text changed is dropped.
     */
    async function searchOlder(text: string, more: boolean): Promise<void> {
      const conn = connection;
      const query = text.trim();
      const seq = ++searchSeq;
      // Several comma-separated terms narrow only the runs the pane holds: the server searches one term.
      if (query === "" || query.includes(",")) {
        await update(
          $,
          older,
          ifCurrent(conn, () => IDLE_OLDER),
        );
        return;
      }
      const current = await read($, older);
      if (more && (current.text !== query || current.next === null || current.state === "loading")) return;
      if (!more) {
        await $.clock.sleep(SEARCH_PAUSE_MS);
        if (seq !== searchSeq) return;
      }
      const stillAsked = async () => seq === searchSeq && (await read($, filter)).text.trim() === query;
      await update(
        $,
        older,
        ifCurrent(conn, (old): Older =>
          more ? { ...old, state: "loading" } : { text: query, rows: [], next: null, state: "loading", error: null },
        ),
      );
      try {
        if (conn.acrossAgents === false) conn.querySupport = "no";
        if (conn.querySupport === "unknown") {
          const probe = (await conn.call("list_runs", { query: PROBE_QUERY, limit: 1 })) as unknown[];
          conn.querySupport = Array.isArray(probe) && probe.length === 0 ? "yes" : "no";
        }
        if (conn.querySupport === "no") {
          if (await stillAsked())
            await update(
              $,
              older,
              ifCurrent(conn, (old): Older => ({ ...old, state: "unsupported" })),
            );
          return;
        }
        const before = more ? (current.next ?? undefined) : undefined;
        const list = (await conn.call("list_runs", {
          query,
          limit: PAGE_SIZE,
          ...(before === undefined ? {} : { before }),
        })) as Record<string, unknown>[];
        if (!(await stillAsked())) return;
        const found = list.map((run) =>
          toRow(run, {
            id: String(run.agentId),
            name: String(run.agentName ?? run.agentId),
            budgetUsd: run.agentBudgetUsd == null ? null : Number(run.agentBudgetUsd),
          }),
        );
        await update(
          $,
          older,
          ifCurrent(conn, (old): Older => {
            const kept = more ? old.rows : [];
            const seen = new Set(kept.map((row) => row.id));
            return {
              text: query,
              rows: [...kept, ...found.filter((row) => !seen.has(row.id))],
              next: list.length === PAGE_SIZE ? String(list[list.length - 1].id) : null,
              state: "done",
              error: null,
            };
          }),
        );
      } catch (err) {
        if (!(await stillAsked())) return;
        const error = err instanceof Error ? err.message : "the search failed";
        await update(
          $,
          older,
          ifCurrent(conn, (old): Older => ({ ...old, state: "error", error })),
        );
      }
    }

    /**
     * The Agents tab's data: list_agent_links in one call (wardby 0.9.14+). An older server without it gets
     * flows built here from list_agents, list_subagents and list_repositories, when it has at most
     * FALLBACK_MAX_AGENTS agents; past that the tab says which wardby draws flows. Skipped while what the
     * pane holds is younger than LINKS_REFRESH_MS, unless forced (r). Only the pane calls it, so nothing is
     * read while the pane is closed.
     */
    async function refreshLinks(force = false): Promise<void> {
      const conn = connection;
      if (conn.isLinking) return;
      conn.isLinking = true;
      let isFallback = false;
      try {
        const now = await $.clock.now();
        const held = await read($, links);
        if (!force && held.at !== 0 && now < (held.retryAt ?? held.at + LINKS_REFRESH_MS)) return;
        try {
          let fresh: LinksState;
          try {
            const data = (await conn.call("list_agent_links", {})) as AgentLinks;
            fresh = { at: now, data, error: null, notice: null };
          } catch (err) {
            const message = err instanceof Error ? err.message : "";
            if (/auto mode/i.test(message) || !UNKNOWN_TOOL.test(message)) throw err;
            isFallback = true;
            fresh = await linksFromOlderServer(conn, now);
          }
          await update(
            $,
            links,
            ifCurrent(conn, () => fresh),
          );
        } catch (err) {
          const raw = err instanceof Error ? err.message : "could not reach the wardby server";
          const tools = isFallback
            ? ["list_agents", "list_subagents", "list_repositories", "list_agent_links", "get_agent"]
            : ["list_agent_links", "get_agent"];
          const named = tools.map((t) => `mcp__${toolSpelling(conn.server)}__${t}`);
          // Auto mode gates a mod's MCP calls too; say how to allow the read-only tools the tab uses.
          if (/auto mode/i.test(raw)) {
            // Asking again changes nothing until the person allows the tools.
            const error = `auto mode refused the call. Allow ${named.slice(0, -1).join(", ")} and ${named[named.length - 1]} in /permissions, then press r.`;
            await update(
              $,
              links,
              ifCurrent(conn, (old): LinksState => ({
                ...old,
                at: now,
                error,
                failures: undefined,
                retryAt: undefined,
              })),
            );
            return;
          }
          // A server that is still starting (a local one can take seconds) fails the first call: try again
          // soon, backing off, rather than waiting LINKS_REFRESH_MS.
          const failures = ((await read($, links)).failures ?? 0) + 1;
          const delay = Math.min(LINKS_REFRESH_MS, LINKS_RETRY_MS * 2 ** (failures - 1));
          await update(
            $,
            links,
            ifCurrent(conn, (old): LinksState => ({
              ...old,
              at: now,
              error: raw,
              failures,
              retryAt: now + delay,
            })),
          );
          // Only while the pane is open (its poll timer runs): a closed pane reads nothing.
          $.clock.after(delay, () => {
            if (timer && conn.isCurrent) void refreshLinks(false);
          });
        }
      } finally {
        conn.isLinking = false;
      }
    }

    /** An older server's links: per-agent calls up to FALLBACK_MAX_AGENTS agents, else a notice. */
    async function linksFromOlderServer(conn: Connection, now: number): Promise<LinksState> {
      const list = (await conn.call("list_agents", { summary: true })) as Record<string, unknown>[];
      if (list.length > FALLBACK_MAX_AGENTS) return { at: now, data: null, error: null, notice: FLOWS_NOTICE };
      const children: Record<string, { boundName: string; agentId: string }[]> = {};
      // One agent's call failing (deleted meanwhile, no access) leaves that agent without children or
      // repositories rather than failing the tab; an auto-mode refusal still fails it, to show the hint.
      async function perAgent<T>(tool: string, agentId: string, empty: T): Promise<T> {
        try {
          return ((await conn.call(tool, { agentId })) ?? empty) as T;
        } catch (err) {
          if (/auto mode/i.test(err instanceof Error ? err.message : String(err))) throw err;
          return empty;
        }
      }
      const agentsNow = await Promise.all(
        list.map(async (row): Promise<LinkAgent> => {
          const id = String(row.id);
          const [subs, repos] = await Promise.all([
            perAgent<{ children?: { boundName: string; agentId: string }[] }>("list_subagents", id, {}),
            perAgent<{ repositories?: Record<string, unknown>[] }>("list_repositories", id, {}),
          ]);
          children[id] = (subs.children ?? []).map((c) => ({
            boundName: String(c.boundName),
            agentId: String(c.agentId),
          }));
          return {
            id,
            name: String(row.name),
            kind: String(row.kind ?? "native"),
            codingProvider: str(row.codingProvider),
            model: String(row.model ?? ""),
            budgetUsd: num(row.budgetUsd),
            access: String(row.access ?? "read"),
            budgetGroup: null,
            promptFirstLine: "",
            entry: [],
            repositories: (repos.repositories ?? []).map((l): LinkRepository => ({
              provider: String(l.provider),
              repository: String(l.repository),
              access: l.access === "write" ? "write" : "read",
              triggers: Array.isArray(l.triggers) ? l.triggers.map(String) : [],
              reviewFixMaxRounds: typeof l.reviewFixMaxRounds === "number" ? l.reviewFixMaxRounds : null,
              waitForCi: l.waitForCi === true,
              markReadyWhenPassing: l.markReadyWhenPassing === true,
            })),
            notes: [],
          };
        }),
      );
      agentsNow.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      return { at: now, data: fallbackLinks(agentsNow, children), error: null, notice: APPROXIMATE_NOTICE };
    }

    /**
     * Detail's get_agent, once per agent for the session (force: r). A reply for an agent no longer open
     * is dropped. The reply is kept as the server sent it; secrets appear in it by name only.
     */
    async function loadAgent(id: string, force = false): Promise<void> {
      const conn = connection;
      if (conn.agentLoading === id) return;
      const held = await read($, agentInfo);
      if (!force && held?.id === id) return;
      conn.agentLoading = id;
      try {
        let fresh: { value: Record<string, unknown> | null; error: string | null };
        try {
          const value = (await conn.call("get_agent", { id })) as Record<string, unknown> | null;
          fresh = { value: value && typeof value === "object" ? value : null, error: null };
        } catch (err) {
          const raw = err instanceof Error ? err.message : "get_agent failed";
          fresh = {
            value: null,
            error: /auto mode/i.test(raw)
              ? `auto mode refused the call. Allow mcp__${toolSpelling(conn.server)}__get_agent in /permissions, then press r.`
              : raw,
          };
        }
        if ((await read($, agentOpen))?.id !== id) return;
        const at = await $.clock.now();
        await update(
          $,
          agentInfo,
          ifCurrent(conn, () => ({ id, at, ...fresh })),
        );
      } finally {
        if (conn.agentLoading === id) conn.agentLoading = null;
      }
    }

    async function whileImporting(work: () => Promise<void>): Promise<void> {
      const conn = connection;
      conn.importing += 1;
      try {
        await work();
      } finally {
        conn.importing -= 1;
      }
    }

    // Called without await from the pane's handlers: a pane closed or reloaded mid-search drops it quietly.
    pane.loadAgent = (id, force) => loadAgent(id, force).catch(() => {});
    pane.openAgent = async (id, choice) => {
      await update($, agentOpen, () => ({ id, tab: choice }));
      if (choice === "detail") await pane.loadAgent(id, false);
    };
    pane.searchOlder = (text, more) => searchOlder(text, more).catch(() => {});
    pane.continueLocally = (...args) => whileImporting(() => continueLocally(...args));
    pane.cloneAndContinue = (...args) => whileImporting(() => cloneAndContinue(...args));
    // Only for suggesting where to import; the pane works without it.
    pane.cwd = await $.session.cwd().catch(() => "");
    pane.loadDetail = loadDetail;
    pane.loadFullText = loadFullText;
    pane.loadMoreSteps = (runId) => loadSteps(connection, runId, false, null, true);
    pane.refresh = refresh;
    pane.findServers = findServers;
    pane.switchServer = (name) => {
      const work = switching.then(() => switchServer(name));
      switching = work.catch(() => {});
      return work;
    };
    pane.refreshLinks = refreshLinks;
    pane.start = () => {
      timer ??= $.clock.every(TICK_MS, () => {
        void $.clock.now().then((now) => {
          if (now >= connection.nextAt) void refresh();
        });
      });
      void refresh();
    };
    await $.command.register({
      name: "wardby-runs",
      description: "Show your wardby agent runs in a pane (/wardby-runs close | clear | server [name])",
    });

    // Markdown under the sync roots syncs to Wardby documents. A failure here leaves sync off, never the pane.
    sync = null;
    resolvedDefaults.clear();
    syncTimer?.cancel();
    syncTimer = null;
    stopSync();
    stopSync = () => {};
    makeSync = null;
    const sessionId = await $.session.id().catch(() => undefined);
    // Whether a person attends this session, as Claude Code tells the session's own hooks: 1 where the desktop
    // app started it, 0 in a headless run, also one started inside such a session. Only this flag is kept.
    isAttended = await $.process.hookEnv().then(
      (env) => env.CLAUDE_CODE_SESSION_ATTENDED === "1",
      () => false,
    );
    try {
      const roots = parseSyncRoots(options.syncRoots, (problem) => $.ui.toast(rootProblemToast(problem)));
      if (roots.length > 0) {
        // Servers seen with document sets. Asked at a file's first sync, not here: a server may join after the
        // start, and a session that never writes under a root never hears of it.
        const withSets = new Set<string>();
        let isToldNoSets = false;
        /** A server's tools as listed now; none while it isn't connected yet, or when there is no list. */
        const serverTools = async (server: string): Promise<string[]> => toolsOfServer(await toolNamesOf($), server);
        // One sync per project root; its own timers are kept, so a move to another root can stop them.
        makeSync = (workspace) => {
          const timers = new Set<{ cancel: () => void }>();
          const made = createDocSync({
            // Each set's calls go to the server it is on (R5), never to the one the runs pane shows.
            call: (server, tool, args) => callOn(server, tool, args),
            // Bound one call at a time: a mod spells each $ call at its site, never passing a noun on.
            fs: {
              read: (path) => $.fs.read(path),
              stat: (path) => $.fs.stat(path),
              write: (path, text, options) => $.fs.write(path, text, options),
              list: (path) => $.fs.list(path),
            },
            store: {
              get: (key, options) => $.store.get(key, options),
              set: (key, value, options) => $.store.set(key, value, options),
              keys: () => $.store.keys(),
              delete: (key, options) => $.store.delete(key, options),
            },
            clock: {
              now: () => $.clock.now(),
              after: (ms, fn) => {
                const timer = $.clock.after(ms, () => {
                  timers.delete(timer);
                  fn();
                });
                timers.add(timer);
                return timer;
              },
            },
            workspace,
            roots,
            toast: (text) => $.ui.toast(text),
            hasSetTools: async (server) => {
              if (withSets.has(server)) return true;
              const names = await serverTools(server);
              // No tool list, or none of the server's tools yet (a connector that connects after the start):
              // whether it has sets is unknown, so no sync and no toast.
              if (names.length === 0) return false;
              if (names.includes(`mcp__${toolSpelling(server)}__add_to_set`)) {
                withSets.add(server);
                return true;
              }
              if (!isToldNoSets) $.ui.toast(NO_SET_TOOLS_TOAST);
              isToldNoSets = true;
              return false;
            },
            isServerUp: async (server) => withSets.has(server) || (await serverTools(server)).length > 0,
            // This folder's server, as the runs pane has it: /wardby-sync on offers it first (R6, R13).
            folderServer: async () => connection.server,
            // How a set's server is named, and the other Wardby servers (R10); nothing while none is connected yet.
            describeServer: async (server) => {
              const listed = compatibleServers(await toolNamesOf($));
              if (listed.length === 0) return null;
              const labels = await namesOf($, [server, ...listed]);
              const others = listed.filter((s) => s !== toolSpelling(server));
              return { name: serverLabel(server, labels), hint: otherServersHint(others, labels) };
            },
            // The lease's owner. Without an id this session still holds its lease under a name of its own.
            session: sessionId ?? `session-${Math.random().toString(36).slice(2)}`,
            // Only a session a person works in leads; a headless run hands its changes over (TDD D9). That is a
            // session something draws, asked at every lease step since surfaces attach and detach, or one Claude
            // Code marks as attended: the desktop app draws a session only once a mod asks it to.
            canLead: () => canAsk($, isAttended),
            defaults: defaultsOf,
            optionNames,
            // A new set's name and issue: one small-model call over its files. Any failure (the model didn't answer,
            // was cut short, timed out, or its reply isn't JSON) reads as no suggestion; nothing of the reply is kept.
            suggestSet: async (files) => {
              try {
                const reply = await $.model.complete({
                  model: "haiku",
                  prompt: suggestPrompt(files),
                  schema: SUGGEST_SCHEMA,
                  maxTokens: 150,
                  timeoutMs: 15_000,
                });
                if (!reply.isAnswered) return null;
                try {
                  return JSON.parse(reply.text) as unknown;
                } catch {
                  return null;
                }
              } catch {
                return null;
              }
            },
          });
          return {
            sync: made,
            stop: () => {
              for (const timer of timers) timer.cancel();
              timers.clear();
            },
          };
        };
        syncRoot = await $.session.root();
        const made = makeSync(syncRoot);
        sync = made.sync;
        stopSync = made.stop;
        // One session per workspace syncs: this one, if it takes the lease, sweeps in the background what
        // changed while no session was open, asking Wardby too. The tick renews the lease, takes it when it is
        // free, and as the leader syncs what other sessions handed over.
        await made.sync.start().catch(() => {});
        // Every second a leader looks for what followers handed over; every fifth time it is the full tick. Each
        // step reads the root first, so a session the host moved leads at its new root.
        let polls = 0;
        syncTimer = $.clock.every(SYNC_POLL_MS, () => {
          polls += 1;
          const isTick = polls % (SYNC_TICK_MS / SYNC_POLL_MS) === 0;
          void syncNow(() => $.session.root())
            .then((current) => (isTick ? current?.tick() : current?.poll()))
            .catch(() => {});
        });
      }
    } catch {
      sync = null;
      makeSync = null;
    }
    await $.command.register({
      name: "wardby-sync",
      description:
        "Turn Markdown sync to Wardby on or off for this workspace, show its status, or change a set's name and issue",
      argumentHint: "on | off | status | settings",
    });
    // The engine refuses a plugin tool when an MCP server has the plugin's name: said once for both tools.
    let isToldClash = false;
    const toldMissing = (error: unknown, what: string, instead: string) => {
      // Without this the tool just never shows up and nothing says why.
      const reason = error instanceof Error ? error.message : "the engine refused it";
      if (isNameClash(reason) && isToldClash) return null;
      isToldClash ||= isNameClash(reason);
      $.ui.toast(toolMissingToast(reason, what, instead));
      return null;
    };
    // Claude proposes a change with this tool; the person's answer to the question it opens is the confirmation.
    settingsTool = null;
    if (sync) {
      settingsTool = await $.tool
        .register({
          name: "wardby_sync_settings",
          description: SETTINGS_TOOL_DESCRIPTION,
          inputSchema: {
            type: "object",
            properties: {
              path: { type: "string", description: "A synced file or folder: picks its set" },
              set: { type: "string", description: "The new set name" },
              issue: { type: "string", description: 'A Jira key or GitHub issue ref, or "none"' },
              owner: { type: "string", description: 'The new owner of the set: "me" or a team\'s name' },
              writerAgent: { type: "string", description: 'The set\'s writer agent by name, or "none"' },
            },
          },
          isDeferred: true,
        })
        .then(
          (registered) => registered.tool,
          (error: unknown) => toldMissing(error, "change Markdown sync settings", "/wardby-sync settings still works."),
        );
    }
    // Claude proposes this folder's server with this tool, sync on or off; the person picks in its question (R13).
    serverTool = await $.tool
      .register({
        name: "wardby_choose_server",
        description: SERVER_TOOL_DESCRIPTION,
        inputSchema: {
          type: "object",
          properties: {
            server: {
              type: "string",
              description: "The MCP server you suggest, as /mcp names it or by a Claude Desktop connector's id",
            },
            labels: {
              type: "object",
              additionalProperties: { type: "string" },
              description: "The names you know servers by, keyed by MCP server name (a connector's display name)",
            },
          },
        },
        isDeferred: true,
      })
      .then(
        (registered) => registered.tool,
        (error: unknown) => toldMissing(error, "choose the Wardby server", "Pick it with /wardby-runs server."),
      );

    return next(e);
  });

  /** What wardby_sync_settings tells Claude of what came of its proposal. */
  function settingsToolAnswer(result: SettingsResult): string {
    switch (result.kind) {
      case "changed":
        return result.what;
      case "refused":
        return result.what;
      case "unread":
        return settingsToolUnreadText(result.answer);
      case "off":
        return SYNC_SETTINGS_OFF_TEXT;
      case "nothing":
        return SYNC_SETTINGS_NOTHING_TEXT;
      case "failed":
        return syncSettingsFailedText(result.code);
      // Esc, or No: the person kept the settings.
      default:
        return SETTINGS_TOOL_KEPT_TEXT;
    }
  }

  /** The tool's result with the sync's lines (and any waiting notices) added to its context; a deny unchanged. */
  function withContext<R extends ToolCallResult>(result: R, lines: readonly string[]): R {
    if (result.deny !== undefined) return result;
    // A notice the hook made can be waiting among the notices too: each goes out once.
    const all = [...new Set([...lines, ...(sync?.takeNotices() ?? [])])];
    return all.length > 0 ? { ...result, context: [...(result.context ?? []), ...all] } : result;
  }

  // Claude's writes of a file under a sync root publish it to its Wardby document, after the write. A sync
  // failure never fails the call: it becomes a line of context, and the tool's own result stands.
  async function afterWrite<R extends ToolCallResult>(
    place: { cwd: () => Promise<string>; root: () => Promise<string> },
    path: string,
    result: R,
  ): Promise<R> {
    try {
      const current = await syncNow(place.root);
      const lines =
        current && result.deny === undefined && !result.isError && path !== ""
          ? await current.afterWrite(resolvePath(await place.cwd(), path))
          : [];
      return withContext(result, lines);
    } catch {
      return result;
    }
  }
  on("tool.call", { tool: "Write" }, async ($, e, next) =>
    afterWrite({ cwd: () => $.session.cwd(), root: () => $.session.root() }, e.file_path, await next(e)),
  );
  on("tool.call", { tool: "Edit" }, async ($, e, next) =>
    afterWrite({ cwd: () => $.session.cwd(), root: () => $.session.root() }, e.file_path, await next(e)),
  );
  on("tool.call", { tool: "NotebookEdit" }, async ($, e, next) =>
    afterWrite({ cwd: () => $.session.cwd(), root: () => $.session.root() }, e.notebook_path, await next(e)),
  );
  // Before Claude reads a synced file, Wardby's newer version is written into it (Wardby leads), or Claude
  // hears of a conflict. A sync failure never stops the Read: the file is read as it stands.
  on("tool.call", { tool: "Read" }, async ($, e, next) => {
    let lines: string[] = [];
    try {
      const current = await syncNow(() => $.session.root());
      if (current && e.file_path !== "") {
        lines = await current.beforeRead(resolvePath(await $.session.cwd(), e.file_path));
      }
    } catch {
      lines = [];
    }
    return withContext(await next(e), lines);
  });

  // Any Bash command may change files under the roots (cp, git checkout, scripts): after it, what changed syncs.
  // Unchanged files are skipped by size and time, so a command that touches nothing costs listings only. The
  // roots are listed just before it too: Markdown the command wrote starts its task folder (TDD D17), or is this
  // session's in a by-session root (D11).
  on("tool.call", { tool: "Bash" }, async ($, e, next) => {
    const current = await syncNow(() => $.session.root()).catch(() => sync);
    const before = current ? await current.beforeBash().catch(() => undefined) : undefined;
    const result = await next(e);
    try {
      return withContext(result, current && result.deny === undefined ? await current.afterBash(before) : []);
    } catch {
      return result;
    }
  });
  // At the end of a turn, saves still waiting for their batch publish; their lines come with a later tool call.
  on("turn.complete", async ($, e, next) => {
    void sync?.flush().catch(() => {});
    return next(e);
  });
  // At the end, the session lets go of its leases, so another session takes over on its next tick. A /clear goes
  // on in the same process, which keeps syncing.
  on("session.end", async ($, e, next) => {
    if (e.reason !== "clear") {
      syncTimer?.cancel();
      syncTimer = null;
      await moving?.catch(() => {});
      await sync?.release().catch(() => {});
    }
    return next(e);
  });
  // The tools Claude proposes with: their own question is the confirmation, so no permission prompt first.
  on("tool.check", async ($, e, next) =>
    (settingsTool !== null && e.tool === settingsTool) || (serverTool !== null && e.tool === serverTool)
      ? { decision: "allow" }
      : next(e),
  );

  on("tool.run", async ($, e, next) => {
    if (serverTool !== null && e.tool === serverTool) {
      // Nobody to ask (a headless run): an error for Claude, and no question.
      if (!(await canAsk($, isAttended))) return { deny: SERVER_TOOL_NOBODY_TEXT };
      // The folder's server now; a pick is saved as the folder's choice, as the pane's s does (R13).
      const { result, names } = await chooseServer($, e, connection.server, (server) => pane.switchServer(server));
      const answer = serverToolAnswer(result, names);
      return { result: answer, content: [{ type: "text", text: answer }] };
    }
    if (settingsTool === null || e.tool !== settingsTool) return next(e);
    const sync = await syncNow(() => $.session.root()).catch(() => null);
    // Nobody to ask (a headless run): an error for Claude, and no question.
    if (!sync || !(await canAsk($, isAttended))) return { deny: SETTINGS_TOOL_NOBODY_TEXT };
    const result = await createSetup({
      ask: (question, options) => $.ui.ask(question, options),
      store: {
        get: (key, options) => $.store.get(key, options),
        set: (key, value, options) => $.store.set(key, value, options),
      },
      sync,
      // The lists of the workspace's server, or of the server the set in question is on.
      remote: remoteOf(async (tool, args) => callOn((await sync?.server())?.server ?? configured, tool, args)),
      remoteOn: (server) => remoteOf((tool, args) => callOn(server, tool, args)),
    }).settings(e);
    const answer = settingsToolAnswer(result);
    const context = result.kind === "changed" ? [...result.lines, ...sync.takeNotices()] : [];
    return { result: answer, content: [{ type: "text", text: answer }], ...(context.length > 0 ? { context } : {}) };
  });
  // /wardby-sync on turns the workspace's sync on and syncs; status lists the sets and
  // files; off turns it off; anything else shows how to use it and changes nothing (TDD D19). What was typed is never shown back.
  on("command.run", { command: "wardby-sync" }, async ($, e) => {
    const sync = await syncNow(() => $.session.root()).catch(() => null);
    if (!sync) return { text: "Markdown sync is off: the syncRoots setting is empty, or the session hasn't started." };
    const asked = parseSyncArgs(e.args ?? "");
    if (asked === "usage") return { text: syncUsage(await sync.isOn()) };
    if (asked === "off") {
      return { text: (await sync.turnOff()) ? SYNC_OFF_TEXT : SYNC_NOT_OFF_TEXT };
    }
    // Status hands Claude the sync's waiting notices, conflicts included: the command makes no tool call to carry them.
    if (asked === "status") {
      const { text, lines } = await sync.status();
      return { text, ...(lines.length > 0 ? { context: lines } : {}) };
    }
    if (asked === "settings") {
      if (!(await sync.isOn())) return { text: SYNC_SETTINGS_OFF_TEXT };
      const result = await createSetup({
        ask: (question, options) => $.ui.ask(question, options),
        store: {
          get: (key, options) => $.store.get(key, options),
          set: (key, value, options) => $.store.set(key, value, options),
        },
        sync,
        // The lists of the workspace's server, or of the server the set in question is on.
        remote: remoteOf(async (tool, args) => callOn((await sync?.server())?.server ?? configured, tool, args)),
        remoteOn: (server) => remoteOf((tool, args) => callOn(server, tool, args)),
      }).settings();
      if (result.kind === "changed") {
        const context = [...result.lines, ...sync.takeNotices()];
        return { text: result.what, ...(context.length > 0 ? { context } : {}) };
      }
      if (result.kind === "off") return { text: SYNC_SETTINGS_OFF_TEXT };
      if (result.kind === "refused") return { text: `${result.what} ${SYNC_SETTINGS_KEPT_TEXT}` };
      if (result.kind === "nothing") return { text: SYNC_SETTINGS_NOTHING_TEXT };
      if (result.kind === "dismissed") return { text: SYNC_SETTINGS_DISMISSED_TEXT };
      if (result.kind === "failed") return { text: syncSettingsFailedText(result.code) };
      return { text: SYNC_SETTINGS_KEPT_TEXT };
    }
    // Sync is on *to* a server (R6): when several are connected and the workspace records none yet, the person picks
    // one, the default first. Then sync turns on, syncs, and says which defaults new sets get.
    // The tool list is read again first: a server connected after the start (wardby-mcp, say) becomes the folder's
    // fallback even while the pane is closed, as the pane's own look would make it.
    await pane.findServers().catch(() => []);
    const now = await sync.server();
    let chosen: string | undefined;
    if (!now.isRecorded) {
      const picked = await askSyncServer($, now.server);
      if (picked.kind !== "picked") return { text: SYNC_SERVER_NOT_CHOSEN_TEXT };
      chosen = picked.server;
    }
    const lines = await sync.turnOn(chosen);
    if (!(await sync.isOn())) return { text: SYNC_NOT_ON_TEXT };
    const server = (await sync.server()).server;
    // Wardby couldn't be asked: the options as typed.
    const defaults = await defaultsOf(server).catch(() => null);
    const names = optionNames();
    const context = [...lines, ...sync.takeNotices()];
    const labels = await namesOf($, [server]);
    return {
      text: syncOnText({
        owner: defaults ? (defaults.owner?.name ?? "you") : names.owner.trim() || "you",
        writerAgent: defaults ? (defaults.writerAgent?.name ?? null) : names.writerAgent.trim() || null,
        problems: defaults?.problems ?? [],
        server: serverLabel(server, labels),
      }),
      ...(context.length > 0 ? { context } : {}),
    };
  });

  // Set in session.start, where the MCP call is bound; the pane's buttons reach it here.
  const pane: {
    loadDetail: (runId: string) => Promise<void>;
    loadFullText: (runId: string) => Promise<RunDetail | null>;
    loadMoreSteps: (runId: string) => Promise<void>;
    refresh: () => Promise<void>;
    findServers: () => Promise<string[]>;
    switchServer: (name: string) => Promise<{ ok: boolean; text: string }>;
    refreshLinks: (force?: boolean) => Promise<void>;
    loadAgent: (id: string, force?: boolean) => Promise<void>;
    openAgent: (id: string, tab: "detail" | "flow") => Promise<void>;
    searchOlder: (text: string, more: boolean) => Promise<void>;
    start: () => void;
    continueLocally: (runId: string, dir: string, repo: ResumeRepo) => Promise<void>;
    cloneAndContinue: (runId: string, dir: string, repo: ResumeRepo) => Promise<void>;
    cwd: string;
  } = {
    loadDetail: async () => {},
    loadFullText: async () => null,
    loadMoreSteps: async () => {},
    refresh: async () => {},
    findServers: async () => [],
    switchServer: async () => ({ ok: false, text: "The session has not started." }),
    refreshLinks: async () => {},
    loadAgent: async () => {},
    openAgent: async () => {},
    searchOlder: async () => {},
    start: () => {},
    continueLocally: async () => {},
    cloneAndContinue: async () => {},
    cwd: "",
  };

  /**
   * What `wardby resume` said to remove later ("To remove the import later: delete <session> and run git
   * worktree remove <worktree>."), or null when it printed no such line.
   */
  function cleanupOf(stderr: string): { session: string; worktree: string | null } | null {
    const match = /^To remove the import later: delete (.+?)(?: and run git worktree remove (.+))?\.$/m.exec(stderr);
    if (!match || !match[1].startsWith("/") || (match[2] !== undefined && !match[2].startsWith("/"))) return null;
    return { session: match[1], worktree: match[2] ?? null };
  }

  /** POSIX shell quoting, as `wardby resume` prints its command, so a pasted line names the same path. */
  function shellQuote(arg: string): string {
    return /^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
  }

  /**
   * The commands that remove an import once the person is done with it: the worktree, then the session.
   * `git -C <clone>`, as git finds the worktree only from inside its repository, and a terminal may be anywhere.
   */
  function cleanupCommands(clone: string, cleanup: { session: string; worktree: string | null }): string {
    return [
      ...(cleanup.worktree ? [`git -C ${shellQuote(clone)} worktree remove ${shellQuote(cleanup.worktree)}`] : []),
      `rm -r ${shellQuote(cleanup.session)}`,
    ].join("\n");
  }

  /** The folder that holds `path`, or "" at the top. */
  function parentOf(path: string): string {
    return path.replace(/\/+$/, "").replace(/\/[^/]*$/, "");
  }

  /** Where the pane suggests importing: a local: repository's own path, else a sibling of this session's folder. */
  function suggestedDir(repository: string | null): string {
    if (!repository) return pane.cwd;
    if (repository.startsWith("local:")) return repository.slice("local:".length);
    const name = repository.split("/").pop() ?? repository;
    const parent = pane.cwd.replace(/\/[^/]*\/?$/, "");
    return parent ? `${parent}/${name}` : name;
  }

  on("command.run", { command: "wardby-runs" }, async ($, e) => {
    if ((e.args ?? "").trim() === "clear") {
      await update($, filter, (): Filter => ({ status: "all", text: "" }));
      await pane.searchOlder("", false);
      return { text: "wardby runs filter cleared." };
    }
    const [verb, ...rest] = (e.args ?? "").trim().split(/\s+/);
    if (verb === "server") {
      const name = rest.join(" ");
      if (name) return { text: (await pane.switchServer(name)).text };
      const found = await pane.findServers();
      // By the name Claude gave each server, beside its short id (R8), and its full id when that differs (R16).
      const labels = new Map(Object.entries(await read($, serverNames)));
      const line = (s: string) => {
        const shown = serverLabel(s, labels);
        return `${shown}${shown === s ? "" : `  ${s}`}${s === connection.server ? " (current)" : ""}`;
      };
      const offer = defaultCommandLine(connection.server);
      return {
        text: [
          ...found.map((s) => (s === connection.server ? `* ${line(s)}` : `  ${line(s)}`)),
          ...(offer ? ["", `This folder uses ${serverLabel(connection.server, labels)}. ${offer}`] : []),
        ].join("\n"),
      };
    }
    if ((e.args ?? "").trim() === "close") {
      await $.ui.close({ id: PANE });
      return { text: "wardby runs pane closed." };
    }
    // An engine that refuses the pane's tree would open an empty pane: say what to update instead.
    const old = await engineTooOld($);
    if (old) {
      return {
        text: `The wardby runs pane needs Claude Code ${MIN_CLAUDE_CODE} or later; this is ${old}. Run \`claude update\`, restart Claude Code, then run /wardby-runs again.`,
      };
    }
    // Beside the transcript in a fullscreen terminal (the dock); above the prompt otherwise.
    await $.ui.open({ id: PANE, title: "wardby runs", focus: true, closeOnEscape: true, columns: 56 });
    pane.start();
    void pane.findServers();
    // A filter kept while the pane was closed: its older runs may be another server's, or not read yet.
    const kept = (await read($, filter)).text;
    if ((await read($, tab)) === "runs" && (await read($, older)).text !== kept.trim()) {
      void pane.searchOlder(kept, false);
    }

    return { text: "wardby runs pane opened. Escape, x or /wardby-runs close closes it." };
  });

  on("ui.close", async ($, e, next) => {
    if (e.id === PANE) {
      timer?.cancel();
      timer = null;
      $.ui.status(undefined);
    }
    return next(e);
  });

  on("ui.render", { component: "Pane", requestId: PANE }, async ($, e) => {
    const elements = $.ui.resolve(e);
    const { Box, Text, Button, Link, Markdown } = elements;
    // The strips' dots are SVG, drawn only where the surface has it (the desktop).
    const Svg = "Svg" in elements ? elements.Svg : null;
    // A text box only where the surface has one (terminal and desktop); elsewhere the status buttons alone.
    const Input = "Input" in elements ? elements.Input : null;
    // A reload drops the timer but keeps the pane open: a drawn pane polls.
    if (!timer) pane.start();
    const now = await $.clock.now();
    const status = await read($, poll);
    const openId = await read($, selected);
    const rows = await read($, runs);
    const width = Math.max(24, (e.props.bodyColumns ?? 40) - 2);
    const isDesktop = e.surface === "desktop";
    const currentTab = await read($, tab);
    const linksState = await read($, links);
    // The Agents tab reads its data when first shown and again once it is LINKS_REFRESH_MS old.
    if (currentTab === "agents") void pane.refreshLinks(false);
    const selectTab = (choice: "runs" | "agents") => {
      void update($, tab, () => choice);
      if (choice === "agents") void pane.refreshLinks(false);
      // Typing on the Agents tab searches no runs; back on Runs, search for the filter's text if it changed.
      if (choice === "runs")
        void (async () => {
          const text = (await read($, filter)).text;
          if ((await read($, older)).text !== text.trim()) await pane.searchOlder(text, false);
        })();
    };
    // Runs | Agents: hotkeys 1 and 2 beside Refresh in the terminal; on the desktop a button bar, the
    // tab in force the primary button.
    const tabButtons = (["runs", "agents"] as const).map((t) =>
      isDesktop ? (
        <Button
          key={`tab-${t}`}
          label={t === "runs" ? "Runs" : "Agents"}
          variant={currentTab === t ? "primary" : "secondary"}
          onPress={() => selectTab(t)}
        />
      ) : (
        <Button key={`tab-${t}`} hotkey={t === "runs" ? "1" : "2"} onPress={() => selectTab(t)}>
          {currentTab === t ? (
            <Text bold>[{t === "runs" ? "Runs" : "Agents"}]</Text>
          ) : (
            <Text dimColor>{t === "runs" ? "Runs" : "Agents"}</Text>
          )}
        </Button>
      ),
    );
    const tabBar = isDesktop ? (
      <Box key="tab-bar" gap={1} alignItems="center">
        {tabButtons}
      </Box>
    ) : null;
    const updatedAt = currentTab === "agents" ? linksState.at : status.at;
    /**
     * A status pill: on the desktop a word on a soft tint of its colour; on the terminal, which paints no
     * tint, the word in its colour, after `mark` when given ("● running") or in brackets ("[ready]").
     */
    const pill = (label: string, tone: Tone, mark?: string) =>
      isDesktop ? (
        <Text backgroundColor={TONES[tone].bg} color={TONES[tone].fg}>
          {` ${label || mark || ""} `}
        </Text>
      ) : (
        <Text color={TONES[tone].fg}>{mark ? (label ? `${mark} ${label}` : mark) : `[${label}]`}</Text>
      );

    /**
     * A desktop card: a soft panel with no border, so its colour bar sits flush on the top edge (a border's
     * inset would leave a row of space above it); the content has its own padding below the bar.
     */
    const panelCard = (key: string, colour: string, alt: string, children: unknown) => (
      <Box key={key} flexDirection="column" backgroundColor={CARD_BG}>
        {Svg && (
          <Box key={`${key}-bar`} paddingX={1}>
            <Svg source={cardBarSvg(colour)} alt={alt} height={3} />
          </Box>
        )}
        <Box key={`${key}-body`} flexDirection="column" paddingX={1} paddingTop="sm" paddingBottom="sm">
          {children as never}
        </Box>
      </Box>
    );
    /**
     * Copies text the pane already holds (as the server sent it, already redacted) and says how it went.
     * Never adds a field: each caller copies exactly what it was given.
     */
    const copyText = (text: string) => (press: { surface: UiCopyArgs["surface"] }) =>
      void $.ui
        .copy({ text, surface: press.surface })
        .then((result) => $.ui.toast(result.isCopied ? "Copied" : "Couldn't copy"))
        .catch(() => $.ui.toast("Couldn't copy"));
    const opened = await read($, agentOpen);

    // Which server the pane is on, once there is more than one: a button each on the desktop, s for the next
    // in the terminal.
    const known = await read($, servers);
    const current = (await read($, serverInUse)) ?? connection.server;
    const labels = new Map(Object.entries(await read($, serverNames)));
    // The server in use isn't listed while others are (R10): the error says which, and how to choose.
    const listed = await read($, serversListed);
    const missingHint = listed.includes(toolSpelling(current))
      ? null
      : otherServersHint(
          listed.filter((name) => name !== toolSpelling(current)),
          labels,
          isDesktop ? ", or pick one under Server" : ", or press s",
        );
    const toServer = (name: string) =>
      void pane.switchServer(name).then((result) => {
        if (!result.ok) $.ui.toast(result.text);
      });
    const serverRow =
      known.length < 2 ? null : isDesktop ? (
        <Box key="server-bar" gap={1} alignItems="center" flexWrap="wrap">
          <Text dimColor>Server:</Text>
          {known.map((name) => (
            <Button
              key={`server-${name}`}
              label={serverLabel(name, labels)}
              variant={name === current ? "primary" : "secondary"}
              onPress={() => toServer(name)}
            />
          ))}
        </Box>
      ) : (
        <Button
          key="server-next"
          hotkey="s"
          onPress={() => toServer(known[(known.indexOf(current) + 1) % known.length])}
        >
          <Text wrap="wrap">
            <Text dimColor>Server: </Text>
            {known.map((name, i) => (
              <Text key={`name-${name}`} bold={name === current} dimColor={name !== current}>
                {`${i > 0 ? " " : ""}${name === current ? `[${serverLabel(name, labels)}]` : serverLabel(name, labels)}`}
              </Text>
            ))}
          </Text>
        </Button>
      );

    const header = (
      <Box flexDirection="column">
        <Box gap={1}>
          <Button
            key="refresh"
            label="Refresh"
            {...(e.surface === "desktop" ? {} : { hotkey: "r" })}
            onPress={() => {
              void pane.findServers();
              if (currentTab !== "agents") return void pane.refresh();
              void pane.refreshLinks(true);
              // An agent open on Detail reads get_agent again too.
              if (opened?.tab === "detail") void pane.loadAgent(opened.id, true);
            }}
          />
          {!isDesktop && tabButtons}
          {/* The desktop pane has its own close control. */}
          {e.surface !== "desktop" && (
            <Button key="close" label="Close" hotkey="x" onPress={() => void $.ui.close({ id: PANE })} />
          )}
          <Text dimColor wrap="truncate-end">
            {updatedAt ? `Updated ${ago(new Date(updatedAt).toISOString(), now)} ago` : "Loading…"}
          </Text>
        </Box>
        {serverRow}
        {currentTab === "runs" && status.error && <Text color={FAILED_COLOR}>wardby: {status.error}</Text>}
        {currentTab === "runs" && status.error && missingHint && (
          <Text key="server-hint" wrap="wrap">
            {missingHint}
          </Text>
        )}
        {currentTab === "runs" && status.limited && (
          <Box key="limited-notice">
            <Text color={WARN_COLOR} wrap="wrap">
              {LIMITED_NOTICE}
            </Text>
          </Box>
        )}
      </Box>
    );

    const f = await read($, filter);
    /** The filter's text box and its Clear button, shared by both tabs: one filter for the whole pane. */
    const filterBox = (placeholder: string, isFiltered: boolean) => (
      <Box gap={1}>
        {Input && (
          <Input
            key="filter-text"
            placeholder={placeholder}
            value={f.text}
            onInput={(value: string) => {
              void update($, filter, (old): Filter => ({ ...old, text: value }));
              // The Agents tab filters what it holds; the runs search waits until Runs is shown.
              if (currentTab === "runs") void pane.searchOlder(value, false);
            }}
            onSubmit={(value: string) => {
              void update($, filter, (old): Filter => ({ ...old, text: value }));
              if (currentTab === "runs") void pane.searchOlder(value, false);
            }}
          />
        )}
        {isFiltered && (
          <Button
            key="clear-filter"
            label={isDesktop ? "Clear" : "Clear (l)"}
            {...(isDesktop ? {} : { hotkey: "l" })}
            onPress={() => {
              void update($, filter, (): Filter => ({ status: "all", text: "" }));
              void pane.searchOlder("", false);
            }}
          />
        )}
      </Box>
    );

    if (currentTab === "agents") {
      const data = linksState.data;
      const toggles = await read($, flowOpen);
      // The filter's text: an agent shows when its name, model or a repository holds it.
      const text = f.text.trim().toLowerCase();
      const notices = (
        <>
          {linksState.error &&
            ((linksState.failures ?? 0) > 0 && (linksState.failures ?? 0) <= LINKS_QUIET_FAILURES ? (
              <Text dimColor wrap="wrap">
                Waiting for the wardby server; trying again shortly ({linksState.error})
              </Text>
            ) : (
              <Text color={FAILED_COLOR} wrap="wrap">
                wardby: {linksState.error}
              </Text>
            ))}
          {linksState.notice && (
            <Box key="links-notice">
              <Text color={WARN_COLOR} wrap="wrap">
                {linksState.notice}
              </Text>
            </Box>
          )}
        </>
      );
      const openOn = (id: string, choice: "detail" | "flow") => void pane.openAgent(id, choice);
      const flowOf = (all: AgentLinks, id: string): LinkFlow | null =>
        all.flows.find((flow) => flow.agentIds.includes(id) || flow.related.includes(id)) ?? null;

      /**
       * An open agent's header: the breadcrumb (its Agents goes back to the list), the agent's name, and
       * its Detail and Flow tabs (Flow only for an agent in a flow). Detail and Flow draw their bodies below.
       */
      const agentScreenHeader = (
        all: AgentLinks,
        agent: LinkAgent,
        current: "detail" | "flow",
        config: Record<string, unknown> | null,
      ) => {
        const flow = flowOf(all, agent.id);
        const choices = flow ? (["detail", "flow"] as const) : (["detail"] as const);
        const tabLabel = (choice: "detail" | "flow") => (choice === "detail" ? "Detail" : "Flow");
        return (
          <Box key="agent-header" flexDirection="column">
            <Box>
              <Button
                key="crumb-agents"
                {...(isDesktop ? {} : { hotkey: "b" })}
                onPress={() => void update($, agentOpen, () => null)}
              >
                <Text dimColor>{`Agents › ${flow ? flow.name : "Unlinked"} › ${agent.name}`}</Text>
              </Button>
            </Box>
            <Box gap={1} alignItems="center">
              {isDesktop ? <Text weight="semibold">{agent.name}</Text> : <Text bold>{agent.name}</Text>}
              {pill(agentKind(agent), "grey")}
              <Text dimColor>{`you: ${agent.access}`}</Text>
            </Box>
            <Box gap={1} alignItems="center">
              {/* The agent's runs: the Runs tab, filtered to its name. */}
              <Button
                key="agent-runs"
                label="Runs →"
                {...(isDesktop ? {} : { hotkey: "n" })}
                onPress={() => {
                  void update($, filter, (old): Filter => ({ ...old, text: agent.name }));
                  void pane.searchOlder(agent.name, false);
                  void update($, tab, () => "runs" as const);
                }}
              />
              {/* get_agent's reply as the server sent it, system prompt included; secrets in it are names only. */}
              {config && (
                <Button
                  key="copy-config"
                  label="Copy config"
                  {...(isDesktop ? { dimColor: true } : { hotkey: "c" })}
                  onPress={copyText(JSON.stringify(config, null, 2))}
                />
              )}
            </Box>
            <Box gap={1} alignItems="center">
              {choices.map((choice) =>
                isDesktop ? (
                  <Button
                    key={`agent-tab-${choice}`}
                    label={tabLabel(choice)}
                    variant={current === choice ? "primary" : "secondary"}
                    onPress={() => openOn(agent.id, choice)}
                  />
                ) : (
                  <Button
                    key={`agent-tab-${choice}`}
                    hotkey={choice === "detail" ? "d" : "f"}
                    onPress={() => openOn(agent.id, choice)}
                  >
                    {current === choice ? (
                      <Text bold>[{tabLabel(choice)}]</Text>
                    ) : (
                      <Text dimColor>{tabLabel(choice)}</Text>
                    )}
                  </Button>
                ),
              )}
            </Box>
          </Box>
        );
      };

      /**
       * The Detail tab: get_agent's prompt, how the agent starts, its model and budget, what is attached
       * (secrets by name only), and its last runs from the pane's window. Cards on the desktop, labelled
       * blocks in the terminal.
       */
      const agentDetail = (
        all: AgentLinks,
        agent: LinkAgent,
        info: { value: Record<string, unknown> | null; error: string | null } | null,
        showAll: boolean,
      ) => {
        if (!info) return <Text dimColor>Loading…</Text>;
        if (info.error || !info.value) {
          return (
            <Box key="agent-error">
              <Text color={FAILED_COLOR} wrap="wrap">
                {`wardby: ${info.error ?? "get_agent returned nothing"}`}
              </Text>
            </Box>
          );
        }
        const config = agentConfig(info.value);
        const section = (key: AgentSection, children: unknown, copy?: string) => {
          const { colour, title } = AGENT_SECTIONS[key];
          if (isDesktop) {
            const head =
              copy !== undefined ? (
                <Box key={`agent-${key}-head`} alignItems="center">
                  <Text weight="semibold" size="footnote">
                    {title}
                  </Text>
                  <Box flexGrow={1} />
                  <Button key={`copy-${key}`} label="Copy" dimColor onPress={copyText(copy)} />
                </Box>
              ) : (
                <Box key={`agent-${key}-head`}>
                  <Text weight="semibold" size="footnote">
                    {title}
                  </Text>
                </Box>
              );
            return panelCard(`agent-${key}`, colour, `${title} card`, [head, children]);
          }
          return (
            <Box key={`agent-${key}`} flexDirection="column">
              <Text bold>{title.toUpperCase()}</Text>
              {children as never}
            </Box>
          );
        };
        const inner = Math.max(20, width - 4);
        const cut = showAll
          ? { text: config.systemPrompt, more: 0 }
          : collapse(config.systemPrompt, inner, PROMPT_ROWS);
        const prompt = (
          <Box key="agent-prompt-text" flexDirection="column">
            <Text wrap="wrap">{cut.text || "(no system prompt)"}</Text>
            {(cut.more > 0 || showAll) && (
              <Button
                key="prompt-all"
                label={showAll ? "Show less" : `Show all (${cut.more} more ${cut.more === 1 ? "line" : "lines"})`}
                {...(isDesktop ? { dimColor: true } : { hotkey: "m" })}
                onPress={() => void update($, promptOpen, () => (showAll ? null : agent.id))}
              />
            )}
          </Box>
        );
        const chips = runsWhen(agent, all);
        const when = (
          <Box key="agent-when-chips" gap={1} flexWrap="wrap">
            {chips.length === 0 ? (
              <Text dimColor>Nothing starts it but a lead or a person.</Text>
            ) : (
              chips.map((chip) => (
                <Box key={`when-${chip}`}>{pill(chip, chip === "waits for CI" ? "amber" : "blue")}</Box>
              ))
            )}
          </Box>
        );
        const budget = config.budgetUsd ?? agent.budgetUsd;
        const typical = agentTypical(rows, agent.id);
        const budgetLine =
          `${usd(budget)} per run` +
          (config.overrunPercent > 0 ? ` · +${config.overrunPercent}% overrun` : "") +
          (agent.budgetGroup ? ` · group "${agent.budgetGroup.name}"` : "");
        const money = (
          <Box key="agent-budget-lines" flexDirection="column">
            <Text>{shortModel(config.model ?? agent.model)}</Text>
            <Text>{budgetLine}</Text>
            {typical.n > 0 && (
              <Text dimColor>{`Typical: ${usd(typical.median)} median · ${typical.ok} of ${typical.n} succeeded`}</Text>
            )}
          </Box>
        );
        const attached = [
          ...config.mcpServers.map((name) => `MCP: ${name}`),
          ...config.tools.map((name) => `tool: ${name}`),
          // A tool's allowedSecrets, so a section with only these still lists them.
          ...config.secrets.map((name) => `tool secret: ${name} (name only)`),
          ...(config.claudeCode
            ? [
                `repo skills: ${config.claudeCode.repoSkills ? "on" : "off"}`,
                `sessionResume: ${config.claudeCode.sessionResume ? "on" : "off"}`,
              ]
            : []),
        ];
        const tools = (
          <Box key="agent-tools-lines" flexDirection="column">
            {attached.length === 0 ? (
              <Text dimColor>No tools or connections attached.</Text>
            ) : (
              attached.map((line) => (
                <Box key={`attached-${line}`}>
                  <Text wrap="truncate-end">{line}</Text>
                </Box>
              ))
            )}
          </Box>
        );
        const own = rows
          .filter((row) => row.agentId === agent.id)
          .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
          .slice(0, AGENT_LAST_RUNS);
        const last = (
          <Box key="agent-last-rows" flexDirection="column">
            {own.length === 0 ? (
              <Text dimColor>No runs in the pane's window.</Text>
            ) : (
              own.map((row) => (
                <Box key={`agent-last-${row.id}`} gap={1}>
                  <Button
                    key={`agent-run-${row.id}`}
                    onPress={() => {
                      void update($, tab, () => "runs" as const);
                      void update($, selected, () => row.id);
                      void pane.loadDetail(row.id);
                    }}
                  >
                    {pill(row.status, statusTone(row.status), "●")}
                  </Button>
                  <Text
                    dimColor
                  >{`${ago(row.startedAt, now)} ago · ${usd(row.costUsd)} · ${triggerLabel(row.trigger)}`}</Text>
                </Box>
              ))
            )}
          </Box>
        );
        return (
          <Box key="agent-detail" flexDirection="column" gap={1}>
            {section("prompt", prompt, config.systemPrompt)}
            {section("when", when)}
            {section("budget", money)}
            {section("tools", tools)}
            {section("last", last)}
          </Box>
        );
      };

      /**
       * The Flow tab: the flow as a tree in the terminal (j/k move a cursor over agents, o opens one) or as
       * an SVG map on the desktop (a button per agent under it, since the map takes no clicks), the
       * selected agent highlighted. Below: the flow's recent run chains and the agents that look related.
       */
      const agentFlow = (all: AgentLinks, agent: LinkAgent, cursor: { id: string; line: number } | null) => {
        const flow = flowOf(all, agent.id);
        if (!flow) return null;
        const byId = new Map(all.agents.map((a) => [a.id, a]));
        const nameOf = (id: string) => byId.get(id)?.name ?? id;
        const roleOf = (id: string): AgentRole => {
          const a = byId.get(id);
          return a ? agentRole(a, flow, all) : "sub";
        };
        const statsOf = (id: string) => {
          const s = agentStats(rows, id);
          return `${shortModel(byId.get(id)?.model ?? "")} · ${s.runs} runs · ${usd(s.cost)}`;
        };
        const heading = (label: string) =>
          isDesktop ? (
            <Text weight="semibold" size="footnote">
              {label}
            </Text>
          ) : (
            <Text bold>{label}</Text>
          );
        const openHere = (id: string) => openOn(id, "flow");

        let drawing: unknown;
        if (isDesktop) {
          const map = flowMap(flow, all, statsOf);
          drawing = (
            <Box key="flow-map" flexDirection="column" gap={1}>
              {Svg && (
                <Svg
                  source={flowMapSvg(map, {
                    selected: agent.id,
                    colour: (id) => ROLE_COLOR[roleOf(id)],
                    stats: statsOf,
                    failed: (id) => {
                      const last = agentStats(rows, id).last[0];
                      return !!last && !ACTIVE.has(last) && last !== "succeeded";
                    },
                  })}
                  alt={`Flow map of ${flow.name}`}
                  width={map.width}
                  height={map.height}
                />
              )}
              <Box key="flow-nodes" gap={1} flexWrap="wrap">
                {flow.agentIds
                  .filter((id) => byId.has(id))
                  .map((id) => (
                    <Button
                      key={`node-${id}`}
                      label={nameOf(id)}
                      variant={id === agent.id ? "primary" : "secondary"}
                      onPress={() => openHere(id)}
                    />
                  ))}
              </Box>
            </Box>
          );
        } else {
          const lines = flowTree(flow, all);
          const selectable = lines.flatMap((line, i) => (line.agentId ? [i] : []));
          const home = lines.findIndex((line) => line.agentId === agent.id && !line.ref);
          const start = home >= 0 ? home : (selectable[0] ?? -1);
          const at = cursor?.id === agent.id && selectable.includes(cursor.line) ? cursor.line : start;
          const move = (step: number) =>
            void update($, flowCursor, (c) => {
              const from = c?.id === agent.id && selectable.includes(c.line) ? c.line : start;
              const i = Math.min(selectable.length - 1, Math.max(0, selectable.indexOf(from) + step));
              return selectable.length > 0 ? { id: agent.id, line: selectable[i] } : c;
            });
          drawing = (
            <Box key="flow-tree" flexDirection="column">
              {lines.map((line, i) => {
                const lead = `${"  ".repeat(line.depth)}${i === at ? "› " : "  "}`;
                if (!line.agentId)
                  return (
                    <Box key={`tree-${i}`}>
                      <Text dimColor wrap="truncate-end">{`${lead}${line.text}`}</Text>
                    </Box>
                  );
                const id = line.agentId;
                return (
                  <Box key={`tree-${i}`} gap={1}>
                    <Button key={`tree-line-${i}`} onPress={() => openHere(id)}>
                      {line.ref ? (
                        <Text dimColor>{`${lead}${line.text}`}</Text>
                      ) : (
                        <Text color={ROLE_THEME[roleOf(id)]} bold={id === agent.id}>{`${lead}${line.text}`}</Text>
                      )}
                    </Button>
                    {!line.ref && (
                      <Text dimColor wrap="truncate-end">
                        {statsOf(id)}
                      </Text>
                    )}
                  </Box>
                );
              })}
              {selectable.length > 0 && (
                <Box key="flow-keys" gap={2}>
                  <Button key="flow-prev" label="Previous (k)" hotkey="k" onPress={() => move(-1)} />
                  <Button key="flow-next" label="Next (j)" hotkey="j" onPress={() => move(1)} />
                  <Button
                    key="flow-open"
                    label="Open (o)"
                    hotkey="o"
                    onPress={() => {
                      const id = lines[at]?.agentId;
                      if (id) openHere(id);
                    }}
                  />
                </Box>
              )}
            </Box>
          );
        }

        // The pane's run chains that touch any of the flow's agents, newest first.
        const members = new Set(flow.agentIds);
        const chains: ListEntry[][] = [];
        for (const entry of asChains(rows)) {
          if (entry.kind === "heading" || entry.depth === 0) chains.push([entry]);
          else chains[chains.length - 1]?.push(entry);
        }
        const recent = chains
          .filter((chain) => chain.some((entry) => entry.kind === "run" && members.has(entry.row.agentId)))
          .slice(0, FLOW_RECENT);
        const names = flow.agentIds.filter((id) => byId.has(id)).map(nameOf);
        const recentRuns = (
          <Box key="flow-recent" flexDirection="column">
            {heading("Recent runs in this flow")}
            {recent.length === 0 ? (
              <Text dimColor>No runs in the pane's window.</Text>
            ) : (
              recent.flat().map((entry) =>
                entry.kind === "heading" ? (
                  <Box key={`flow-recent-pr-${entry.pr}`}>
                    <Text dimColor wrap="truncate-end">
                      {entry.pr}
                    </Text>
                  </Box>
                ) : (
                  <Box key={`flow-recent-${entry.row.id}`} gap={1}>
                    <Text>{branch(entry.depth)}</Text>
                    {pill(entry.row.status.replaceAll("_", " "), statusTone(entry.row.status), "●")}
                    <Text
                      {...(entry.row.agentId === agent.id ? (isDesktop ? { weight: "semibold" } : { bold: true }) : {})}
                    >
                      {entry.event ? `${entry.row.agentName} · ${entry.event}` : entry.row.agentName}
                    </Text>
                    <Text dimColor>{`${ago(entry.row.startedAt, now)} ago · ${usd(entry.row.costUsd)}`}</Text>
                  </Box>
                ),
              )
            )}
            <Box>
              <Button
                key="flow-runs"
                label={isDesktop ? "Open in Runs →" : "Open in Runs → (g)"}
                {...(isDesktop ? {} : { hotkey: "g" })}
                onPress={() => {
                  // One filter term per agent: the Runs tab keeps a run whose agent is any of them.
                  void update($, filter, (old): Filter => ({ ...old, text: names.join(", ") }));
                  void pane.searchOlder("", false);
                  void update($, tab, () => "runs" as const);
                }}
              />
            </Box>
          </Box>
        );

        const related = flow.related.map((id) => byId.get(id)).filter((a): a is LinkAgent => !!a);
        const relatedList = related.length > 0 && (
          <Box key="flow-related" flexDirection="column">
            {heading("Not linked, but looks related")}
            {related.map((r) => {
              const hasEdge = all.edges.some(
                (edge) => edge.kind === "delegates" && (edge.from === r.id || edge.to === r.id),
              );
              const entry = entryChip(r, all);
              return (
                <Box key={`flow-related-${r.id}`} gap={1}>
                  <Button key={`related-${r.id}`} onPress={() => openHere(r.id)}>
                    <Text dimColor={!isDesktop}>{r.name}</Text>
                  </Button>
                  {entry && <Text dimColor>{entry}</Text>}
                  {r.repositories.length === 0 && !hasEdge && <Text dimColor>no repository, no sub-agent edge</Text>}
                </Box>
              );
            })}
          </Box>
        );

        // The same map, larger, as a page in the browser: the pane's dock stops at under half the window.
        const openLarger = () => {
          const map = flowMap(flow, all, statsOf);
          const failed = (id: string) => {
            const last = agentStats(rows, id).last[0];
            return !!last && !ACTIVE.has(last) && last !== "succeeded";
          };
          const html = flowPageHtml({
            title: flow.name,
            svg: flowMapSvg(map, {
              selected: agent.id,
              colour: (id) => ROLE_COLOR[roleOf(id)],
              stats: statsOf,
              failed,
              dimOthers: false,
            }),
            mapWidth: map.width,
            strip: flowStrip(flow, all),
            agents: flow.agentIds
              .map((id) => byId.get(id))
              .filter((a): a is LinkAgent => !!a)
              .map((a) => ({
                name: a.name,
                colour: ROLE_COLOR[roleOf(a.id)],
                kind: agentKind(a),
                stats: statsOf(a.id),
                budget: `${usd(a.budgetUsd)} budget`,
                prompt: a.promptFirstLine,
              })),
            runs: recent.flat().flatMap((entry) =>
              entry.kind === "run"
                ? [
                    {
                      name: entry.event ? `${entry.row.agentName} · ${entry.event}` : entry.row.agentName,
                      status: entry.row.status.replaceAll("_", " "),
                      when: `${ago(entry.row.startedAt, now)} ago`,
                      cost: usd(entry.row.costUsd),
                      depth: entry.depth,
                      isFailed: !ACTIVE.has(entry.row.status) && entry.row.status !== "succeeded",
                    },
                  ]
                : [],
            ),
            generated: new Date(now).toLocaleString(),
          });
          void openInBrowser($, `flow-${flow.key}`, html).then(
            ({ path, isOpened }) =>
              $.ui.toast(
                isOpened ? "Opened the flow map in your browser" : `Couldn't open a browser. The page is at ${path}`,
              ),
            () => $.ui.toast("Couldn't write the flow page to the temporary folder"),
          );
        };
        const larger = (
          <Box key="flow-larger">
            <Button
              key="flow-open-larger"
              label={isDesktop ? "Open larger ↗" : "Open in browser (w)"}
              {...(isDesktop ? {} : { hotkey: "w" })}
              onPress={openLarger}
            />
          </Box>
        );

        return (
          <Box key="agent-flow" flexDirection="column" gap={1}>
            {larger}
            {drawing as never}
            {recentRuns}
            {relatedList}
          </Box>
        );
      };

      const openAgent = opened && data?.agents.find((a) => a.id === opened.id);
      if (data && opened && openAgent) {
        const held = await read($, agentInfo);
        const info = held?.id === openAgent.id ? held : null;
        // Opened before a reload, or the reply was dropped: read it now (once; loadAgent skips a held one).
        if (opened.tab === "detail" && !info) void pane.loadAgent(openAgent.id, false);
        const showAll = (await read($, promptOpen)) === openAgent.id;
        const cursor = await read($, flowCursor);
        return (
          <Box flexDirection="column" gap={1}>
            {header}
            {tabBar}
            {notices}
            {agentScreenHeader(data, openAgent, opened.tab, info?.value ?? null)}
            {opened.tab === "detail" && agentDetail(data, openAgent, info, showAll)}
            {opened.tab === "flow" && agentFlow(data, openAgent, cursor)}
          </Box>
        );
      }

      type Placed = { agent: LinkAgent; role: AgentRole; under: string | null; edge: LinkEdge | null };
      /**
       * A flow's agents in drawing order, the filter applied: each agent that isn't a sub-agent (the key
       * agent first), each followed by the sub-agents it delegates to (`under` names the lead), then any
       * sub-agent whose lead is hidden, then the related agents.
       */
      const flowOrder = (all: AgentLinks, flow: LinkFlow): Placed[] => {
        const byId = new Map(all.agents.map((a) => [a.id, a]));
        const members = [flow.key, ...flow.agentIds.filter((id) => id !== flow.key)]
          .map((id) => byId.get(id))
          .filter((a): a is LinkAgent => !!a);
        const shown = new Set(members.filter((a) => agentMatches(a, text)).map((a) => a.id));
        const roles = new Map(members.map((a) => [a.id, agentRole(a, flow, all)]));
        const out: Placed[] = [];
        const placed = new Set<string>();
        for (const agent of members) {
          const role = roles.get(agent.id)!;
          if (role === "sub" || !shown.has(agent.id)) continue;
          out.push({ agent, role, under: null, edge: null });
          placed.add(agent.id);
          for (const edge of all.edges) {
            const sub = byId.get(edge.to);
            if (edge.from !== agent.id || edge.kind !== "delegates" || !sub || placed.has(sub.id)) continue;
            if (!shown.has(sub.id) || roles.get(sub.id) !== "sub") continue;
            out.push({ agent: sub, role: "sub", under: agent.id, edge });
            placed.add(sub.id);
          }
        }
        for (const agent of members)
          if (!placed.has(agent.id) && shown.has(agent.id))
            out.push({ agent, role: roles.get(agent.id)!, under: null, edge: null });
        for (const id of flow.related) {
          const agent = byId.get(id);
          if (agent && agentMatches(agent, text)) out.push({ agent, role: "related", under: null, edge: null });
        }
        return out;
      };

      /** The other leads that delegate to a sub-agent, besides `lead`, as " · also used by <name>". */
      const alsoUsedBy = (all: AgentLinks, subId: string, lead: string): string => {
        const others = all.edges
          .filter((edge) => edge.kind === "delegates" && edge.to === subId && edge.from !== lead)
          .map((edge) => all.agents.find((a) => a.id === edge.from)?.name ?? edge.from);
        return others.length > 0 ? ` · also used by ${[...new Set(others)].join(", ")}` : "";
      };

      /** The agents in no flow, the filter applied, and whether their rows are open (always while filtering). */
      const unlinkedOf = (all: AgentLinks) => ({
        agents: all.unlinked
          .map((id) => all.agents.find((a) => a.id === id))
          .filter((a): a is LinkAgent => !!a && agentMatches(a, text)),
        isOpen: text !== "" || toggles[UNLINKED_KEY] === true,
      });
      const unlinkedButton = (count: number, isOpen: boolean) => (
        <Button
          key="unlinked"
          onPress={() => void update($, flowOpen, (current) => ({ ...current, [UNLINKED_KEY]: !isOpen }))}
        >
          {isDesktop ? (
            <Text weight="semibold">{`${isOpen ? "▾" : "▸"} Unlinked agents (${count})`}</Text>
          ) : (
            <Text bold>{`${isOpen ? "▾" : "▸"} Unlinked agents (${count})`}</Text>
          )}
        </Button>
      );
      const hiddenLine = (all: AgentLinks) =>
        all.hidden.agents > 0 ? (
          <Text key="hidden-agents" dimColor>
            {`${all.hidden.agents} linked agent${all.hidden.agents === 1 ? "" : "s"} you can't see`}
          </Text>
        ) : null;

      /** The desktop list: a bordered box per flow, its strip and a card per agent, sub-agents as lines under their lead. */
      const agentsListDesktop = (all: AgentLinks) => {
        const card = (agent: LinkAgent, role: AgentRole, subs: Placed[]) => {
          const stats = agentStats(rows, agent.id);
          const chip = entryChip(agent, all);
          const chips: { label: string; tone: Tone }[] = [
            { label: shortModel(agent.model), tone: "grey" },
            { label: `${usd(agent.budgetUsd)} / run`, tone: "grey" },
            ...(chip ? [{ label: chip, tone: "blue" as const }] : []),
            ...(agent.repositories.some((r) => r.waitForCi) ? [{ label: "waits for CI", tone: "amber" as const }] : []),
            ...agent.notes
              .filter((note) => note.startsWith("mcp:"))
              .map((note) => ({ label: `MCP: ${note.slice("mcp:".length)}`, tone: "grey" as const })),
          ];
          return (
            <Box key={`card-${agent.id}`} flexDirection="column" marginTop={1} backgroundColor={CARD_BG}>
              {Svg && (
                <Box key={`card-${agent.id}-bar`} paddingX={1}>
                  <Svg source={cardBarSvg(ROLE_COLOR[role])} alt={`${role} agent`} height={3} />
                </Box>
              )}
              <Box flexDirection="column" paddingX={1} paddingTop="sm" paddingBottom="sm">
                <Box alignItems="center" gap={1}>
                  <Button key={`agent-${agent.id}`} onPress={() => openOn(agent.id, "detail")}>
                    <Text weight="semibold" {...(role === "related" ? { dimColor: true } : {})}>
                      {agent.name}
                    </Text>
                  </Button>
                  {pill(agentKind(agent), "grey")}
                  <Box flexGrow={1} />
                  {stats.last.map((status, i) => (
                    <Text key={`dot-${agent.id}-${i}`} color={statusColor(status)}>
                      ●
                    </Text>
                  ))}
                </Box>
                {agent.promptFirstLine && (
                  <Text dimColor size="caption" wrap="truncate-end">
                    {plainText(agent.promptFirstLine)}
                  </Text>
                )}
                <Box gap={1} flexWrap="wrap">
                  {chips.map(({ label, tone }) => (
                    <Box key={`chip-${agent.id}-${label}`}>{pill(label, tone)}</Box>
                  ))}
                </Box>
                {subs.map(({ agent: sub, edge }) => (
                  <Box key={`sub-${sub.id}`} marginLeft={2} gap={1} alignItems="center">
                    <Text dimColor size="caption">
                      sub-agent
                    </Text>
                    <Button key={`agent-${sub.id}`} onPress={() => openOn(sub.id, "detail")}>
                      <Text weight="medium">{sub.name}</Text>
                    </Button>
                    <Text dimColor size="caption" wrap="truncate-end">
                      {[agentKind(sub), shortModel(sub.model), usd(sub.budgetUsd), edge?.label]
                        .filter(Boolean)
                        .join(" · ") + alsoUsedBy(all, sub.id, agent.id)}
                    </Text>
                  </Box>
                ))}
              </Box>
            </Box>
          );
        };
        const loose = unlinkedOf(all);
        return (
          <Box key="agents-list" flexDirection="column" gap={1}>
            {all.flows.map((flow) => {
              const order = flowOrder(all, flow);
              if (order.length === 0) return null;
              const stats = flow.agentIds.map((id) => agentStats(rows, id));
              const runCount = stats.reduce((sum, s) => sum + s.runs, 0);
              const cost = stats.reduce((sum, s) => sum + s.cost, 0);
              const n = flow.agentIds.length;
              return (
                <Box key={`flowbox-${flow.key}`} flexDirection="column" {...GROUP_BOX}>
                  <Box alignItems="center" gap={1}>
                    {/* The flow's name opens its key agent on Flow. */}
                    <Button key={`flow-${flow.key}`} onPress={() => openOn(flow.key, "flow")}>
                      <Text weight="semibold">{flow.name}</Text>
                    </Button>
                    <Text dimColor size="caption">
                      {`${n} agent${n === 1 ? "" : "s"} · ${runCount} run${runCount === 1 ? "" : "s"} · ${usd(cost)}`}
                    </Text>
                  </Box>
                  <Text dimColor size="caption" wrap="wrap">
                    {flowStrip(flow, all)}
                  </Text>
                  {order
                    .filter((entry) => entry.under === null)
                    .map((entry) =>
                      card(
                        entry.agent,
                        entry.role,
                        order.filter((o) => o.under === entry.agent.id),
                      ),
                    )}
                </Box>
              );
            })}
            {loose.agents.length > 0 && (
              <Box key="unlinked-box" flexDirection="column">
                {unlinkedButton(loose.agents.length, loose.isOpen)}
                {loose.isOpen && loose.agents.map((agent) => card(agent, agentRole(agent, null, all), []))}
              </Box>
            )}
            {hiddenLine(all)}
          </Box>
        );
      };

      /** The terminal list: a foldable row per flow and its strip, then a row per agent. */
      const agentsListTerminal = (all: AgentLinks) => {
        // Under 70 columns the model and cost columns go.
        const wide = width >= 70;
        const row = (agent: LinkAgent, role: AgentRole, prefix: string) => {
          const stats = agentStats(rows, agent.id);
          const cols = [
            agentKind(agent),
            ...(wide ? [shortModel(agent.model), usd(agent.budgetUsd)] : []),
            entryChip(agent, all) ?? "",
            agent.repositories.some((r) => r.waitForCi) ? "waits for CI" : "",
          ].filter(Boolean);
          return (
            <Box key={`row-${agent.id}`} flexDirection="column">
              <Box>
                <Button key={`agent-${agent.id}`} onPress={() => openOn(agent.id, "detail")}>
                  <Text color={ROLE_THEME[role]}>▎</Text>
                  <Text {...(role === "related" ? { dimColor: true } : { bold: true })}>
                    {`${prefix}${agent.name}`.padEnd(20)}
                  </Text>
                </Button>
                <Text dimColor wrap="truncate-end">
                  {` ${cols.join("  ")}`}
                </Text>
                {stats.last.map((status, i) => (
                  <Text key={`dot-${agent.id}-${i}`} color={statusColor(status)}>
                    {" ●"}
                  </Text>
                ))}
              </Box>
              {agent.promptFirstLine && (
                <Text dimColor wrap="truncate-end">
                  {`  ${" ".repeat(prefix.length)}${plainText(agent.promptFirstLine)}`}
                </Text>
              )}
            </Box>
          );
        };
        const loose = unlinkedOf(all);
        return (
          <Box key="agents-list" flexDirection="column" gap={1}>
            {all.flows.map((flow) => {
              const order = flowOrder(all, flow);
              if (order.length === 0) return null;
              // Open unless folded; filtering shows every match.
              const isOpen = text !== "" || toggles[flow.key] !== false;
              return (
                <Box key={`flowbox-${flow.key}`} flexDirection="column">
                  <Button
                    key={`flow-${flow.key}`}
                    onPress={() => void update($, flowOpen, (current) => ({ ...current, [flow.key]: !isOpen }))}
                  >
                    <Text bold>{`${isOpen ? "▾" : "▸"} ${flow.name}`}</Text>
                  </Button>
                  <Text dimColor wrap="truncate-end">
                    {`  ${flowStrip(flow, all)}`}
                  </Text>
                  {isOpen &&
                    order.map((entry) =>
                      row(entry.agent, entry.role, entry.under ? "  ⇢ " : entry.role === "related" ? "┆ " : ""),
                    )}
                </Box>
              );
            })}
            {loose.agents.length > 0 && (
              <Box key="unlinked-box" flexDirection="column">
                {unlinkedButton(loose.agents.length, loose.isOpen)}
                {loose.isOpen && loose.agents.map((agent) => row(agent, agentRole(agent, null, all), ""))}
              </Box>
            )}
            {hiddenLine(all)}
          </Box>
        );
      };

      return (
        <Box flexDirection="column" gap={1}>
          {header}
          {tabBar}
          {notices}
          {filterBox("Filter by agent, model or repository", text !== "")}
          {!data && !linksState.error && !linksState.notice && <Text dimColor>Loading agents…</Text>}
          {data && data.agents.length === 0 && <Text dimColor>No agents you can read.</Text>}
          {data && (isDesktop ? agentsListDesktop(data) : agentsListTerminal(data))}
        </Box>
      );
    }

    const olderRuns = await read($, older);
    // A run opened from the older runs the search found is drawn the same way as one of the day's.
    const open = openId
      ? (rows.find((row) => row.id === openId) ?? olderRuns.rows.find((row) => row.id === openId))
      : undefined;
    if (open) {
      const info = await read($, detail);
      const shownDetail = info && info.id === open.id ? info : null;
      const resumeState = await read($, resume);
      const isFull = (await read($, expanded)) === open.id;
      const D = isDesktop;
      // Keys are for the terminal, where the keyboard is the way in; the desktop takes clicks.
      const hk = (key: string) => (D ? {} : { hotkey: key });
      // Section headings: plain, semibold, sentence case.
      const heading = (text: string) => (D ? <Text bold>{text}</Text> : <Text bold>{text}</Text>);
      /**
       * Copies one of get_run's long fields. When the server sent only its first page, the rest is read
       * first (get_run_text), so Copy gives the whole text; an older server's first page is copied as is.
       */
      const copyField = (field: TextField, text: string) => (press: { surface: UiCopyArgs["surface"] }) => {
        const info0 = shownDetail;
        if (!info0?.more[field]) return copyText(text)(press);
        void pane
          .loadFullText(info0.id)
          .then((full) => copyText((full && fieldText(full, field)) ?? text)(press))
          .catch(() => copyText(text)(press));
      };
      /**
       * Each section is a rounded card with its kind's colour from the wardby.com palette: on the desktop a
       * thin bar along the card's top (panelCard); on the terminal, which draws no SVG, the card's rounded
       * border in that colour.
       */
      const card = (key: string, kind: CardKind, children: unknown) =>
        D && Svg ? (
          panelCard(key, CARD_COLOR[kind], `${CARD_ALT[kind]} card`, children)
        ) : (
          <Box key={key} flexDirection="column" {...GROUP_BOX} borderColor={CARD_COLOR[kind]}>
            {children as never}
          </Box>
        );
      /**
       * A card's heading row: the heading, and on the desktop a small Copy button at its right. `field`
       * names the get_run field it copies, so Copy reads the rest of a long one first.
       */
      const headingRow = (key: string, text: string, copy: string | null, field?: TextField) =>
        D && copy !== null ? (
          <Box key={`${key}-head`} alignItems="center">
            {heading(text)}
            <Box flexGrow={1} />
            <Button
              key={`copy-${key}`}
              label="Copy"
              dimColor
              onPress={field ? copyField(field, copy) : copyText(copy)}
            />
          </Box>
        ) : (
          heading(text)
        );
      // The room inside a card, for cutting collapsed text to about three rows.
      const inner = Math.max(20, width - 4);
      /** Collapsed long text: about three rows, then how many are left; the whole of it when expanded. */
      const folded = (key: string, text: string, asMarkdown: boolean, dim = false) => {
        const cut = isFull ? { text, more: 0 } : collapse(text, inner);
        return (
          <Box key={key} flexDirection="column">
            {asMarkdown && Markdown && cut.text.length <= MARKDOWN_MAX ? (
              <Markdown key={`${key}-text`} text={cut.text} {...(dim ? { dimColor: true } : {})} />
            ) : (
              // The engine draws at most MARKDOWN_MAX characters in one text node: a longer text is drawn in pieces.
              <Box key={`${key}-text`} flexDirection="column">
                {chunks(cut.text, MARKDOWN_MAX).map((piece, i) => (
                  <Text key={`${key}-piece-${i}`} wrap="wrap" {...(dim ? { dimColor: true } : {})}>
                    {piece}
                  </Text>
                ))}
              </Box>
            )}
            {cut.more > 0 && (
              <Box key={`${key}-more`}>
                <Text color={TONES.blue.fg}>
                  … {cut.more} more {cut.more === 1 ? "line" : "lines"}
                  {D ? "" : " (m)"}
                </Text>
              </Box>
            )}
          </Box>
        );
      };
      const shown = shownDetail;
      // What the run was asked: the request once loaded, else get_run's task, else the row's (first 600 characters).
      const asked: { field: TextField; text: string } | null = shown?.request
        ? { field: "request", text: shown.request }
        : (shown?.task ?? open.task)
          ? { field: "taskOverride", text: (shown?.task ?? open.task) as string }
          : null;
      // The long texts the detail shows, and whether any is cut: that is when Show full text has work to do.
      // A field the server sent only the first page of is cut too, until the rest is read.
      const longTexts = [asked?.text, shown?.finalText].filter((text): text is string => !!text);
      const hasLong =
        longTexts.some((text) => collapse(text, inner).more > 0) ||
        (shown !== null && Object.keys(shown.more).length > 0);
      const cursor = await read($, openStep);
      const stepsState = await read($, runSteps);
      const stepsOf = stepsState?.runId === open.id ? stepsState : null;
      // Steps as stored (already redacted), as plain Text: a summary never becomes markdown or a link.
      // Each key sits on a wrapping Box (the test kit drops `key` on Text).
      const stepsBlock = (() => {
        if (!stepsOf) return null;
        if (stepsOf.notice) {
          return (
            <Box key="steps-notice">
              <Text dimColor wrap="wrap">
                {stepsOf.notice}
              </Text>
            </Box>
          );
        }
        if (stepsOf.level === "off") {
          return (
            <Box key="steps-off">
              <Text dimColor>Steps are off on this server.</Text>
            </Box>
          );
        }
        if (stepsOf.steps.length === 0) {
          // Nothing recorded (yet, or not for this kind of run on this server): say nothing rather than guess.
          return stepsOf.expired ? (
            <Box key="steps-expired">
              <Text dimColor>This run's steps were deleted after the retention period.</Text>
            </Box>
          ) : null;
        }
        const isRecent = stepsOf.mode === "recent";
        // What the model said is cut to about two rows of the room beside the gutter and the chevron.
        const saidCut = (step: Step) => collapse(step.summary, Math.max(20, inner - 8), 2);
        // A step opens when it has detail, or when it is something said that does not fit its two rows.
        const canOpen = (step: Step) => step.detail !== null || (step.kind !== "tool" && saidCut(step).more > 0);
        // A workflow run's steps grouped by phase and sub-agent (#582); the cursor follows the drawn order.
        const rows = groupSteps(stepsOf.steps, stepsOf.workflow ?? null, stepsOf.mode);
        const openSeqs = rows.flatMap((row) => ("step" in row && canOpen(row.step) ? [row.step.seq] : []));
        return card(
          "steps-card",
          "steps",
          <>
            <Box key="steps-head">
              {heading(isRecent ? "Recent steps" : "Steps")}
              <Box flexGrow={1} />
              {stepsOf.level &&
                stepsOf.level !== "off" &&
                pill(stepsOf.level, stepsOf.level === "detail" ? "amber" : "grey")}
            </Box>
            {rows.map((row) => {
              if ("heading" in row) {
                const { key, text, sub, level } = row.heading;
                return (
                  <Box
                    key={`step-group-${key}`}
                    paddingLeft={level === 2 ? 2 : 0}
                    gap={1}
                    marginTop={level === 1 ? 1 : 0}
                  >
                    <Text bold={level === 1} dimColor={level === 2} wrap="truncate-end">
                      {level === 1 ? text : `▸ ${text}`}
                    </Text>
                    {sub && <Text dimColor>{sub}</Text>}
                  </Box>
                );
              }
              const step = row.step;
              const isTool = step.kind === "tool";
              const result = stepMark(step);
              const openable = canOpen(step);
              const isCursor = cursor?.runId === open.id && cursor.seq === step.seq;
              const isOpen = openable && isCursor && cursor.open;
              const toggle = () =>
                void update($, openStep, (current): OpenStep => ({
                  runId: open.id,
                  seq: step.seq,
                  open: !(current?.runId === open.id && current.seq === step.seq && current.open),
                }));
              // The gutter: ✓ in wardby mint, a failure's exit code (or ! for an error) in wardby red on a
              // soft red tint, … while it runs; nothing for what the model said. The terminal draws theme
              // colours, and the cursor before the mark.
              const markColor = (failed: boolean, mark: string) =>
                failed ? (D ? WARDBY.red : FAILED_COLOR) : mark === "✓" ? (D ? WARDBY.mint : "success") : TONES.blue.fg;
              const gutter = D ? (
                <Box key={`step-mark-${step.seq}`} width={4} flexShrink={0} justifyContent="center">
                  {result &&
                    (result.failed ? (
                      <Text bold color={WARDBY.red} backgroundColor={FAIL_TINT}>
                        {result.mark}
                      </Text>
                    ) : (
                      <Text bold color={markColor(false, result.mark)}>
                        {result.mark}
                      </Text>
                    ))}
                </Box>
              ) : (
                <Box key={`step-mark-${step.seq}`} width={5} flexShrink={0}>
                  <Text>
                    {isCursor ? "› " : "  "}
                    {result ? (
                      <Text color={markColor(result.failed, result.mark)}>{result.mark}</Text>
                    ) : (
                      <Text dimColor>│</Text>
                    )}
                  </Text>
                </Box>
              );
              // Plain text only: a summary or detail never becomes markdown or a link.
              const said = isOpen ? detailHead(step.detail ?? step.summary) : { ...saidCut(step), hidden: 0 };
              const content = isTool ? (
                D ? (
                  // The tool small and dim, the command in mono on one line, cut with … rather than overflowing.
                  <Box flexGrow={1} flexShrink={1} minWidth={0} gap={1} alignItems="center">
                    {!SHELL_TOOLS.has(step.tool ?? "") && (
                      <Box flexShrink={0}>
                        <Text dimColor>{step.tool ?? "tool"}</Text>
                      </Box>
                    )}
                    <Box flexGrow={1} flexShrink={1} minWidth={0}>
                      <Text wrap="truncate-end">{step.summary}</Text>
                    </Box>
                  </Box>
                ) : (
                  <Box flexGrow={1} flexShrink={1}>
                    <Text wrap="wrap">{stepText(step)}</Text>
                  </Box>
                )
              ) : (
                // What the model said: wrapped, never past the right edge, after a quiet rule on the desktop
                // (a narrow tinted column, as a Box has no one-sided border).
                <Box flexGrow={1} flexShrink={1} minWidth={0}>
                  {D && <Box key={`step-rule-${step.seq}`} width={1} flexShrink={0} backgroundColor={RULE_BG} />}
                  <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0} paddingLeft={D ? 1 : 0}>
                    <Text dimColor wrap="wrap">
                      {said.text}
                    </Text>
                    {said.hidden > 0 && (
                      <Text dimColor>
                        … {said.hidden} more {said.hidden === 1 ? "line" : "lines"}
                      </Text>
                    )}
                    {D && isOpen && step.detail !== null && (
                      <Box key={`step-said-copy-${step.seq}`}>
                        <Box flexGrow={1} />
                        <Button key={`copy-step-${step.seq}`} label="Copy" dimColor onPress={copyText(step.detail)} />
                      </Box>
                    )}
                  </Box>
                </Box>
              );
              // The row's one control: a one-glyph chevron, ▸ closed and ▾ open.
              const chevron = openable && (
                <Box key={`step-chevron-${step.seq}`} flexShrink={0}>
                  <Button
                    key={`step-detail-${step.seq}`}
                    plain
                    label={isOpen ? "▾" : "▸"}
                    dimColor
                    {...(D ? { hover: { dimColor: false } } : {})}
                    onPress={toggle}
                  />
                </Box>
              );
              const panel =
                isTool &&
                isOpen &&
                step.detail !== null &&
                (() => {
                  // Stored already redacted; shown as "$ command", its exit status and the output alone (the
                  // detail as stored when it does not read as a command). Its last lines only, so one step
                  // cannot push the pane off the screen. Copy copies the detail as stored.
                  const parts = detailParts(step.detail);
                  const { text, hidden } = detailTail(parts ? parts.output : step.detail);
                  const exitText = parts?.exit != null ? `exit ${parts.exit}` : (step.status ?? "running");
                  const failed =
                    parts?.exit != null ? parts.exit !== "0" : step.status !== null && step.status !== "ok";
                  const status = (
                    <Text {...(failed ? { color: D ? WARDBY.red : FAILED_COLOR } : { dimColor: true })}>
                      {exitText}
                    </Text>
                  );
                  return (
                    <Box
                      key={`step-text-${step.seq}`}
                      flexDirection="column"
                      marginLeft={D ? 5 : 2}
                      {...(D ? { backgroundColor: WELL_BG, paddingX: 1 } : {})}
                    >
                      {(D || parts) && (
                        <Box key={`step-head-${step.seq}`} gap={1} alignItems="center">
                          <Box flexGrow={1} flexShrink={1} minWidth={0}>
                            {parts && <Text wrap="wrap">{`$ ${parts.command}`}</Text>}
                          </Box>
                          {status}
                          {D && (
                            <Button
                              key={`copy-step-${step.seq}`}
                              label="Copy"
                              dimColor
                              onPress={copyText(step.detail)}
                            />
                          )}
                        </Box>
                      )}
                      {hidden > 0 && (
                        <Text dimColor>
                          … {hidden} more {hidden === 1 ? "line" : "lines"}
                        </Text>
                      )}
                      {text !== "" && (
                        <Text dimColor wrap="wrap">
                          {text}
                        </Text>
                      )}
                    </Box>
                  );
                })();
              return (
                <Box key={`step-${step.seq}`} flexDirection="column">
                  <Box
                    key={`step-row-${step.seq}`}
                    gap={1}
                    alignItems={isTool ? "center" : "flex-start"}
                    {...(D
                      ? {
                          hover: { backgroundColor: HIGHLIGHT_BG },
                          ...(isOpen ? { backgroundColor: HIGHLIGHT_BG } : {}),
                        }
                      : {})}
                  >
                    {gutter}
                    {content}
                    {chevron}
                  </Box>
                  {panel}
                </Box>
              );
            })}
            {!D && openSeqs.length > 0 && (
              <Box gap={2}>
                <Button
                  key="step-prev"
                  label="Previous (k)"
                  hotkey="k"
                  onPress={() => void update($, openStep, (c) => moveCursor(c, open.id, openSeqs, -1))}
                />
                <Button
                  key="step-next"
                  label="Next (j)"
                  hotkey="j"
                  onPress={() => void update($, openStep, (c) => moveCursor(c, open.id, openSeqs, 1))}
                />
                <Button
                  key="step-open"
                  label="Show detail (e)"
                  hotkey="e"
                  onPress={() =>
                    void update($, openStep, (c) => {
                      const at =
                        c?.runId === open.id && openSeqs.includes(c.seq) ? c : moveCursor(null, open.id, openSeqs, -1);
                      return at ? { ...at, open: !at.open } : c;
                    })
                  }
                />
                {(() => {
                  // The terminal's one copy key: the open step's detail, as stored.
                  const at = cursor?.runId === open.id && cursor.open ? cursor.seq : null;
                  const text = stepsOf.steps.find((st) => st.seq === at)?.detail ?? null;
                  return text !== null ? (
                    <Button key="copy-section" label="Copy section (y)" hotkey="y" onPress={copyText(text)} />
                  ) : null;
                })()}
              </Box>
            )}
            {!isRecent && stepsOf.next !== null && (
              <Box>
                <Button
                  key="more-steps"
                  label={D ? "More steps" : "More steps (n)"}
                  {...hk("n")}
                  onPress={() => void pane.loadMoreSteps(open.id)}
                />
              </Box>
            )}
            {stepsOf.dropped > 0 && (
              <Box key="steps-dropped">
                <Text dimColor>{`${stepsOf.dropped} later steps were not recorded (the per-run limit).`}</Text>
              </Box>
            )}
          </>,
        );
      })();
      const prOutcome = open.outcomes.find((o) => o.kind === "pull_request" && o.url);
      const prUrl = shown?.pullRequestUrl ?? prOutcome?.url ?? null;
      const prNumber = prUrl ? /\/pull\/(\d+)/.exec(prUrl)?.[1] : null;
      // A multi-repository run's other pull requests, one line each (those already drawn from the outcomes or as the default's are skipped).
      const drawnUrls = new Set([...open.outcomes.map((o) => o.url), shown?.pullRequestUrl]);
      const extraPrs = shown
        ? extraRepositories(shown).filter((r) => r.pullRequestUrl && !drawnUrls.has(r.pullRequestUrl))
        : [];
      // One dim line under the header: where, which model, how long, and when it finished or was last active.
      const when = open.finishedAt
        ? `finished ${ago(open.finishedAt, now)} ago`
        : open.heartbeatAt
          ? `last active ${ago(open.heartbeatAt, now)} ago`
          : "";
      const meta = [shown?.repository ?? null, shown?.model ?? null, took(open, now), when]
        .filter((part): part is string => !!part)
        .join(" · ");
      const budgetText = open.budgetUsd
        ? `${usd(open.costUsd)} of ${usd(open.budgetUsd)} budget`
        : `${usd(open.costUsd)} spent`;
      const tree = treeOf(rows, open.id);
      return (
        <Box flexDirection="column" gap={1}>
          {serverRow}
          <Box flexDirection="column">
            {/* The header: back, the agent, its status, and the short run id at the right. */}
            <Box gap={1} alignItems="center" flexWrap="wrap">
              <Button
                key="back"
                label="‹ Runs"
                {...hk("b")}
                {...(D ? { dimColor: true } : {})}
                onPress={() => {
                  void update($, selected, () => null);
                  void update($, openStep, () => null);
                }}
              />
              <Text bold={!D} wrap="wrap">
                {open.agentName}
              </Text>
              {pill(open.status.replaceAll("_", " "), statusTone(open.status), statusMark(open.status))}
              <Box flexGrow={1} />
              <Text dimColor>{shortId(open.id)}</Text>
            </Box>
            <Text dimColor wrap="wrap">
              {meta}
            </Text>
            {open.budgetUsd ? (
              D && Svg ? (
                <Svg
                  source={budgetSvg(open.costUsd, open.budgetUsd, 480, budgetHex(open))}
                  alt={`${usd(open.costUsd)} of ${usd(open.budgetUsd)} budget`}
                  height={6}
                />
              ) : (
                <Text>
                  <Text color={budgetColor(open)}>{bar(open.costUsd, open.budgetUsd, Math.min(40, width - 2))}</Text>
                </Text>
              )
            ) : null}
            <Box>
              <Text {...(budgetShare(open) >= 0.8 ? { color: budgetColor(open) } : { dimColor: true })}>
                {budgetText}
              </Text>
              <Box flexGrow={1} />
              <Text dimColor>turn {open.turns}</Text>
            </Box>
          </Box>
          {shown &&
            (shown.error || shown.failureCategory) &&
            // An error reads first, in a red card: what failed, then the plain message.
            card(
              "error-card",
              "error",
              <>
                <Box key="error-head" alignItems="center">
                  <Text color={FAILED_COLOR} bold>
                    {shown.failureCategory ? shown.failureCategory.replaceAll("_", " ") : "Failed"}
                  </Text>
                  <Box flexGrow={1} />
                  {D && shown.error && (
                    <Button key="copy-error" label="Copy" dimColor onPress={copyField("error", shown.error)} />
                  )}
                </Box>
                {shown.error && <Text wrap="wrap">{shown.error}</Text>}
                {shown.error && shown.more.error && (
                  <Box key="error-more">
                    <Text color={TONES.blue.fg}>
                      … {shown.more.error.total - shown.more.error.next} more characters{D ? "" : " (m)"}
                    </Text>
                  </Box>
                )}
              </>,
            )}
          {stepsOf?.mode === "recent" && stepsBlock}
          {(open.via || asked) &&
            card(
              "started-card",
              "started",
              <>
                {headingRow("started", "Started by", asked?.text ?? null, asked?.field)}
                {open.via && (
                  <Box gap={1}>
                    <Text>
                      {open.via.event === "mention"
                        ? "A mention on"
                        : open.via.event === "review"
                          ? "A review of"
                          : "Issue"}
                    </Text>
                    {open.via.url ? (
                      <Link href={open.via.url} label={open.via.pr.replace(/^issue:/, "")} />
                    ) : (
                      <Text>{open.via.pr.replace(/^issue:/, "")}</Text>
                    )}
                  </Box>
                )}
                {/* What it was asked: the request once loaded (markdown), else the task. */}
                {asked?.field === "request"
                  ? folded("request", asked.text, true)
                  : asked
                    ? folded("task", asked.text, false, true)
                    : null}
              </>,
            )}
          {(open.outcomes.length > 0 ||
            extraPrs.length > 0 ||
            (shown && (shown.pullRequestUrl || shown.resultBranch || shown.outcome))) &&
            card(
              "produced-card",
              "produced",
              <>
                {headingRow(
                  "produced",
                  "What it produced",
                  open.outcomes.length > 0
                    ? open.outcomes.map((o) => (o.url ? `${o.text} ${o.url}` : o.text)).join("\n")
                    : shown?.pullRequestUrl
                      ? `Pull request ${shown.pullRequestUrl}`
                      : null,
                )}
                {open.outcomes.map((outcome, i) => {
                  const tag = outcomeTag(outcome.kind, outcome.text);
                  return (
                    <Box key={`outcome-${i}`} gap={1}>
                      {pill(tag.label, tag.tone)}
                      {outcome.url ? (
                        <Link
                          href={outcome.url}
                          label={`${outcome.text.replace(/^opened /, "Opened ")}${outcome.pr ? ` in ${outcome.pr.replace(/#\d+$/, "")}` : ""}`}
                        />
                      ) : (
                        <Text>{outcome.text.charAt(0).toUpperCase() + outcome.text.slice(1)}</Text>
                      )}
                    </Box>
                  );
                })}
                {open.outcomes.length === 0 && shown?.pullRequestUrl && (
                  <Box gap={1}>
                    {pill("PR", "blue")}
                    <Link
                      href={shown.pullRequestUrl}
                      label={`Pull request${prNumber ? ` #${prNumber}` : ""}${shown.repository ? ` in ${shown.repository}` : ""}`}
                    />
                  </Box>
                )}
                {extraPrs.map((r, i) => (
                  <Box key={`extra-pr-${i}`} gap={1}>
                    {pill("PR", "blue")}
                    <Link
                      href={r.pullRequestUrl as string}
                      label={`Pull request${r.pullRequestNumber ? ` #${r.pullRequestNumber}` : ""} in ${r.repository}`}
                    />
                  </Box>
                ))}
                {!shown?.pullRequestUrl && shown?.resultBranch && <Text>Pushed branch {shown.resultBranch}</Text>}
                {shown?.outcome && !shown.pullRequestUrl && !shown.resultBranch && (
                  <Text dimColor>{shown.outcome.replaceAll("_", " ")}</Text>
                )}
              </>,
            )}
          {!shown && <Text dimColor>Loading details…</Text>}
          {tree.length >= 2 &&
            card(
              "tree-card",
              "tree",
              <>
                {headingRow(
                  "tree",
                  "Run tree",
                  tree
                    .map(
                      ({ row, depth }) =>
                        `${"  ".repeat(depth)}${[row.agentName, row.status.replaceAll("_", " "), row.id, usd(row.costUsd)].join(" ")}`,
                    )
                    .join("\n"),
                )}
                {tree.map(({ row, depth }) => {
                  const isThis = row.id === open.id;
                  const role = `${depth === 0 ? "lead" : "sub-agent"}${isThis ? " · this run" : ""}`;
                  const indent = depth === 0 ? "" : `${"  ".repeat(depth - 1)}└ `;
                  const mark = pill("", statusTone(row.status), statusMark(row.status));
                  const name = (
                    <Text>
                      <Text dimColor>{indent}</Text>
                      {mark} {isThis ? <Text bold>{row.agentName}</Text> : row.agentName} <Text dimColor>{role}</Text>
                    </Text>
                  );
                  return (
                    <Box
                      key={`tree-row-${row.id}`}
                      {...(D && isThis ? { backgroundColor: HIGHLIGHT_BG } : {})}
                      paddingLeft={depth > 0 && D ? 1 : 0}
                    >
                      <Box flexGrow={1} flexShrink={1}>
                        {isThis ? (
                          <Text bold={!D} wrap="truncate-end">
                            {name}
                          </Text>
                        ) : (
                          <Box>
                            <Text dimColor>{indent}</Text>
                            {mark}
                            <Text> </Text>
                            <Button
                              key={`tree-${row.id}`}
                              plain
                              label={row.agentName}
                              onPress={() => {
                                void update($, selected, () => row.id);
                                void pane.loadDetail(row.id);
                              }}
                            />
                            <Text dimColor> {role}</Text>
                          </Box>
                        )}
                      </Box>
                      <Text dimColor>
                        {" "}
                        {usd(row.costUsd)} · {took(row, now)}
                      </Text>
                    </Box>
                  );
                })}
              </>,
            )}
          {shown &&
            shown.services.length > 0 &&
            card(
              "services-card",
              "services",
              <>
                {heading("Services")}
                {shown.services.map((label, i) => {
                  const tag = serviceTag(shown.serviceStates[label.split(" ")[0]] ?? "");
                  return (
                    <Box key={`service-${i}`} gap={1}>
                      {tag && pill(tag.label, tag.tone)}
                      <Text>{label}</Text>
                    </Box>
                  );
                })}
              </>,
            )}
          {stepsOf?.mode === "all" && stepsBlock}
          {shown?.finalText &&
            card(
              "final-card",
              "final",
              <>
                {headingRow("final", "Final answer", shown.finalText, "finalText")}
                {folded("final", shown.finalText, true)}
              </>,
            )}
          {shown &&
            !ACTIVE.has(open.status) &&
            (shown.outcome || shown.resultBranch) &&
            Input &&
            card(
              "continue-card",
              "continue",
              <>
                {heading("Continue locally")}
                {(() => {
                  const state = resumeState?.runId === open.id ? resumeState : null;
                  const dir = state?.dir ?? suggestedDir(shown.repository);
                  const repo: ResumeRepo = { repository: shown.repository, pullRequestUrl: shown.pullRequestUrl };
                  const busy = state?.phase === "running" || state?.phase === "cloning";
                  return (
                    <Box flexDirection="column">
                      <Input
                        key="resume-dir"
                        label="Clone of the repository"
                        value={dir}
                        onInput={(value: string) =>
                          void update($, resume, (old): Resume => ({
                            runId: open.id,
                            dir: value,
                            phase: old?.runId === open.id && old.phase !== "missing" ? old.phase : "idle",
                            output: old?.runId === open.id ? old.output : "",
                            command: old?.runId === open.id ? old.command : null,
                          }))
                        }
                        onSubmit={(value: string) => {
                          if (!busy) void pane.continueLocally(open.id, value, repo);
                        }}
                      />
                      <Box gap={1}>
                        <Button
                          key="continue-locally"
                          label={
                            state?.phase === "running"
                              ? "Importing…"
                              : state?.phase === "cloning"
                                ? "Cloning…"
                                : "Continue locally"
                          }
                          {...hk("c")}
                          onPress={() => {
                            if (!busy) void pane.continueLocally(open.id, dir, repo);
                          }}
                        />
                        {state?.command && (
                          <Button
                            key="copy-command"
                            label="Copy command"
                            onPress={(press) =>
                              void $.ui.copy({ text: state.command as string, surface: press.surface })
                            }
                          />
                        )}
                      </Box>
                      {state?.phase === "done" && state.command && (
                        <Text>Imported. Run this in a terminal to continue the session:</Text>
                      )}
                      {state?.command && (
                        <Text wrap="truncate-end">
                          {state.command.length > 160 ? `${state.command.slice(0, 160)}…` : state.command}
                        </Text>
                      )}
                      {state?.phase === "missing" && (
                        <Box flexDirection="column">
                          <Text>{`No folder at ${state.dir}.`}</Text>
                          {(state.clones ?? []).length > 0 && <Text>Found your clone nearby:</Text>}
                          {(state.clones ?? []).map((path, i) => (
                            <Button
                              key={`use-clone-${i}`}
                              label={`Use ${path}`}
                              onPress={() => void pane.continueLocally(open.id, path, repo)}
                            />
                          ))}
                          {state.cloneUrl && (
                            <Button
                              key="clone-repo"
                              label={`Clone ${shown.repository ?? "the repository"} into ${state.dir}`}
                              onPress={() => void pane.cloneAndContinue(open.id, state.dir, repo)}
                            />
                          )}
                          {state.cloneUrl && <Text dimColor>{`from ${state.cloneUrl}`}</Text>}
                          <Text dimColor>
                            {state.cloneUrl || (state.clones ?? []).length > 0
                              ? "Or edit the path above and press Continue locally."
                              : "Clone the repository there, or edit the path above and press Continue locally."}
                          </Text>
                        </Box>
                      )}
                      {extraRepositories(shown).length > 0 && (
                        <Box flexDirection="column">
                          <Text>Also in this run (check each out yourself):</Text>
                          {extraRepositories(shown).map((r, i) => {
                            const url = cloneUrlOfRepository(r);
                            return (
                              <Box key={`extra-repo-${i}`} flexDirection="column">
                                <Text mono>{checkoutLine(r)}</Text>
                                {url && <Text mono>{`git clone ${url}`}</Text>}
                              </Box>
                            );
                          })}
                        </Box>
                      )}
                      {state?.phase === "done" && state.cleanup && (
                        <Box flexDirection="column">
                          <Text>When you are done with it, remove the import:</Text>
                          <Text mono>{cleanupCommands(state.dir, state.cleanup)}</Text>
                          <Button
                            key="copy-cleanup"
                            label="Copy cleanup"
                            onPress={copyText(cleanupCommands(state.dir, state.cleanup))}
                          />
                        </Box>
                      )}
                      {state?.phase === "error" && <Text color={FAILED_COLOR}>{state.output.slice(-600)}</Text>}
                      {state?.phase === "done" && !state.command && <Text dimColor>{state.output.slice(-600)}</Text>}
                    </Box>
                  );
                })()}
              </>,
            )}
          {/* Actions: the pull request first, then the quiet ones. */}
          <Box key="actions" gap={2} alignItems="center" flexWrap="wrap">
            {prUrl && <Link href={prUrl} label={prNumber ? `Open pull request #${prNumber}` : "Open pull request"} />}
            {hasLong && (
              <Button
                key="expand"
                label={isFull ? (D ? "Show less" : "Show less (m)") : D ? "Show full text" : "Show full text (m)"}
                {...hk("m")}
                onPress={() => {
                  void update($, expanded, (current) => (current === open.id ? null : open.id));
                  // Expanding reads the rest of any field the server sent only the first page of.
                  if (!isFull && shown && Object.keys(shown.more).length > 0) void pane.loadFullText(open.id);
                }}
              />
            )}
            <Button
              key="copy-id"
              label="Copy run id"
              onPress={(press) => void $.ui.copy({ text: open.id, surface: press.surface })}
            />
            {shown?.parentRunId && !rows.some((row) => row.id === shown.parentRunId) && (
              <Button
                key="parent"
                label="Open lead run"
                onPress={() => {
                  void update($, selected, () => shown.parentRunId);
                  void pane.loadDetail(shown.parentRunId as string);
                }}
              />
            )}
          </Box>
        </Box>
      );
    }

    const active = rows.filter((row) => ACTIVE.has(row.status)).length;
    const spent = rows.reduce((sum, row) => sum + row.costUsd, 0);
    const groupToggles = await read($, groupOpen);
    const currentView = await read($, view);
    const pickedSteps = await read($, picked);
    const shown = filtered(rows, f);
    const isFiltered = f.status !== "all" || f.text.trim() !== "";
    return (
      <Box flexDirection="column" gap={1}>
        {header}
        {tabBar}
        {isDesktop ? (
          // One sentence, not tiles: the timeline below is the page's one bold element.
          <Text>
            {(() => {
              const running = rows.filter((row) => row.status === "running").length;
              const queued = rows.filter((row) => row.status === "pending").length;
              const now_ =
                running === 0 && queued === 0
                  ? "Nothing running"
                  : [running ? `${running} running` : "", queued ? `${queued} queued` : ""].filter(Boolean).join(", ");
              return `${now_}. ${usd(spent)} spent today.`;
            })()}
          </Text>
        ) : (
          <Text>
            <Text bold>{active}</Text> active · {rows.length} in the last day · {usd(spent)} spent
          </Text>
        )}
        {isDesktop ? (
          // Two button bars: the view, and which runs to show. The choice in force is the primary button.
          <Box gap={2} flexWrap="wrap" alignItems="center">
            <Box gap={1} alignItems="center">
              <Text dimColor>View</Text>
              {(["ledger", "strips"] as const).map((v) => (
                <Button
                  key={`view-${v}`}
                  label={v === "ledger" ? "Ledger" : "Strips"}
                  variant={currentView === v ? "primary" : "secondary"}
                  onPress={() => void update($, view, () => v)}
                />
              ))}
            </Box>
            <Box gap={1} alignItems="center">
              <Text dimColor>Show</Text>
              {STATUS_FILTERS.map((choice) => (
                <Button
                  key={`status-${choice.value}`}
                  label={choice.label}
                  variant={f.status === choice.value ? "primary" : "secondary"}
                  onPress={() => void update($, filter, (old): Filter => ({ ...old, status: choice.value }))}
                />
              ))}
            </Box>
          </Box>
        ) : (
          <Box gap={1} flexWrap="wrap">
            {STATUS_FILTERS.map((choice) => (
              <Button
                key={`status-${choice.value}`}
                hotkey={choice.hotkey}
                label={f.status === choice.value ? `[${choice.label}]` : choice.label}
                {...(f.status === choice.value ? {} : { dimColor: true })}
                onPress={() => void update($, filter, (old): Filter => ({ ...old, status: choice.value }))}
              />
            ))}
          </Box>
        )}
        {filterBox("Filter by agent, status, trigger, task, repository or branch", isFiltered)}
        {isFiltered && (
          <Text dimColor>
            {shown.length} of {rows.length} shown
          </Text>
        )}
        {rows.length === 0 && !status.error && <Text dimColor>No runs in the last day.</Text>}
        {rows.length > 0 && shown.length === 0 && <Text dimColor>No runs match the filter.</Text>}
        {isDesktop && currentView === "strips" && (
          // Strips: a card per pull request, its steps as a row of dots, the picked step's detail below.
          <Box flexDirection="column">
            {(() => {
              const groups = asLedger(shown, "oldest");
              const prGroups = groups.filter((group) => group.key !== "other");
              const other = groups.find((group) => group.key === "other");
              return (
                <Box flexDirection="column">
                  {prGroups.map((group) => {
                    const leads = group.rows.filter(({ depth }) => depth === 0);
                    const steps = leads.slice(-STRIP_MAX);
                    const earlier = leads.length - steps.length;
                    const activeLead = [...steps].reverse().find(({ row }) => ACTIVE.has(row.status));
                    const pickedId = pickedSteps[group.key] ?? activeLead?.row.id ?? steps[steps.length - 1]?.row.id;
                    const pickedIndex = Math.max(
                      0,
                      steps.findIndex(({ row }) => row.id === pickedId),
                    );
                    const step = steps[pickedIndex];
                    const children = step ? group.rows.filter(({ row }) => row.parentRunId === step.row.id) : [];
                    const total = group.rows.reduce((sum, { row }) => sum + row.costUsd, 0);
                    return (
                      // A faint panel with a colour bar flush on top, in the group's state colour, as the
                      // ledger's groups are (strips are drawn on the desktop only, where SVG is).
                      <Box key={`strip-${group.key}`} flexDirection="column" marginTop={1} backgroundColor={CARD_BG}>
                        {Svg && (
                          <Box key={`strip-${group.key}-bar`} paddingX={1}>
                            <Svg source={cardBarSvg(groupBarHex(group))} alt={`${groupTone(group)} group`} height={3} />
                          </Box>
                        )}
                        <Box flexDirection="column" paddingX={1} paddingTop={1} paddingBottom={1}>
                          <Box>
                            {group.url ? (
                              <Link href={group.url} label={group.label} />
                            ) : (
                              <Text bold>{group.label}</Text>
                            )}
                            <Text dimColor> {groupState(group)}</Text>
                            <Box flexGrow={1} />
                            <Text bold>{usd(total)}</Text>
                          </Box>
                          {/* A column per step: its drawing and, under it, its name as a link, so they line up. */}
                          <Box marginTop={1}>
                            {steps.map(({ row, event }, i) => {
                              const href = `https://wardby.invalid/step/${encodeURIComponent(group.key)}/${encodeURIComponent(row.id)}`;
                              const name = (stepLabel(row, event) || row.agentName).replace(/[[\]*_]/g, "");
                              const isPicked = i === pickedIndex;
                              return (
                                <Box
                                  key={`step-${row.id}`}
                                  flexDirection="column"
                                  alignItems="center"
                                  width={STRIP_CELLS}
                                  overflow="hidden"
                                >
                                  {Svg && (
                                    <Svg
                                      source={stepSvg(row.status, {
                                        isFirst: i === 0,
                                        isLast: i === steps.length - 1,
                                        isPicked,
                                        intoDone: i > 0 && steps[i - 1].row.status === "succeeded",
                                      })}
                                      alt={`${name} ${row.status.replaceAll("_", " ")}`}
                                      width={STRIP_PX}
                                      height={22}
                                    />
                                  )}
                                  <Markdown
                                    key={`step-link-${row.id}`}
                                    text={isPicked ? `**${name}**` : `[${name}](${href})`}
                                    {...(isPicked
                                      ? {}
                                      : {
                                          pressableLinks: [href],
                                          onLinkPress: () =>
                                            void update($, picked, (current) => ({ ...current, [group.key]: row.id })),
                                        })}
                                  />
                                </Box>
                              );
                            })}
                          </Box>
                          {earlier > 0 && (
                            <Markdown
                              key={`earlier-${group.key}`}
                              dimColor
                              text={`[+${earlier} earlier steps](https://wardby.invalid/view/ledger)`}
                              pressableLinks={["https://wardby.invalid/view/ledger"]}
                              onLinkPress={() => void update($, view, () => "ledger")}
                            />
                          )}
                          {step && (
                            <Box flexDirection="column" marginTop={1}>
                              <Box>
                                <Text bold>{stepName(step.row, step.event)}</Text>
                                <Text dimColor>
                                  {"  "}
                                  {ACTIVE.has(step.row.status)
                                    ? `running ${took(step.row, now)}`
                                    : `${step.row.status.replaceAll("_", " ")} in ${took(step.row, now)}`}
                                </Text>
                              </Box>
                              <Markdown
                                key={`run-${step.row.id}`}
                                text={`[${step.row.agentName.replace(/[[\]]/g, "")}](${runHref(step.row.id)}) ${ACTIVE.has(step.row.status) ? "has spent" : "spent"} ${usd(step.row.costUsd)}${step.row.budgetUsd ? ` of ${usd(step.row.budgetUsd)}` : ""}.`}
                                pressableLinks={[runHref(step.row.id)]}
                                onLinkPress={() => {
                                  void update($, selected, () => step.row.id);
                                  void pane.loadDetail(step.row.id);
                                }}
                              />
                              {children.map(({ row }) => (
                                <Markdown
                                  key={`run-${row.id}`}
                                  text={`└ ${statusMark(row.status)} [${row.agentName.replace(/[[\]]/g, "")}](${runHref(row.id)}) ${usd(row.costUsd)}`}
                                  dimColor
                                  pressableLinks={[runHref(row.id)]}
                                  onLinkPress={() => {
                                    void update($, selected, () => row.id);
                                    void pane.loadDetail(row.id);
                                  }}
                                />
                              ))}
                            </Box>
                          )}
                        </Box>
                      </Box>
                    );
                  })}
                  {other ? (
                    <Box flexDirection="column" marginTop={1}>
                      <Text dimColor>Other runs</Text>
                      {other.rows.map(({ row }) => (
                        <Box key={`other-${row.id}`}>
                          <Text bold color={statusColor(row.status)}>
                            {statusMark(row.status)}{" "}
                          </Text>
                          <Markdown
                            key={`run-${row.id}`}
                            text={`[${row.agentName.replace(/[[\]]/g, "")}](${runHref(row.id)})${!ACTIVE.has(row.status) && row.status !== "succeeded" ? `  ${row.status.replaceAll("_", " ")}` : ""}`}
                            pressableLinks={[runHref(row.id)]}
                            onLinkPress={() => {
                              void update($, selected, () => row.id);
                              void pane.loadDetail(row.id);
                            }}
                          />
                          <Box flexGrow={1} />
                          <Text dimColor>{took(row, now)}</Text>
                        </Box>
                      ))}
                    </Box>
                  ) : null}
                </Box>
              );
            })()}
          </Box>
        )}
        {isDesktop && currentView === "ledger" && (
          // The ledger: a group row per pull request, collapsible, then one line per run.
          <Box flexDirection="column">
            {asLedger(shown).map((group) => {
              const total = group.rows.reduce((sum, { row }) => sum + row.costUsd, 0);
              const isActive = group.rows.some(({ row }) => ACTIVE.has(row.status));
              // Open by default while a run is going, after a failure, and for the runs that touch no
              // pull request; finished pull requests start folded. What the person toggles wins.
              const isOpen =
                groupToggles[group.key] ?? (group.key === "other" || isActive || groupColor(group) === FAILED_COLOR);
              const toggleHref = `https://wardby.invalid/group/${encodeURIComponent(group.key)}`;
              const clean = (text: string) => text.replace(/[[\]*_]/g, "");
              /** One run as a ledger line; `withPr` adds the pull request's link (a one-run group's only line). */
              const runLine = ({ row, depth, event }: LedgerGroup["rows"][number], withPr = false) => {
                const label = depth === 0 ? stepLabel(row, event) : "└";
                const pr =
                  withPr && group.url
                    ? `  [${clean(group.label)} ↗](${group.url})`
                    : withPr
                      ? `  ${clean(group.label)}`
                      : "";
                const indent = depth > 0 ? 3 : 0;
                return (
                  <Box key={row.id} flexDirection="column" marginTop={1}>
                    {/* The status pill and the agent, "$x of $y" at the right. */}
                    <Box alignItems="center" marginLeft={indent}>
                      {pill(row.status.replaceAll("_", " "), statusTone(row.status))}
                      <Box flexGrow={1} flexShrink={1} marginLeft={1}>
                        <Markdown
                          key={`run-${row.id}`}
                          text={`${label ? `${label}  ` : ""}${openId === row.id ? "**" : ""}[${clean(row.agentName)}](${runHref(row.id)})${openId === row.id ? "**" : ""}${pr}`}
                          pressableLinks={[runHref(row.id)]}
                          onLinkPress={() => {
                            void update($, selected, () => row.id);
                            void pane.loadDetail(row.id);
                          }}
                        />
                      </Box>
                      <Text {...(budgetShare(row) >= 0.8 ? { color: budgetColor(row) } : { dimColor: true })}>
                        {costOf(row)}
                      </Text>
                    </Box>
                    {showsLastLine(row) && (
                      <Box key={`last-${row.id}`} marginLeft={indent}>
                        <Text dimColor wrap="truncate-end">
                          ↳ {row.lastLine}
                        </Text>
                      </Box>
                    )}
                    <Box marginLeft={indent}>
                      <Text dimColor wrap="truncate-end">
                        {metaOf(row, now)}
                      </Text>
                    </Box>
                    {Svg && row.budgetUsd ? (
                      <Box marginLeft={indent}>
                        <Svg
                          source={budgetSvg(row.costUsd, row.budgetUsd, 480, budgetHex(row), 3)}
                          alt={`${usd(row.costUsd)} of ${usd(row.budgetUsd)} budget`}
                          height={3}
                        />
                      </Box>
                    ) : null}
                  </Box>
                );
              };
              // Each group is a faint panel with a colour bar flush on top, in its state's wardby colour,
              // as the run detail's cards are; without SVG, the rounded border it had before.
              const groupCard = (children: unknown) =>
                Svg ? (
                  <Box key={`group-${group.key}`} flexDirection="column" marginTop={1} backgroundColor={CARD_BG}>
                    <Box key={`group-${group.key}-bar`} paddingX={1}>
                      <Svg source={cardBarSvg(groupBarHex(group))} alt={`${groupTone(group)} group`} height={3} />
                    </Box>
                    <Box flexDirection="column" paddingX={1} paddingTop={1} paddingBottom={1}>
                      {children as never}
                    </Box>
                  </Box>
                ) : (
                  <Box key={`group-${group.key}`} flexDirection="column" marginTop={1} {...GROUP_BOX}>
                    {children as never}
                  </Box>
                );
              // A pull request with one run needs no group row: one line, the pull request beside the agent.
              if (group.rows.length === 1 && group.key !== "other") {
                return groupCard(runLine(group.rows[0], true));
              }
              return groupCard(
                <>
                  {/* One line: its name (which folds it), its link, its state; the bar above says its state. */}
                  <Box alignItems="center">
                    {!Svg && (
                      <Text color={groupColor(group)} bold>
                        ▍
                      </Text>
                    )}
                    <Box flexGrow={1}>
                      <Markdown
                        key={`toggle-${group.key}`}
                        text={`**[${isOpen ? "▼" : "▶"}  ${clean(group.label)}](${toggleHref})**${group.url ? `  [↗](${group.url})` : ""}  ${groupState(group)}`}
                        pressableLinks={[toggleHref]}
                        onLinkPress={() =>
                          void update($, groupOpen, (current) => ({ ...current, [group.key]: !isOpen }))
                        }
                      />
                    </Box>
                    <Box width={8} justifyContent="flex-end">
                      <Text bold>{usd(total)}</Text>
                    </Box>
                  </Box>
                  {isOpen && group.rows.map((entry) => runLine(entry))}
                </>,
              );
            })}
          </Box>
        )}
        {!isDesktop && (
          <Box flexDirection="column">
            {(() => {
              const entries: ListEntry[] = isFiltered
                ? shown.map((row) => ({ kind: "run" as const, row, depth: 0, event: null }))
                : asChains(shown);
              let runIndex = 0;
              return entries.slice(0, Math.max(4, Math.floor(((e.viewport?.rows ?? 30) - 12) / 2) + 2)).map((entry) => {
                if (entry.kind === "heading") {
                  const name = entry.pr.startsWith("issue:") ? entry.pr.slice("issue:".length) : `PR ${entry.pr}`;
                  return (
                    <Box key={`chain-${entry.pr}`} {...(isDesktop ? { marginTop: 1 } : {})}>
                      {entry.url ? <Link href={entry.url} label={name} /> : <Text bold>{name}</Text>}
                    </Box>
                  );
                }
                const { row, depth, event } = entry;
                // Keys 1-9 open the first nine runs: in the classic terminal the keyboard is the only way in.
                const index = runIndex++;
                const hotkey = index < 9 ? String(index + 1) : undefined;
                const done = row.outcomes.map((o) => o.text).join(" · ");
                return (
                  <Box key={row.id} flexDirection="column">
                    {/* The status pill and the agent, "$x of $y" at the right. */}
                    <Box>
                      {hotkey ? <Text dimColor>{hotkey} </Text> : null}
                      {depth > 0 ? (
                        <Text dimColor>{event ? `${"   ".repeat(depth)}${event} → ` : branch(depth)}</Text>
                      ) : null}
                      {pill(row.status.replaceAll("_", " "), statusTone(row.status), statusMark(row.status))}
                      <Text> </Text>
                      <Button
                        key={`run-${row.id}`}
                        plain
                        label={row.agentName}
                        {...(hotkey ? { hotkey } : {})}
                        onPress={() => {
                          void update($, selected, () => row.id);
                          void pane.loadDetail(row.id);
                        }}
                      />
                      <Box flexGrow={1} />
                      <Text {...(budgetShare(row) >= 0.8 ? { color: budgetColor(row) } : { dimColor: true })}>
                        {" "}
                        {costOf(row)}
                      </Text>
                    </Box>
                    {showsLastLine(row) && (
                      // The server's line, as plain text: it is never markdown or a link.
                      <Box key={`last-${row.id}`}>
                        <Text dimColor wrap="truncate-end">
                          {"  "}
                          {"  ".repeat(depth)}↳ {row.lastLine}
                        </Text>
                      </Box>
                    )}
                    {/* The meta line: what started it, the task as one line, how long it ran, what it produced. */}
                    <Box>
                      <Text dimColor wrap="truncate-end">
                        {"  "}
                        {"  ".repeat(depth)}
                        {triggerLabel(row.trigger)}
                        {row.parentRunId ? " (from a lead run)" : ""}
                        {row.task ? " · " : ""}
                      </Text>
                      {row.task && taskUrl(row.task) ? (
                        // One short line: a follow-up task quotes a whole review below its first line.
                        <Link href={taskUrl(row.task) as string} label={taskLine(row.task) ?? row.task.slice(0, 90)} />
                      ) : (
                        row.task && (
                          <Text dimColor wrap="truncate-end">
                            {taskLine(row.task) ?? row.task.slice(0, 90)}
                          </Text>
                        )
                      )}
                      <Text dimColor wrap="truncate-end">
                        {" · "}
                        {took(row, now)}
                        {done ? ` · ${done}` : ""}
                      </Text>
                    </Box>
                  </Box>
                );
              });
            })()}
          </Box>
        )}
        {(() => {
          // The server's matches for the filter text beyond the day above (wardby 0.9.7+), at any date.
          const query = f.text.trim();
          if (query === "" || olderRuns.text !== query || olderRuns.state === "idle") return null;
          const day = new Set(rows.map((row) => row.id));
          const keeps = STATUS_FILTERS.find((choice) => choice.value === f.status)?.keeps ?? (() => true);
          const found = olderRuns.rows.filter((row) => !day.has(row.id) && keeps(row.status));
          return (
            <Box key="older" flexDirection="column" marginTop={1}>
              <Text weight="semibold" bold>
                Older runs
              </Text>
              {olderRuns.state === "unsupported" && (
                <Text dimColor wrap="wrap">
                  This wardby server can't search older runs (it needs 0.9.7 or later).
                </Text>
              )}
              {olderRuns.state === "error" && (
                <Text color={FAILED_COLOR} wrap="wrap">
                  Couldn't search older runs: {olderRuns.error}
                </Text>
              )}
              {olderRuns.state === "loading" && found.length === 0 && <Text dimColor>Searching…</Text>}
              {olderRuns.state === "done" && found.length === 0 && (
                <Text dimColor>No older runs match by id, agent, status, trigger, repository or branch.</Text>
              )}
              {found.map((row) => (
                <Box key={`older-${row.id}`}>
                  <Button
                    key={`older-run-${row.id}`}
                    label={`${row.agentName} · ${row.status.replaceAll("_", " ")} · ${row.startedAt.slice(0, 10)}`}
                    onPress={() => {
                      void update($, selected, () => row.id);
                      void pane.loadDetail(row.id);
                    }}
                  />
                </Box>
              ))}
              {olderRuns.next !== null && (
                <Button
                  key="older-more"
                  label={olderRuns.state === "loading" ? "Loading…" : "Load more"}
                  onPress={() => void pane.searchOlder(f.text, true)}
                />
              )}
            </Box>
          );
        })()}
      </Box>
    );
  });
};
