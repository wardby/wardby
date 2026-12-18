/**
 * Plain `http://` forward requests on the tunnel port, relayed upstream as `https://`: a client that sends
 * `GET http://host/path` to its HTTP_PROXY (apt-get on an `http://` mirror, for one) gets the host's answer
 * over TLS on port 443. The relay is blind: no credential is attached, and no redirect is followed.
 *
 * This module holds only the pure parts (what a request is asked for, which headers cross). The checks, the
 * limits and the audit record live in tunnel.ts, shared with CONNECT.
 */
import type { IncomingHttpHeaders } from "node:http";
import { normalizeHost } from "../../sandbox/fetch-policy.js";

const MAX_URL_LENGTH = 8 * 1024;
const HTTP_PORT = 80;

export type ForwardTarget = { kind: "bad" } | { kind: "ok"; host: string; port: number; path: string };

/** `host[:port]` of a `Host` header, as a host and port; undefined when it is not one. */
function hostHeaderAuthority(value: string): { host: string; port: number } | undefined {
  try {
    const url = new URL(`http://${value}`);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return undefined;
    return { host: normalizeHost(url.hostname), port: url.port === "" ? HTTP_PORT : Number(url.port) };
  } catch {
    return undefined;
  }
}

/**
 * The target of an absolute-form request (`GET http://host/path`). Bad when the target is not an absolute
 * `http://` URL, carries a user name or password, or when a `Host` header names another host or port than the
 * URL does. The port is returned as written (80 when absent) for the caller to refuse anything but 80.
 */
export function parseForwardTarget(
  rawUrl: string | undefined,
  hostHeader: string | string[] | undefined,
): ForwardTarget {
  if (!rawUrl || rawUrl.length > MAX_URL_LENGTH) return { kind: "bad" };
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { kind: "bad" };
  }
  if (url.protocol !== "http:" || url.username || url.password || url.hostname === "") return { kind: "bad" };
  let host: string;
  try {
    host = normalizeHost(url.hostname);
  } catch {
    return { kind: "bad" };
  }
  const port = url.port === "" ? HTTP_PORT : Number(url.port);
  if (hostHeader !== undefined) {
    const named = typeof hostHeader === "string" ? hostHeaderAuthority(hostHeader) : undefined;
    if (!named || named.host !== host || named.port !== port) return { kind: "bad" };
  }
  return { kind: "ok", host, port, path: `${url.pathname}${url.search}` };
}

/** Request headers not forwarded: the tunnel token, hop-by-hop fields, and the client's `Host` (set from the target). */
const DROPPED_REQUEST_HEADERS = new Set([
  "proxy-authorization",
  "proxy-connection",
  "connection",
  "keep-alive",
  "te",
  "trailer",
  "upgrade",
  "expect",
  "host",
  "transfer-encoding",
]);

const DROPPED_RESPONSE_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * The headers that are set and not in `dropped`. Built with `Object.fromEntries`, which defines each name as an
 * own property: a peer's header named `__proto__` stays a plain header and cannot change the object's prototype.
 */
function keptHeaders(headers: IncomingHttpHeaders, dropped: ReadonlySet<string>): Record<string, string | string[]> {
  return Object.fromEntries(
    Object.entries(headers).filter(
      (entry): entry is [string, string | string[]] => entry[1] !== undefined && !dropped.has(entry[0]),
    ),
  );
}

/**
 * The client's headers for the upstream request. The tunnel token (`Proxy-Authorization`) never leaves the
 * proxy. The body length travels as `content-length`; a chunked body is re-framed by the upstream request.
 */
export function upgradedRequestHeaders(headers: IncomingHttpHeaders, host: string): Record<string, string | string[]> {
  return { ...keptHeaders(headers, DROPPED_REQUEST_HEADERS), host, connection: "close" };
}

/** The upstream response's headers for the client: everything except hop-by-hop fields, and the connection closes. */
export function upgradedResponseHeaders(headers: IncomingHttpHeaders): Record<string, string | string[]> {
  return { ...keptHeaders(headers, DROPPED_RESPONSE_HEADERS), connection: "close" };
}
