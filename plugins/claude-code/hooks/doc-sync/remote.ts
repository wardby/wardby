// The wardby MCP tools the sync calls, typed, over the pane's Call (parseResult over $.mcp.call). A failure
// becomes a RemoteError that holds only a code: the server's error text, which may echo what was sent, never
// leaves this file.

/** register.tsx's Call: the tool's result parsed as JSON; a failure throws "<tool>: <the server's text>". */
export type Call = (tool: string, args: Record<string, unknown>) => Promise<unknown>;

/**
 * The error codes the sync reads or shows. Any other error reads as "error": an MCP error's text may hold
 * what the request carried, so nothing from it is shown that isn't one of these fixed words.
 */
const KNOWN_CODES = new Set([
  "document_access_denied",
  "document_agent_unavailable",
  "document_base_unavailable",
  "document_format_mismatch",
  "document_in_other_set",
  "document_link_busy",
  "document_locked",
  "document_not_found",
  "document_not_in_set",
  "document_owner_invalid",
  "document_review_state_invalid",
  "document_set_approved",
  "document_set_invalid",
  "document_set_not_found",
  "document_set_owner_mismatch",
  "document_set_plan",
  "document_set_router_conflict",
  "document_too_large",
  "document_transfer_agent_unavailable",
  "document_transfer_set_name_taken",
  "document_version_conflict",
  "document_version_not_found",
  "invalid_arguments",
  "invalid_request",
  "issue_not_tracked",
  "review_router_invalid",
  "work_not_found",
]);

/**
 * A failed call: `code` (and the message) is one of KNOWN_CODES, "agent_unavailable", "error", "bad_reply",
 * "unreachable" or "refused_by_auto_mode".
 */
export class RemoteError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "RemoteError";
  }
}

/**
 * The MCP client's own errors for a call that got no answer, as Claude Code returns them in an error result:
 * -32000 the connection closed, -32001 the request timed out. Other -32xxx codes (invalid params, method not
 * found, internal error) are the server's answer.
 */
const TRANSPORT_ERROR = /^MCP error -3200[01]\b/;

/** Auto mode refused the call before it left Claude Code (the pane reads it the same way). */
const AUTO_MODE = /auto mode/i;

/** A writer agent the server can't find, or the person has no access to: its text starts `Agent "<id>"`. */
const AGENT_UNAVAILABLE = /^Agent "[^"\n]*"(?: not found\b|: you have no access\b)/;

/**
 * The code of a failed call of `tool`. parseResult throws "<tool>: <text>" for the server's answer; its
 * text starts with the code ("document_locked", "document_version_conflict: the current version is v3").
 * Auto mode refusing the call is "refused_by_auto_mode". A call that got no answer ($.mcp.call rejecting: no
 * server, no connection; or the client's own connection-closed or timed-out error) is "unreachable".
 */
export function errorCode(tool: string, error: unknown): string {
  if (error instanceof RemoteError) return error.code;
  const message = error instanceof Error ? error.message : "";
  if (AUTO_MODE.test(message)) return "refused_by_auto_mode";
  if (!message.startsWith(`${tool}: `)) return "unreachable";
  const text = message.slice(tool.length + 2);
  if (TRANSPORT_ERROR.test(text)) return "unreachable";
  // The server words a writer agent that is gone, or that the person can't use, as plain text with no code:
  // `Agent "<id>" not found.` and `Agent "<id>": you have no access to this agent …`. The id is not kept.
  if (AGENT_UNAVAILABLE.test(text)) return "agent_unavailable";
  const code = /^[a-z_]+/.exec(text)?.[0] ?? "";
  return KNOWN_CODES.has(code) ? code : "error";
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const whole = (value: unknown): number | null =>
  Number.isInteger(value) && (value as number) >= 1 ? (value as number) : null;

/** A document's page: the url the server gave, else its path, else /d/<id>. */
const pageOf = (reply: Record<string, unknown>, documentId: string): string =>
  text(reply.url) ?? text(reply.pagePath) ?? text(reply.path) ?? `/d/${documentId}`;

export type CreatedDocument = {
  documentId: string;
  /** The set it joined; null when the server refused the join (setRefused) or named none. */
  set: { id: string; name: string; created: boolean } | null;
  url: string;
};

/** One of the person's documents as list_documents gives it: its last change, review state and page. */
export type ListedDocument = {
  updatedAt: string;
  reviewState: string | null;
  url: string;
  /**
   * The writer agent the document is linked to; null for none. Undefined when the row has no `agentId` at all
   * (a server before list_documents carried it): what Wardby has is then unknown, not "none".
   */
  agentId: string | null | undefined;
};

/** A set as add_to_set (or create_document) answers it: whether this call started it. */
export type JoinedSet = { id: string; name: string; created: boolean };

/** A document's state: its newest version, its review state ("draft", "approved", …; null if not given) and page. */
export type DocumentState = { currentVersion: number; reviewState: string | null; url: string };

const WRAP_OPEN = "<untrusted_tool_output>\nTitle: ";
const WRAP_CLOSE = "\n</untrusted_tool_output>";

/**
 * The Markdown inside get_document's documentText: "<untrusted_tool_output>\nTitle: <title>\n\n<markdown>\n
 * </untrusted_tool_output>", with the frame and the title taken off. Null when the text isn't in that frame.
 */
export function unwrapDocumentText(documentText: string): string | null {
  if (!documentText.startsWith(WRAP_OPEN) || !documentText.endsWith(WRAP_CLOSE)) return null;
  const inner = documentText.slice(WRAP_OPEN.length, documentText.length - WRAP_CLOSE.length);
  const body = inner.indexOf("\n\n");
  return body < 0 ? null : inner.slice(body + 2);
}

/**
 * Whether unwrapped text holds a fence-like tag the server made inert ("&lt;untrusted…", "&lt;run_task"):
 * Wardby stores "<" there, so the text isn't what Wardby holds and must not be written as if it were.
 */
export function isNeutralised(markdown: string): boolean {
  return /&lt;[\s/\\]*(untrusted|run)/i.test(markdown);
}

/** The sync's calls on one wardby server. */
export function remoteOf(call: Call) {
  async function run(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    let reply: unknown;
    try {
      reply = await call(tool, args);
    } catch (error) {
      throw new RemoteError(errorCode(tool, error));
    }
    if (!isRecord(reply)) throw new RemoteError("bad_reply");
    return reply;
  }

  /** A tool that answers a list: its rows (anything that isn't a row is dropped). */
  async function runList(tool: string): Promise<Record<string, unknown>[]> {
    let reply: unknown;
    try {
      reply = await call(tool, {});
    } catch (error) {
      throw new RemoteError(errorCode(tool, error));
    }
    if (!Array.isArray(reply)) throw new RemoteError("bad_reply");
    return reply.filter(isRecord);
  }

  return {
    /**
     * A new read-only Markdown document, in the set `set` names (an id, or a name); in none when `set` is left out.
     * `ownerId` goes only on the document that starts a set: a team's principal id or the person's own.
     * `agentId` is the writer agent, on every new document.
     */
    async createDocument(args: {
      title: string;
      markdown: string;
      readOnly: true;
      set?: string;
      ownerId?: string;
      agentId?: string;
    }): Promise<CreatedDocument> {
      const reply = await run("create_document", args);
      const documentId = text(reply.documentId);
      if (!documentId) throw new RemoteError("bad_reply");
      const set = isRecord(reply.set) ? reply.set : null;
      const setId = text(set?.id);
      return {
        documentId,
        set: set && setId ? { id: setId, name: text(set.name) ?? args.set ?? "", created: set.created === true } : null,
        url: pageOf(reply, documentId),
      };
    },

    /** The person: their principal id, the name shown for it, and the ids of their teams. */
    async whoami(): Promise<{ id: string; name: string; teamIds: string[] }> {
      const reply = await run("whoami", {});
      const principal = isRecord(reply.principal) ? reply.principal : null;
      const id = text(principal?.id);
      if (!id) throw new RemoteError("bad_reply");
      const teamIds = Array.isArray(reply.teamIds) ? reply.teamIds.filter((t): t is string => text(t) !== null) : [];
      return { id, name: text(principal?.name) ?? "you", teamIds };
    },

    /**
     * The person's teams: `principalId` is the owner id a document takes, `id` the team's own. Only id, name and
     * whether it is the person's personal team are kept.
     */
    async listTeams(): Promise<{ id: string; principalId: string; name: string; personal: boolean }[]> {
      const out: { id: string; principalId: string; name: string; personal: boolean }[] = [];
      for (const row of await runList("list_teams")) {
        const id = text(row.id);
        const principalId = text(row.principalId);
        const name = text(row.name);
        if (id && principalId && name) out.push({ id, principalId, name, personal: row.personal === true });
      }
      return out;
    },

    /**
     * The native agents the person can run that may write documents: `list_agents` rows of kind native, with
     * documentTools access "write", and an access of execute or more. Only id, name and ownerId are kept: the rest
     * of a row (its system prompt, its tools) never leaves this file.
     */
    async listWriterAgents(): Promise<{ id: string; name: string; ownerId: string }[]> {
      const out: { id: string; name: string; ownerId: string }[] = [];
      for (const row of await runList("list_agents")) {
        const id = text(row.id);
        const name = text(row.name);
        const ownerId = text(row.ownerId);
        const tools = isRecord(row.documentTools) ? row.documentTools : null;
        const canRun = row.access === "execute" || row.access === "write" || row.access === "owner";
        if (id && name && ownerId && row.kind === "native" && tools?.access === "write" && canRun) {
          out.push({ id, name, ownerId });
        }
      }
      return out;
    },

    /**
     * Puts documents (at most 50) in the set `set` names (an id, or a name), starting it if none has the name.
     */
    async addToSet(args: { documentIds: string[]; set: string }): Promise<JoinedSet> {
      const reply = await run("add_to_set", args);
      const set = isRecord(reply.set) ? reply.set : null;
      const id = text(set?.id);
      if (!set || !id) throw new RemoteError("bad_reply");
      return { id, name: text(set.name) ?? args.set, created: set.created === true };
    },

    /** Takes the document out of its set; `setDeleted` when that left the set empty, and Wardby deleted it. */
    async removeFromSet(documentId: string): Promise<{ setId: string | null; setDeleted: boolean }> {
      const reply = await run("remove_from_set", { documentId });
      return { setId: text(reply.setId), setDeleted: reply.setDeleted === true };
    },

    /** Puts the set on a tracked issue (`jira:KEY-1`, `github:owner/repo#1`). */
    async attachIssue(args: { setId: string; issue: string }): Promise<void> {
      const reply = await run("attach_issue", args);
      if (reply.attached !== true) throw new RemoteError("bad_reply");
    },

    /**
     * Links the document to the writer agent `agentId`, or takes its writer agent away (null). Refused with
     * document_link_busy while a comment thread is being sent, and document_agent_unavailable when the document's
     * owner can't run the agent.
     */
    async linkWriterAgent(args: { documentId: string; agentId: string | null }): Promise<void> {
      await run(
        "link_document",
        args.agentId === null
          ? { documentId: args.documentId, unlink: true }
          : { documentId: args.documentId, agentId: args.agentId },
      );
    },

    /**
     * Moves the set `documentId` is in (with every document of it) to the owner `ownerId`: the person's own id, or a
     * team's principalId. Refused with document_transfer_agent_unavailable when the new owner can't run a writer
     * agent of the set, document_transfer_set_name_taken when it has a set of that name, and
     * document_owner_invalid when the person can't act for it.
     */
    async transferSet(args: { documentId: string; ownerId: string }): Promise<void> {
      await run("transfer_resource", { kind: "document", id: args.documentId, ownerId: args.ownerId });
    },

    /** Takes the set off an issue. */
    async detachIssue(args: { setId: string; issue: string }): Promise<void> {
      await run("detach_issue", args);
    },

    /** The document's current version number, review state and page, without its text. */
    async getDocumentState(documentId: string): Promise<DocumentState> {
      const reply = await run("get_document", { documentId, omitContent: true });
      const currentVersion = whole(reply.currentVersion);
      if (currentVersion === null) throw new RemoteError("bad_reply");
      return { currentVersion, reviewState: text(reply.reviewState), url: pageOf(reply, documentId) };
    },

    /** Version `versionNumber`'s Markdown, unwrapped; null when the reply's text isn't in the expected frame. */
    async getVersionText(documentId: string, versionNumber: number): Promise<string | null> {
      const reply = await run("get_document", { documentId, versionNumber });
      if (whole(reply.number) !== versionNumber || typeof reply.documentText !== "string") {
        throw new RemoteError("bad_reply");
      }
      return unwrapDocumentText(reply.documentText);
    },

    /**
     * The person's own documents, newest first (at most the server's 200): each one's last change (`updatedAt`)
     * and page. A document not listed is not known to be unchanged.
     */
    async listOwnDocuments(): Promise<Map<string, ListedDocument>> {
      const reply = await run("list_documents", { ownedOnly: true });
      const rows: unknown[] = Array.isArray(reply.documents) ? reply.documents : [];
      const out = new Map<string, ListedDocument>();
      for (const row of rows) {
        if (!isRecord(row)) continue;
        const documentId = text(row.documentId);
        const updatedAt = text(row.updatedAt);
        if (!documentId || !updatedAt) continue;
        out.set(documentId, {
          updatedAt,
          reviewState: text(row.reviewState),
          url: pageOf(row, documentId),
          agentId: "agentId" in row ? text(row.agentId) : undefined,
        });
      }
      return out;
    },

    /**
     * Archives the document (`archived` true) or unarchives it (false). An unarchived document returns to the
     * review state it had before. Archiving one that is archived, or the reverse, answers
     * document_review_state_invalid.
     */
    async archiveDocument(documentId: string, archived: boolean): Promise<void> {
      await run("archive_document", { documentId, archived });
    },

    /** Stores `markdown` as the version after `baseNumber`; resolves the stored version's number. */
    async publishVersion(args: { documentId: string; baseNumber: number; markdown: string }): Promise<number> {
      const reply = await run("publish_version", args);
      const number = whole(reply.number);
      if (number === null) throw new RemoteError("bad_reply");
      return number;
    },
  };
}

export type Remote = ReturnType<typeof remoteOf>;
