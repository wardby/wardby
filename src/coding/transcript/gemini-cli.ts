/**
 * Gemini CLI session files (~/.gemini/tmp/<project>/chats/session-*.jsonl), as `gemini --resume` needs
 * them: recorded with the pinned CLI in fixtures/gemini-session-0.70.0.jsonl (session-store.docker.test.ts).
 * The file is an append log: a header record, `user` and `gemini` message records, and `$set` / `$patch`
 * update records. The format is the CLI's own and changes between versions, so kept records are kept whole.
 *
 * Only known record types are kept, so a new type is dropped until it is reviewed. Dropped: lines that
 * are not one JSON object (a torn last line), and the CLI's first user record, the one carrying
 * `<session_context>` (date, OS, the HOME tmp path and the workspace file tree: the pod's environment,
 * as claude-code.ts drops its own). Update records that target that record are dropped with it. Records
 * here are not linked by parent ids, so nothing needs relinking. A file that never names the session is
 * not this session's. Redaction happens after this, by exact value (redact-json.ts).
 *
 * Keep this file import-free, erasable TypeScript (types only), so a worker image can run it as is.
 */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEPT_TYPES = new Set(["user", "gemini"]);
const CONTEXT_MARKER = "<session_context>";

type JsonRecord = Record<string, unknown>;

export interface SanitizedGeminiTranscript {
  sessionId: string;
  lines: string[];
}

function isObject(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The CLI's first user record: its first text part opens with the session context. */
function isSessionContext(record: JsonRecord): boolean {
  if (record.type !== "user") return false;
  const content = record.content;
  if (typeof content === "string") return content.trimStart().startsWith(CONTEXT_MARKER);
  if (!Array.isArray(content)) return false;
  return content.some(
    (part) => isObject(part) && typeof part.text === "string" && part.text.trimStart().startsWith(CONTEXT_MARKER),
  );
}

/** The session header: names the session, has no message type and is not an update. */
function isHeader(record: JsonRecord): boolean {
  return typeof record.sessionId === "string" && record.type === undefined && typeof record.projectHash === "string";
}

export function sanitizeGeminiTranscript(jsonl: string, sessionId: string): SanitizedGeminiTranscript | null {
  if (!SESSION_ID.test(sessionId)) return null;
  const records: JsonRecord[] = [];
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (isObject(value)) records.push(value);
  }
  const contextIds = new Set<string>();
  for (const record of records) {
    if (typeof record.id === "string" && isSessionContext(record)) {
      contextIds.add(record.id);
      break;
    }
  }
  const lines: string[] = [];
  for (const record of records) {
    if (typeof record.id === "string" && contextIds.has(record.id)) continue;
    if (isObject(record.$patch)) {
      const updates = Array.isArray(record.$patch.updates) ? record.$patch.updates : null;
      if (!updates) continue;
      const kept = updates.filter((update) => !(isObject(update) && contextIds.has(String(update.id))));
      if (kept.length === 0) continue;
      lines.push(JSON.stringify({ ...record, $patch: { ...record.$patch, updates: kept } }));
      continue;
    }
    if (isObject(record.$set)) {
      lines.push(JSON.stringify(record));
      continue;
    }
    if (isHeader(record) || (typeof record.type === "string" && KEPT_TYPES.has(record.type))) {
      lines.push(JSON.stringify(record));
    }
  }
  if (lines.length === 0 || !lines.some((line) => line.includes(sessionId))) return null;
  return { sessionId, lines };
}
