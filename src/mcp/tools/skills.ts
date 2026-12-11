/**
 * Registered agent skills over Wardby's own MCP (docs/skills.md): register the SKILL.md files of a
 * public GitHub repository at one pinned commit, attach chosen ones to a Claude Code coding agent, and
 * detach or delete them. The content is read once, at register time (src/core/skills.ts). Lists and
 * get_agent show names only; get_skill returns the content to the owner. Skills are owner-only in this
 * version: there is no grant type for them, so nothing is shared. Logs carry ids and names, never content.
 *
 * shortcut: no WARDBY_SKILLS mode switch and no sharing; add them when an operator asks.
 */
import { removeSolutionGroupMemberships } from "../../core/solution-groups.js";
import { z } from "zod";
import { Prisma, type PrismaClient } from "#prisma";
import { logger } from "../../core/logger.js";
import { isCodexCoding } from "../../core/mcp-tools.js";
import { deleteGrantsFor, ownerCanUseSkill } from "../../core/grants.js";
import { assertSkillName, fetchSkills, parseSkillSource, SkillError, type SkillFile } from "../../core/skills.js";
import {
  OWNER_ID_PROP,
  assertAgentAccess,
  requireAgentAccess,
  requireBindable,
  resolveCreateOwner,
} from "../auth/access.js";
import { readableSkillsWhere, requireSkillAccess } from "../auth/ownership.js";
import type { McpRequestContext } from "../context.js";
import { McpError } from "../errors.js";
import type { WardbyMcpServer } from "../server.js";
import { textResult } from "./text-result.js";
import { liveAgentWhere } from "../../core/live-agent.js";

const skillsLog = logger.child({ module: "mcp-skills" });

type SkillRecord = {
  id: string;
  ownerId: string;
  name: string;
  sourceUrl: string;
  commitSha: string;
  files: unknown;
  snapshotAt: Date;
};

const filesOf = (skill: { files: unknown }) => skill.files as SkillFile[];

function audit(ctx: McpRequestContext, action: string, skill: { id: string; name: string }): void {
  skillsLog.info(
    { event: `skill.${action}`, skillId: skill.id, name: skill.name, by: ctx.principal.id },
    "skill changed",
  );
}

function parse<Output>(schema: z.ZodType<Output, unknown>, label: string, value: unknown): Output {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const details = result.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
  throw new McpError(400, `Invalid ${label}: ${details}`);
}

/** Source problems → 400, an unreachable source → 502. */
async function mapped<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof SkillError)
      throw new McpError(err.code === "unreachable" ? 502 : 400, `${err.code}: ${err.message}`);
    throw err;
  }
}

function skillView(skill: SkillRecord) {
  return {
    id: skill.id,
    name: skill.name,
    ownerId: skill.ownerId,
    sourceUrl: skill.sourceUrl,
    commitSha: skill.commitSha,
    skillNames: filesOf(skill).map((f) => f.name),
    snapshotAt: skill.snapshotAt,
  };
}

/** get_agent's skills field: each attachment with the skill directory names it loads. Never the content. */
export async function agentSkillViews(db: Pick<PrismaClient, "agentSkill">, agentId: string) {
  const rows = await db.agentSkill.findMany({
    where: { agentId },
    include: { skill: { select: { id: true, name: true } } },
    orderBy: [{ createdAt: "asc" }, { skillId: "asc" }],
  });
  return rows.map((row) => ({ skillId: row.skill.id, name: row.skill.name, skillNames: row.skillNames }));
}

const Id = z.string().min(1).max(64);
const RegisterSchema = z
  .object({
    name: z.string().max(64),
    url: z.string().max(2048),
    commitSha: z.string().max(64),
    ownerId: z.string().min(1).max(128).optional(),
  })
  .strict();
const IdSchema = z.object({ id: Id }).strict();
const AttachSchema = z
  .object({ agentId: Id, skillId: Id, skillNames: z.array(z.string().min(1).max(64)).min(1).max(50).optional() })
  .strict();
const DetachSchema = z.object({ agentId: Id, skillId: Id }).strict();

const ID_ONLY = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: { type: "string" } },
};

export function registerSkillTools(mcp: WardbyMcpServer, options: { fetchImpl?: typeof fetch } = {}): void {
  const fetchImpl = options.fetchImpl ?? fetch;

  mcp.registerTool({
    name: "register_skill",
    permission: "tools:write",
    description:
      "Register agent skills from a public GitHub repository at one pinned commit. Wardby reads every skills/<name>/SKILL.md and .claude/skills/<name>/SKILL.md once, now, and saves them; they are never fetched again. Only SKILL.md files are saved: a skill's scripts and other files are not delivered to runs. name (lower-case letters, digits, _ or -, up to 32) is yours and prefixes the skill directories agents see. url is https://github.com/<owner>/<repo>; commitSha is the full 40-character commit.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["name", "url", "commitSha"],
      properties: {
        name: { type: "string" },
        url: { type: "string", description: "https://github.com/<owner>/<repo>" },
        commitSha: { type: "string", description: "The full 40-character lower-case commit SHA." },
        ownerId: OWNER_ID_PROP,
      },
    },
    handler: async (rawArgs: unknown, ctx) => {
      const input = parse(RegisterSchema, "register_skill arguments", rawArgs);
      const files = await mapped(async () => {
        assertSkillName(input.name);
        return fetchSkills(parseSkillSource(input.url, input.commitSha), fetchImpl);
      });
      const ownerId = await resolveCreateOwner(ctx, input.ownerId);
      const taken = () => new McpError(409, `You already have a skill named "${input.name}".`);
      if (await ctx.db.skill.findUnique({ where: { ownerId_name: { ownerId, name: input.name } } })) throw taken();
      let skill: SkillRecord;
      try {
        skill = await ctx.db.skill.create({
          data: {
            ownerId,
            name: input.name,
            sourceUrl: input.url,
            commitSha: input.commitSha,
            files: files as unknown as Prisma.InputJsonValue,
          },
        });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw taken();
        throw err;
      }
      audit(ctx, "register", skill);
      return textResult(skillView(skill));
    },
  });

  mcp.registerTool({
    name: "list_skills",
    permission: "agents:read",
    description:
      "Skills you own or were granted read on: id, name, source, pinned commit and the skill names each holds. No content.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    handler: async (_rawArgs: unknown, ctx) => {
      const rows = await ctx.db.skill.findMany({
        where: await readableSkillsWhere(ctx),
        orderBy: [{ name: "asc" }, { id: "asc" }],
      });
      return textResult({ skills: rows.map(skillView) });
    },
  });

  mcp.registerTool({
    name: "get_skill",
    permission: "agents:read",
    description: "A skill you can read, with the saved SKILL.md content of each skill it holds.",
    inputSchema: ID_ONLY,
    handler: async (rawArgs: unknown, ctx) => {
      const { id } = parse(IdSchema, "get_skill arguments", rawArgs);
      const skill = await requireSkillAccess(ctx, id, "read");
      return textResult({ ...skillView(skill), files: filesOf(skill) });
    },
  });

  mcp.registerTool({
    name: "delete_skill",
    permission: "tools:write",
    description: "Owner only: delete a registered skill. It is detached from every agent it was attached to.",
    inputSchema: ID_ONLY,
    handler: async (rawArgs: unknown, ctx) => {
      const { id } = parse(IdSchema, "delete_skill arguments", rawArgs);
      const skill = await requireSkillAccess(ctx, id, "owner");
      await ctx.db.$transaction(async (tx) => {
        await removeSolutionGroupMemberships(tx, "skill", id);
        await tx.skill.delete({ where: { id } });
        await deleteGrantsFor(tx, "skill", id);
      });
      audit(ctx, "delete", skill);
      return textResult({ deleted: id });
    },
  });

  mcp.registerTool({
    name: "attach_skill",
    permission: "tools:write",
    description:
      "Agent owner only: load a skill you own or hold use on into every run of a Claude Code coding agent. skillNames picks skill directories from the source (default: all of them); re-attaching replaces the set. Only SKILL.md is loaded, as untrusted guidance, from <name>-<skill>/SKILL.md; a repository skill of the same name wins. Needs native mode (codingProfile.claudeBareMode false; a workflow agent already is native): in bare mode a skill is listed by its path in the checkout, where a registered skill does not exist. Codex and native agents are refused.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["agentId", "skillId"],
      properties: {
        agentId: { type: "string" },
        skillId: { type: "string" },
        skillNames: { type: "array", items: { type: "string" } },
      },
    },
    handler: async (rawArgs: unknown, ctx) => {
      const input = parse(AttachSchema, "attach_skill arguments", rawArgs);
      await ctx.db.$transaction(async (tx) => {
        const { agent } = await assertAgentAccess(
          ctx,
          await tx.agent.findUnique({ where: liveAgentWhere({ id: input.agentId }) }),
          input.agentId,
          "read",
          tx,
        );
        // An attachment shapes what the agent does: strict owner only.
        await requireBindable(ctx, agent, tx);
        // The agent's owner must be able to use the skill: its own, or one shared with use.
        const skill = await requireSkillAccess(ctx, input.skillId, "use", tx);
        if (!(await ownerCanUseSkill(tx, agent.ownerId, skill))) {
          throw new McpError(403, `Skill "${skill.id}": the agent's owner needs use access to attach it.`);
        }
        const profile =
          agent.kind === "coding"
            ? await tx.codingAgentProfile.findUnique({
                where: { agentId: agent.id },
                select: { provider: true, claudeBareMode: true, workflowName: true },
              })
            : null;
        // Fails closed: a native agent, a coding agent with no profile, or any provider but claude-code is refused.
        if (agent.kind !== "coding" || isCodexCoding(profile?.provider)) {
          throw new McpError(400, "Skills load only into Claude Code coding agents.");
        }
        // Bare mode (the default) lists a skill by its path in the checkout, where a registered skill's
        // file does not exist, so its body would never reach the model. A workflow run is always native.
        if (profile?.claudeBareMode !== false && !profile?.workflowName) {
          throw new McpError(
            400,
            "Registered skills need Claude Code's native mode: set codingProfile.claudeBareMode to false on the agent, then attach the skill.",
          );
        }
        const held = filesOf(skill).map((f) => f.name);
        const names = input.skillNames ?? held;
        const unknown = names.filter((n) => !held.includes(n));
        if (unknown.length > 0) {
          throw new McpError(400, `Not in skill "${skill.name}": ${unknown.join(", ")}. It holds: ${held.join(", ")}.`);
        }
        const skillNames = [...new Set(names)];
        await tx.agentSkill.upsert({
          where: { agentId_skillId: { agentId: agent.id, skillId: skill.id } },
          create: { agentId: agent.id, skillId: skill.id, skillNames, attachedById: ctx.principal.id },
          update: { skillNames, attachedById: ctx.principal.id },
        });
      });
      return textResult({ attached: true });
    },
  });

  mcp.registerTool({
    name: "detach_skill",
    permission: "tools:write",
    description: "Agent owner only: stop loading a registered skill into an agent's runs.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["agentId", "skillId"],
      properties: { agentId: { type: "string" }, skillId: { type: "string" } },
    },
    handler: async (rawArgs: unknown, ctx) => {
      const input = parse(DetachSchema, "detach_skill arguments", rawArgs);
      await requireAgentAccess(ctx, input.agentId, "owner");
      const { count } = await ctx.db.agentSkill.deleteMany({
        where: { agentId: input.agentId, skillId: input.skillId },
      });
      return textResult({ detached: count > 0 });
    },
  });
}
