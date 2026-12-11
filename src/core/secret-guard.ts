import type { PrismaClient } from "#prisma";
import { MIN_REDACTABLE_SECRET_LENGTH, redactExactSecretValues, withEscapedForms } from "./secret-spans.js";
import { buildSecretsAccessor } from "./secrets.js";
import { consoleRedactionValues } from "../sandbox/secret-broker.js";
import { mcpNamedSecretValues } from "./mcp-tools.js";

export interface NamedSecretValues {
  name: string;
  values: string[];
}

type SecretGuardCipher = Parameters<typeof buildSecretsAccessor>[1];
type SecretGuardDb = Parameters<typeof buildSecretsAccessor>[2] &
  Pick<PrismaClient, "agentSecret" | "agentMcpServer" | "secret">;

/**
 * Every secret attached to the agent (readable and brokered), and every secret of an MCP server
 * attached to it (named `mcp:<server>/<secret>`), with every form to look for. Rejects if any read fails.
 */
export async function loadAgentSecretValues(
  db: SecretGuardDb,
  cipher: SecretGuardCipher,
  agentId: string,
): Promise<NamedSecretValues[]> {
  const [rows, mcp] = await Promise.all([
    db.agentSecret.findMany({ where: { agentId }, select: { boundName: true } }),
    mcpNamedSecretValues(db, cipher, agentId),
  ]);
  const accessor = buildSecretsAccessor(agentId, cipher, db);
  const own = await Promise.all(
    rows.map(async ({ boundName }) => {
      // Read as stored: building a redaction list never refreshes, and never fails on an OAuth status.
      const entry = await accessor.storedEntry!(boundName);
      return { name: boundName, values: entry ? withEscapedForms(consoleRedactionValues(entry)) : [] };
    }),
  );
  return [...own, ...mcp];
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
}

/** The sorted, unique names of the secrets whose value occurs anywhere in `value`. */
export function secretNamesIn(value: unknown, named: readonly NamedSecretValues[]): string[] {
  const text = textOf(value);
  const hits = new Set<string>();
  for (const { name, values } of named) {
    if (values.some((v) => v.length >= MIN_REDACTABLE_SECRET_LENGTH && text.includes(v))) hits.add(name);
  }
  return [...hits].sort();
}

const MAX_MESSAGE_LENGTH = 1000;
const MCP_SECRET_PREFIX = "mcp:";

function refusal(names: readonly string[], listed: number): string {
  const shown = names.slice(0, listed).map((n) => JSON.stringify(n));
  const more = names.length - listed;
  const list = shown.join(", ") + (more > 0 ? `, and ${more} more` : "");
  const noun = names.length > 1 ? "secrets" : "secret";
  const head = `secret_in_value: not stored. The value contains the value of ${noun} ${list} attached to this agent, and secret values are never stored.`;
  // An MCP server's secret (`mcp:<server>/<secret>`) is not readable by the agent, so it gets no secrets.get hint.
  const readable = names.find((n) => !n.startsWith(MCP_SECRET_PREFIX));
  const mcpNote = names.some((n) => n.startsWith(MCP_SECRET_PREFIX))
    ? " A name starting with mcp: is an MCP server's secret: it is used only by that server's tools and can't be stored or read."
    : "";
  if (readable === undefined) return head + mcpNote;
  const first = JSON.stringify(readable);
  return `${head} Store the secret's name instead and read it when you need it: secrets.get(${first}), or fetch(url, { secrets: [${first}] }) if it is brokered.${mcpNote}`;
}

/** The agent-visible refusal: names the secrets, never a value. At most 1000 characters. */
export function secretInValueMessage(names: readonly string[]): string {
  let listed = names.length;
  while (listed > 1 && refusal(names, listed).length > MAX_MESSAGE_LENGTH) listed--;
  return refusal(names, listed);
}

export const SECRET_CHECK_UNAVAILABLE_MESSAGE =
  "secret_check_unavailable: not stored. The agent's secrets could not be read to check this value; try again.";

export const WITHHELD_TEXT_NOTICE = "[withheld: this text could not be checked for secret values]";

export class SecretInValueError extends Error {
  readonly code = "secret_in_value";
  readonly secretNames: string[];
  constructor(names: readonly string[]) {
    super(secretInValueMessage(names));
    this.name = "SecretInValueError";
    this.secretNames = [...names];
  }
}

export class SecretCheckUnavailableError extends Error {
  readonly code = "secret_check_unavailable";
  constructor() {
    super(SECRET_CHECK_UNAVAILABLE_MESSAGE);
    this.name = "SecretCheckUnavailableError";
  }
}

/** `text` with every value of every named secret masked. */
export function maskNamedSecrets(text: string, named: readonly NamedSecretValues[]): string {
  return redactExactSecretValues(
    text,
    named.flatMap((n) => n.values),
  );
}

export interface SecretWriteGuard {
  assertNoSecrets(agentId: string, value: unknown): Promise<void>;
}

/** Refuses a value holding an attached secret's value; fails closed when the secrets cannot be read. */
export function createSecretWriteGuard(source: {
  load(agentId: string): Promise<NamedSecretValues[]>;
}): SecretWriteGuard {
  return {
    async assertNoSecrets(agentId, value) {
      let named: NamedSecretValues[];
      try {
        named = await source.load(agentId);
      } catch {
        throw new SecretCheckUnavailableError();
      }
      const names = secretNamesIn(value, named);
      if (names.length > 0) throw new SecretInValueError(names);
    },
  };
}

export function createDbSecretWriteGuard(db: SecretGuardDb, cipher: SecretGuardCipher): SecretWriteGuard {
  return createSecretWriteGuard({ load: (id) => loadAgentSecretValues(db, cipher, id) });
}

/**
 * Built-in tools whose arguments become text on a host, so their arguments are masked before
 * the call. Review host: repo_publish_review (summary, body, inline comment bodies), repo_comment
 * (body). Jira: jira_comment and jira_edit_own_comment (body), jira_update_fields (labels,
 * components, priority, custom fields), jira_create_issue (summary, description, labels,
 * components, custom fields, fingerprint), jira_set_property (a stored value), jira_transition
 * (toStatus, which Jira may echo in an error). A notifier agent's message_owner (text, sent as a direct
 * message). Read tools and jira_link_issues (a link type name checked against an allowlist) are left out.
 */
export const POSTING_TOOL_NAMES: ReadonlySet<string> = new Set([
  "repo_publish_review",
  "repo_comment",
  "jira_comment",
  "jira_edit_own_comment",
  "jira_update_fields",
  "jira_create_issue",
  "jira_set_property",
  "jira_transition",
  "message_owner",
]);
