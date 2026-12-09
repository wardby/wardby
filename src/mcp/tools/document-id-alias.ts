/**
 * `id` as an alias of `documentId` (#721 change 7 item 2), once for every tool: a tool whose input schema has a
 * `documentId` property (and no `id` of its own) also takes `id`. Exactly one of them, or both with the same value;
 * both and different is refused. A call that names a key the tool does not have is refused with the expected key
 * named, instead of failing later as not found. server.ts applies both functions to every registered tool.
 *
 * Errors carry fixed wording and key names only, never a value the caller sent.
 */

type JsonSchema = { type?: string; properties?: Record<string, unknown>; required?: string[] } & Record<
  string,
  unknown
>;

/** Whether the schema takes the alias: it has documentId and no id of its own. */
export const takesIdAlias = (schema: JsonSchema | undefined): boolean =>
  !!schema?.properties && "documentId" in schema.properties && !("id" in schema.properties);

/**
 * The schema as clients see it: `id` added beside `documentId`, and documentId no longer required by the schema
 * itself (normalizeDocumentIdArgs requires one of the two instead).
 */
export function withIdAlias<S extends Record<string, unknown>>(input: S): S {
  const schema = input as JsonSchema;
  if (!takesIdAlias(schema)) return input;
  const required = schema.required?.filter((k) => k !== "documentId");
  return {
    ...schema,
    properties: {
      ...schema.properties,
      id: { type: "string", description: "Alias of documentId: give one of them." },
    },
    ...(schema.required ? { required } : {}),
  } as unknown as S;
}

/** The refusal, as the error code the help article names. */
export const DOCUMENT_ID_ARGUMENT_INVALID = "document_id_argument_invalid";

export const ID_CONFLICT_TEXT = "give documentId or its alias id, not both with different values";
export const ID_MISSING_TEXT = "documentId is required (id is accepted as its alias)";
export const unknownKeyText = (keys: readonly string[], expected: readonly string[]): string =>
  `unknown argument ${keys.map((k) => JSON.stringify(k.slice(0, 40))).join(", ")}; this tool takes ${expected.join(", ")}`;

/**
 * The arguments the handler gets: `id` moved to `documentId`. Throws Error(`document_id_argument_invalid: …`) when
 * both are given and differ, when the tool requires a document and neither is given, or when a key is not one of the
 * tool's (only for the tools that take the alias, so the check never reaches a tool with an open schema).
 */
export function normalizeDocumentIdArgs(input: Record<string, unknown> | undefined, args: unknown): unknown {
  const schema = input;
  if (!takesIdAlias(schema) || args === null || typeof args !== "object" || Array.isArray(args)) return args;
  const a = args as Record<string, unknown>;
  const known = Object.keys(schema!.properties!);
  const unknown = Object.keys(a).filter((k) => k !== "id" && !known.includes(k));
  if (unknown.length) {
    throw new Error(
      `${DOCUMENT_ID_ARGUMENT_INVALID}: ${unknownKeyText(unknown, ["documentId (or id)", ...known.filter((k) => k !== "documentId")])}`,
    );
  }
  if ("id" in a && "documentId" in a && a.id !== a.documentId) {
    throw new Error(`${DOCUMENT_ID_ARGUMENT_INVALID}: ${ID_CONFLICT_TEXT}`);
  }
  const { id, ...rest } = a;
  const out = id !== undefined && rest.documentId === undefined ? { ...rest, documentId: id } : rest;
  const required = (schema!.required ?? []) as readonly string[];
  if (required.includes("documentId") && out.documentId === undefined) {
    throw new Error(`${DOCUMENT_ID_ARGUMENT_INVALID}: ${ID_MISSING_TEXT}`);
  }
  return out;
}
