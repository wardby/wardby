/**
 * What the document tools and the MCP Apps card data both read from a request: the documents module's
 * viewer for the caller, and the links to Wardby's pages.
 */
import type { Viewer } from "../../core/documents/access.js";
import { isOwnerAll } from "../auth/resource-server.js";
import type { McpRequestContext } from "../context.js";

/** The caller as the documents module's viewer. */
export const viewerOf = (
  ctx: Pick<McpRequestContext, "principal" | "actsFor" | "operator" | "scopes" | "roles">,
): Viewer => ({
  kind: "principal",
  principalId: ctx.principal.id,
  ...(ctx.actsFor ? { actsFor: ctx.actsFor } : {}),
  ...(ctx.operator === true || isOwnerAll(ctx) ? { operator: true } : {}),
});

/** The http(s) origin of a URI, or null (unset, unparsable, or not http(s) such as the stdio placeholder). */
export function httpOrigin(uri: string | undefined): string | null {
  if (!uri) return null;
  try {
    const u = new URL(uri);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** The origin links to Wardby's pages use: stdio's configured public origin, else the canonical URI's. */
export const linkOrigin = (ctx: McpRequestContext): string | null => ctx.publicOrigin ?? httpOrigin(ctx.canonicalUri);

/** Told to the caller when only paths can be given. */
export const NO_ORIGIN_NOTE =
  "This server has no public address configured (MCP_CANONICAL_URI), so links are given as paths: open them on the address that serves Wardby's pages.";

/**
 * `{ url }` when the origin is known, otherwise the bare path under `key` (the caller adds NO_ORIGIN_NOTE
 * once). get_document and list_documents already use `path` for the repo file, so they pass `pagePath`.
 */
export const pageLink = (
  ctx: McpRequestContext,
  path: string,
  key: "path" | "pagePath" = "path",
): Record<string, string> => {
  const origin = linkOrigin(ctx);
  return origin ? { url: `${origin}${path}` } : { [key]: path };
};
