/**
 * list_agent_links: the caller's readable agents with their links, as flows (src/core/agent-flows.ts),
 * in one call, for the Claude Code pane's Agents tab and the admin viewer. Link facts only: no secret
 * values or names, webhook secrets, Jira account ids, JQL, writable fields, hook config or tool code. Status
 * names (trigger statuses, allowed transitions, pull request moves) are link facts and are included.
 * A sub-agent link to an agent the caller cannot read is counted in `hidden`, never named.
 */
import { buildAgentFlows, type AgentLinkFacts, type SubAgentFact } from "../../core/agent-flows.js";
import { AGENT_LINK_FACTS_SELECT, toLinkFacts } from "../../core/agent-link-facts.js";
import { stripControlSequences } from "../../core/run-steps/control-chars.js";
import { agentAccessResolver, readableAgentsWhere } from "../auth/access.js";
import { isOwnerAll, authorize } from "../auth/resource-server.js";
import type { WardbyMcpServer } from "../server.js";
import { textResult } from "./text-result.js";
import { LIVE_AGENT } from "../../core/live-agent.js";

const PROMPT_LINE_MAX = 200;

/** The prompt's first non-blank line, without terminal control sequences (a reader may draw it in a terminal). */
function firstLine(prompt: string): string {
  const line =
    stripControlSequences(prompt)
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "") ?? "";
  return line.length > PROMPT_LINE_MAX ? `${line.slice(0, PROMPT_LINE_MAX - 1)}…` : line;
}

export function registerAgentLinkTools(mcp: WardbyMcpServer): void {
  mcp.registerTool({
    name: "list_agent_links",
    permission: "agents:read",
    description:
      "The agents you can read and how they link, grouped into flows: sub-agent delegation, pull request review, " +
      "review fix rounds, document reviews routed to a router agent (routes_reviews), after-merge triggers and ticket status hand-offs (an agent that moves a Jira ticket to a status " +
      "starts the agents that trigger on it), plus each agent's entry points (mention, Jira, a status only a person sets, " +
      "schedule, webhook, manual). " +
      "notes lists each agent's MCP servers (mcp:<name>), run hooks (runHook:<event>) and tunnel hosts " +
      "(tunnel:<pattern>, tunnel:* for any public host). " +
      "Link facts only, never secrets. A link to an agent you cannot read is counted in `hidden`. " +
      "all: true covers every agent in the deployment (admins only, admin:view).",
    inputSchema: { type: "object", properties: { all: { type: "boolean" } }, additionalProperties: false },
    handler: async (args: { all?: boolean }, ctx) => {
      if (args.all === true && !ctx.operator && !isOwnerAll(ctx)) authorize(ctx, "admin:view");
      const [where, accessOf] = await Promise.all([
        args.all === true ? Promise.resolve({ ...LIVE_AGENT }) : readableAgentsWhere(ctx),
        agentAccessResolver(ctx),
      ]);
      const rows = await ctx.db.agent.findMany({
        where,
        orderBy: { name: "asc" },
        select: {
          ...AGENT_LINK_FACTS_SELECT,
          codingProfile: { select: { provider: true, repository: true, tunnelHosts: true } },
          model: true,
          budgetUsd: true,
          ownerId: true,
          reviewRouterId: true,
          router: true,
          systemPrompt: true,
          mcpServers: { select: { server: { select: { name: true } } } },
          runHooks: { where: { enabled: true }, select: { events: true } },
        },
      });
      const ids = new Set(rows.map((r) => r.id));
      const edgeRows = await ctx.db.agentSubAgent.findMany({
        where: { OR: [{ parentAgentId: { in: [...ids] } }, { childAgentId: { in: [...ids] } }] },
        select: { parentAgentId: true, childAgentId: true, boundName: true },
      });
      const subAgents: SubAgentFact[] = [];
      const hiddenAgents = new Set<string>();
      let hiddenEdges = 0;
      for (const e of edgeRows) {
        const parentSeen = ids.has(e.parentAgentId);
        const childSeen = ids.has(e.childAgentId);
        if (parentSeen && childSeen)
          subAgents.push({ parentId: e.parentAgentId, childId: e.childAgentId, boundName: e.boundName });
        else {
          hiddenEdges++;
          hiddenAgents.add(parentSeen ? e.childAgentId : e.parentAgentId);
        }
      }
      // A routes_reviews link to a router the caller cannot read is counted, never named.
      for (const r of rows)
        if (r.reviewRouterId && !ids.has(r.reviewRouterId)) {
          hiddenEdges++;
          hiddenAgents.add(r.reviewRouterId);
        }
      const facts: AgentLinkFacts[] = rows.map((r) => ({
        ...toLinkFacts(r),
        reviewRouterId: r.reviewRouterId,
        router: r.router,
      }));
      const flows = buildAgentFlows(facts, subAgents);
      return textResult({
        agents: rows.map((r, i) => ({
          id: r.id,
          name: r.name,
          kind: r.kind,
          codingProvider: r.codingProfile?.provider ?? null,
          model: r.model,
          budgetUsd: Number(r.budgetUsd),
          access: accessOf(r),
          budgetGroup: r.budgetGroup,
          promptFirstLine: firstLine(r.systemPrompt),
          entry: flows.entries[r.id],
          repositories: facts[i].repositories,
          notes: [
            ...r.mcpServers.map((m) => `mcp:${m.server.name}`),
            // Per-agent tunnel hosts (#627): which agents' runs can reach the internet, and where.
            ...(r.codingProfile?.tunnelHosts ?? []).map((pattern) => `tunnel:${pattern}`),
            ...[...new Set(r.runHooks.flatMap((h) => (h.events.length === 0 ? ["all"] : h.events)))]
              .sort()
              .map((ev) => `runHook:${ev}`),
          ],
        })),
        edges: flows.edges,
        flows: flows.flows,
        unlinked: flows.unlinked,
        hidden: { agents: hiddenAgents.size, edges: hiddenEdges },
      });
    },
  });
}
