export const MAX_MARKDOWN_BYTES = 1_048_576;
export const MAX_COMMENT_CHARS = 10_000;
export const MAX_QUOTE_CHARS = 10_000;
export const MAX_CONTEXT_CHARS = 64;
/**
 * Attempts for a document transaction that hits a conflict (the shared default is 3): a publish or review
 * action (inDocumentTx, a deadlock) or a new thread (Serializable). All are short, but several run on one
 * document at once (an editor, MCP and the agent loop), and with the backoff in withSerializableRetry six
 * attempts span about half a second before a 409.
 */
export const DOCUMENT_WRITE_ATTEMPTS = 6;
/**
 * inDocumentTx's limits. Writers of one document queue on its row lock inside the transaction, so the wait
 * counts toward the timeout (Prisma's 5 s default). The timeout leaves room for a burst of writers on one
 * document; maxWait is how long a writer waits for a free pool connection before the transaction starts. A
 * timed-out transaction (P2028) is not retried and rolls back with nothing written.
 */
export const DOCUMENT_TX_TIMEOUT_MS = 15_000;
export const DOCUMENT_TX_MAX_WAIT_MS = 5_000;
/** Named reviewers per document (submit_for_review). */
export const MAX_REVIEWERS = 50;
/** A review note (verdict or force), the same cap as a comment; longer is comment_too_long. */
export const MAX_REVIEW_NOTE_CHARS = MAX_COMMENT_CHARS;
/** Review events returned with a document (newest first). */
export const MAX_REVIEW_EVENTS = 20;
/** Files one design read may name (native doc_get and MCP get_document `paths`), each a path up to 300 characters. */
export const MAX_READ_PATHS = 50;
export const MAX_FILE_PATH_CHARS = 300;

/** The longest section argument get_document and doc_get take: a heading's text. */
export const MAX_SECTION_CHARS = 500;
