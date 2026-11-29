/**
 * Gemini CLI session files (~/.gemini/tmp/<project>/chats/session-*.jsonl), as `gemini --resume` needs
 * them: recorded with the pinned CLI in fixtures/gemini-session-0.70.0.jsonl (session-store.docker.test.ts).
 * The file is an append log: a header record, `user` and `gemini` message records, and `$set` / `$patch`
 * update records. The format is the CLI's own and changes between versions, so kept records are kept whole.
 *
 * Only known record types and keys are kept, so a new type or field is dropped until it is reviewed: the
 * header keeps its five keys, update records keep only `$set` / `$patch.updates`, and a typed record never
 * carries an update. Dropped: lines that are not one JSON object (a torn last line), every user record
 * carrying `<session_context>` (date, OS, the HOME tmp path and the workspace file tree: the pod's
 * environment, as claude-code.ts drops its own), and every `$set` or `$patch` update carrying it (the CLI
 * writes the context again through a patch when a session is resumed, for a record that may be gone).
 * Records here are not linked by parent ids, so nothing needs relinking. A header for another session, or
 * no header, is not this session's. Redaction happens after this, by exact value (redact-json.ts).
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

/** The keys the CLI writes on its session header. */
const HEADER_KEYS = ["sessionId", "projectHash", "startTime", "lastUpdated", "kind"] as const;

/** The session header: names the session, has no message type and is not an update. */
function isHeader(record: JsonRecord): boolean {
  return (
    typeof record.sessionId === "string" &&
    record.type === undefined &&
    record.$set === undefined &&
    record.$patch === undefined &&
    typeof record.projectHash === "string"
  );
}

/**
 * Text of the session context anywhere in a value. The CLI starts the text with the marker, so only a
 * string that begins with it (after leading whitespace) counts: a tool result that quotes it is kept.
 * Known and accepted: a tool result whose own text BEGINS with the marker (a file the agent read that starts
 * with it) is dropped as well. Telling it from the CLI's own context line would need the CLI's record
 * shape beyond what the pinned version's recording shows, and dropping loses one tool result from a resumed
 * history, never a secret.
 */
function carriesContext(value: unknown): boolean {
  if (typeof value === "string") return value.trimStart().startsWith(CONTEXT_MARKER);
  if (Array.isArray(value)) return value.some(carriesContext);
  if (isObject(value)) return Object.values(value).some(carriesContext);
  return false;
}

export function sanitizeGeminiTranscript(jsonl: string, sessionId: string): SanitizedGeminiTranscript | null {
  if (!SESSION_ID.test(sessionId)) return null;
  const lines: string[] = [];
  let header = false;
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(record)) continue;
    if (record.type !== undefined) {
      // A typed record is a message; it never also carries an update.
      if (typeof record.type !== "string" || !KEPT_TYPES.has(record.type)) continue;
      if (record.$set !== undefined || record.$patch !== undefined) continue;
      if (record.type === "user" && carriesContext(record.content)) continue;
      lines.push(JSON.stringify(record));
    } else if (record.$patch !== undefined) {
      if (!isObject(record.$patch) || !Array.isArray(record.$patch.updates)) continue;
      // A patch rewrites earlier records by id, so a context text can come back through one for a
      // record that is no longer in the file: drop any update that carries it.
      const updates = record.$patch.updates.filter((update) => isObject(update) && !carriesContext(update));
      if (updates.length > 0) lines.push(JSON.stringify({ $patch: { updates } }));
    } else if (record.$set !== undefined) {
      if (isObject(record.$set) && !carriesContext(record.$set)) lines.push(JSON.stringify({ $set: record.$set }));
    } else if (isHeader(record) && record.sessionId === sessionId) {
      const kept: JsonRecord = {};
      for (const key of HEADER_KEYS) if (record[key] !== undefined) kept[key] = record[key];
      lines.push(JSON.stringify(kept));
      header = true;
    }
  }
  if (!header || lines.length === 0) return null;
  return { sessionId, lines };
}
