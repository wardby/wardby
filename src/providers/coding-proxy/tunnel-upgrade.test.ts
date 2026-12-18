import "reflect-metadata";
import { once } from "node:events";
import http from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import net, { type AddressInfo, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CodingTunnelConfig } from "../../config/coding-proxy-tunnel.js";
import { setLogLineFilter } from "../../core/logger.js";
import type { Resolver } from "../../sandbox/fetch-policy.js";
import { startTunnelListener, type TunnelAuditEvent, type TunnelListenerHandle } from "./tunnel.js";
import { InMemoryTunnelAuthenticator } from "./tunnel-auth.test-support.js";
import { generateInterceptCa, loadInterceptCa } from "./tunnel-ca.js";
import { parseForwardTarget, upgradedRequestHeaders, upgradedResponseHeaders } from "./tunnel-upgrade.js";

const TOKEN = "fake-tunnel-token-SECRET-123";
const CLIENT_AUTHORIZATION = "Bearer client-supplied-SECRET-789";
const HOST = "mirror.example.com";
const PUBLIC_ADDRESS = "93.184.216.34";
const publicResolver: Resolver = async () => [{ address: PUBLIC_ADDRESS, family: 4 }];

const config: CodingTunnelConfig = {
  port: 0,
  agentHosts: "off",
  allowedHosts: [HOST],
  maxConnections: 16,
  maxBytes: 1024 * 1024,
  idleMs: 5_000,
  maxDurationMs: 30_000,
};

interface Seen {
  host: string;
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function basic(token: string): string {
  return `Basic ${Buffer.from(`run:${token}`).toString("base64")}`;
}

describe("parseForwardTarget", () => {
  it("reads an absolute http:// URL, with port 80 when none is written", () => {
    expect(parseForwardTarget(`http://${HOST}/debian/dists/Release?x=1`, undefined)).toEqual({
      kind: "ok",
      host: HOST,
      port: 80,
      path: "/debian/dists/Release?x=1",
    });
    expect(parseForwardTarget(`http://Mirror.Example.COM.:8080/`, `mirror.example.com:8080`)).toMatchObject({
      kind: "ok",
      host: HOST,
      port: 8080,
    });
  });

  it.each([
    ["no target", undefined, undefined],
    ["an origin-form path", "/debian/", undefined],
    ["an https URL", `https://${HOST}/`, undefined],
    ["a user name in the URL", `http://user:pw@${HOST}/`, undefined],
    ["a Host header naming another host", `http://${HOST}/`, "other.example.com"],
    ["a Host header naming another port", `http://${HOST}/`, `${HOST}:8080`],
    ["a Host header carrying a path", `http://${HOST}/`, `${HOST}/x`],
  ])("is bad for %s", (_name, url, hostHeader) => {
    expect(parseForwardTarget(url, hostHeader)).toEqual({ kind: "bad" });
  });
});

describe("upgraded headers", () => {
  // `JSON.parse` defines `__proto__` as an own property, as a header parser can hand it over.
  const withProtoHeader = JSON.parse('{"__proto__":["polluted"],"x-custom":"kept"}') as http.IncomingHttpHeaders;

  it("drops the tunnel token and hop-by-hop fields, and sets the host and a closing connection", () => {
    const out = upgradedRequestHeaders(
      { "proxy-authorization": basic(TOKEN), host: "client.example.net", connection: "keep-alive", "x-custom": "kept" },
      HOST,
    );
    expect(out).toEqual({ "x-custom": "kept", host: HOST, connection: "close" });
  });

  it("drops hop-by-hop fields of the response and closes the connection", () => {
    const out = upgradedResponseHeaders({
      "transfer-encoding": "chunked",
      "keep-alive": "timeout=5",
      "x-upstream": "yes",
    });
    expect(out).toEqual({ "x-upstream": "yes", connection: "close" });
  });

  it.each([
    ["request", () => upgradedRequestHeaders(withProtoHeader, HOST)],
    ["response", () => upgradedResponseHeaders(withProtoHeader)],
  ])("keeps a `__proto__` %s header as a plain header, without changing the prototype", (_name, build) => {
    const out = build();
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.hasOwn(out, "__proto__")).toBe(true);
    expect(out["x-custom"]).toBe("kept");
  });
});

describe("tunnel http:// to https:// upgrade", () => {
  let auth: InMemoryTunnelAuthenticator;
  let audits: TunnelAuditEvent[];
  let handles: TunnelListenerHandle[];
  let sockets: Set<Socket>;
  let upstream: HttpsServer;
  let seen: Seen[];
  let upstreamCaPem: string;
  let dials: Array<{ hostname: string; port: number }>;

  async function start(overrides: Partial<CodingTunnelConfig> = {}, dead = false): Promise<TunnelListenerHandle> {
    const handle = await startTunnelListener({
      host: "127.0.0.1",
      config: { ...config, ...overrides },
      authenticator: auth,
      audit: (event) => audits.push(event),
      resolve: publicResolver,
      // The vetted connection goes to the local fake HTTPS host; a dead one refuses.
      connect: async (destination) => {
        dials.push({ hostname: destination.hostname, port: Number(destination.url.port) || 443 });
        // Port 1 has no listener on loopback: the connection is refused.
        const socket = net.connect(dead ? 1 : (upstream.address() as AddressInfo).port, "127.0.0.1");
        sockets.add(socket);
        await once(socket, "connect");
        return socket;
      },
      upstreamTls: { ca: upstreamCaPem },
    });
    handles.push(handle);
    return handle;
  }

  /** A plain forward request sent to the tunnel as an HTTP proxy client sends it. */
  function forward(
    port: number,
    url: string,
    options: { method?: string; headers?: Record<string, string>; body?: string; token?: string | null } = {},
  ): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = {
        host: new URL(url).host,
        ...(options.token === null ? {} : { "proxy-authorization": basic(options.token ?? TOKEN) }),
        ...options.headers,
      };
      const request = http.request(
        { host: "127.0.0.1", port, method: options.method ?? "GET", path: url, headers, agent: false },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body: Buffer.concat(chunks).toString(),
            }),
          );
          response.on("error", reject);
        },
      );
      request.once("error", reject);
      request.end(options.body);
    });
  }

  beforeEach(async () => {
    auth = new InMemoryTunnelAuthenticator();
    auth.register(TOKEN, { runId: "run-1" });
    audits = [];
    handles = [];
    sockets = new Set();
    seen = [];
    dials = [];
    const ca = await generateInterceptCa({ hosts: [HOST] });
    upstreamCaPem = ca.certificatePem;
    const leaf = await (await loadInterceptCa({ ...ca, hosts: [HOST] })).leafFor(HOST);
    upstream = createHttpsServer({ cert: leaf.certificatePem, key: leaf.privateKeyPem }, (request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        seen.push({
          host: String(request.headers.host),
          method: request.method ?? "",
          url: request.url ?? "",
          headers: request.headers,
          body: Buffer.concat(chunks).toString(),
        });
        if (request.url === "/redirect") {
          response.writeHead(301, { location: `http://${HOST}/moved` }).end();
        } else if (request.url === "/missing") {
          response.writeHead(404, { "content-type": "text/plain" }).end("no such package");
        } else if (request.url === "/big") {
          response.writeHead(200).end(Buffer.alloc(2 * 1024 * 1024, 97));
        } else if (request.url === "/hold") {
          // Never answers: the connection stays open until the test ends.
        } else if (request.url === "/cut") {
          response.writeHead(200, { "content-length": "100" });
          response.write("partial");
          setTimeout(() => request.socket.destroy(), 20);
        } else {
          response.writeHead(200, { "content-type": "text/plain", "x-upstream": "yes" });
          response.end(`ok:${Buffer.concat(chunks).toString()}`);
        }
      });
    });
    upstream.on("tlsClientError", () => undefined);
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  });

  afterEach(async () => {
    setLogLineFilter((line) => line);
    for (const socket of sockets) socket.destroy();
    await Promise.all(handles.map((handle) => handle.close()));
    upstream.closeAllConnections();
    upstream.close();
  });

  it("relays a GET as https on port 443, with the host's answer and headers", async () => {
    const { port } = await start();
    const reply = await forward(port, `http://${HOST}/debian/dists/stable/Release?x=1`);
    expect(reply.status).toBe(200);
    expect(reply.body).toBe("ok:");
    expect(reply.headers["x-upstream"]).toBe("yes");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "GET", url: "/debian/dists/stable/Release?x=1", host: HOST });
    expect(dials).toEqual([{ hostname: HOST, port: 443 }]);
  });

  it("relays a request body, and the client's own Authorization, but never the tunnel token", async () => {
    const { port } = await start();
    const reply = await forward(port, `http://${HOST}/upload`, {
      method: "POST",
      body: "payload-123",
      headers: { authorization: CLIENT_AUTHORIZATION, "x-custom": "kept" },
    });
    expect(reply.body).toBe("ok:payload-123");
    const headers = seen[0].headers;
    expect(headers.authorization).toBe(CLIENT_AUTHORIZATION);
    expect(headers["x-custom"]).toBe("kept");
    expect(headers["proxy-authorization"]).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain(TOKEN);
    expect(JSON.stringify(seen)).not.toContain(Buffer.from(`run:${TOKEN}`).toString("base64"));
  });

  it("passes a redirect back without following it", async () => {
    const { port } = await start();
    const reply = await forward(port, `http://${HOST}/redirect`);
    expect(reply.status).toBe(301);
    expect(reply.headers.location).toBe(`http://${HOST}/moved`);
    expect(seen).toHaveLength(1);
  });

  it("passes an upstream HTTP error through as the host sent it, and records its status", async () => {
    const { port } = await start();
    const reply = await forward(port, `http://${HOST}/missing`);
    expect(reply.status).toBe(404);
    expect(reply.body).toBe("no such package");
    await expectAudit({ status: 404, outcome: "closed", upgraded: true, host: HOST, matchedBy: "server" });
  });

  it("relays a large body and counts it against the run", async () => {
    const { port } = await start({ maxBytes: 4 * 1024 * 1024 });
    const reply = await forward(port, `http://${HOST}/big`);
    expect(reply.body).toHaveLength(2 * 1024 * 1024);
    await expectAudit({ outcome: "closed" });
    expect(audits[0].bytesIn).toBeGreaterThanOrEqual(2 * 1024 * 1024);
  });

  it("refuses with the code and relays it when the host cannot be reached, and logs the reason only", async () => {
    const lines: string[] = [];
    setLogLineFilter((line) => {
      lines.push(line);
      return line;
    });
    const { port } = await start({}, true);
    const reply = await forward(port, `http://${HOST}/secret-path-789?token=fake-query-secret`);
    expect(reply.status).toBe(502);
    expect(JSON.parse(reply.body)).toEqual({
      error: { type: "tunnel_upstream_failed", message: "tunnel_upstream_failed" },
    });
    await expectAudit({ status: 502, outcome: "tunnel_upstream_failed", upgraded: true });
    const logged = lines.join("\n");
    expect(logged).toContain("tunnel_upstream_failed");
    expect(logged).toMatch(/"reason":"[A-Z0-9_]+"/);
    for (const secret of ["secret-path-789", "fake-query-secret", TOKEN, basic(TOKEN)]) {
      expect(logged).not.toContain(secret);
      expect(reply.body).not.toContain(secret);
    }
  });

  it("logs where the connection to the host failed, with the same fields as an intercepted host", async () => {
    const lines: string[] = [];
    setLogLineFilter((line) => {
      lines.push(line);
      return line;
    });
    const { port } = await start({}, true);
    await forward(port, `http://${HOST}/secret-path-789`);
    const events = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((event) => event.event === "tunnel.upstream_failed");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ level: 40, host: HOST, phase: "connect", errName: "Error", runId: "run-1" });
    expect(events[0].code).toMatch(/^[A-Z0-9_]+$/);
    expect(events[0].elapsedMs).toBeGreaterThanOrEqual(0);
    expect(lines.join("\n")).not.toContain("secret-path-789");
  });

  it("refuses with 502 when the host's certificate is not trusted", async () => {
    const other = await generateInterceptCa({ hosts: [HOST] });
    const handle = await startTunnelListener({
      host: "127.0.0.1",
      config,
      authenticator: auth,
      audit: (event) => audits.push(event),
      resolve: publicResolver,
      connect: async () => {
        const socket = net.connect((upstream.address() as AddressInfo).port, "127.0.0.1");
        sockets.add(socket);
        await once(socket, "connect");
        return socket;
      },
      upstreamTls: { ca: other.certificatePem },
    });
    handles.push(handle);
    const reply = await forward(handle.port, `http://${HOST}/`);
    expect(reply.status).toBe(502);
    expect(JSON.parse(reply.body).error.type).toBe("tunnel_upstream_failed");
    expect(seen).toHaveLength(0);
  });

  it("cuts the response off, and records it, when the host drops it part-way", async () => {
    const { port } = await start();
    await expect(forward(port, `http://${HOST}/cut`)).rejects.toBeDefined();
    await expectAudit({ outcome: "upstream_error", upgraded: true });
  });

  describe("the checks a CONNECT passes", () => {
    it("answers 407 without a token and never reaches the host", async () => {
      const { port } = await start();
      const reply = await forward(port, `http://${HOST}/`, { token: null });
      expect(reply.status).toBe(407);
      expect(reply.headers["proxy-authenticate"]).toContain("Basic");
      expect(JSON.parse(reply.body).error.type).toBe("tunnel_auth_required");
      expect(dials).toHaveLength(0);
    });

    it("answers 407 for a wrong token before it looks at the target", async () => {
      const { port } = await start();
      const reply = await forward(port, `http://${HOST}/`, { token: "wrong-fake-secret-456", headers: { host: "x" } });
      expect(reply.status).toBe(407);
    });

    it("refuses a host that is not allowed, without echoing it", async () => {
      const { port } = await start();
      const reply = await forward(port, "http://hostile-fake-789.example.net/");
      expect(reply.status).toBe(403);
      expect(JSON.parse(reply.body).error.type).toBe("tunnel_host_not_allowed");
      expect(reply.body).not.toContain("hostile-fake-789");
      expect(dials).toHaveLength(0);
    });

    it("refuses an IP literal", async () => {
      const { port } = await start();
      expect((await forward(port, "http://93.184.216.34/")).status).toBe(403);
    });

    it("refuses any port but 80", async () => {
      const { port } = await start();
      const reply = await forward(port, `http://${HOST}:8080/`);
      expect(reply.status).toBe(403);
      expect(JSON.parse(reply.body).error.type).toBe("tunnel_port_not_allowed");
      expect(dials).toHaveLength(0);
    });

    it("refuses a Host header that names another host than the URL", async () => {
      const { port } = await start();
      const reply = await forward(port, `http://${HOST}/`, { headers: { host: "other.example.com" } });
      expect(reply.status).toBe(400);
      expect(JSON.parse(reply.body).error.type).toBe("tunnel_bad_target");
      expect(dials).toHaveLength(0);
    });

    it("refuses a destination that resolves to a private address", async () => {
      const handle = await startTunnelListener({
        host: "127.0.0.1",
        config,
        authenticator: auth,
        audit: (event) => audits.push(event),
        resolve: async () => [{ address: "10.0.0.5", family: 4 }],
        connect: async () => {
          throw new Error("must not connect");
        },
      });
      handles.push(handle);
      const reply = await forward(handle.port, `http://${HOST}/`);
      expect(reply.status).toBe(403);
      expect(JSON.parse(reply.body).error.type).toBe("tunnel_destination_blocked");
    });

    it("stops at the run's connection limit", async () => {
      const { port } = await start({ maxConnections: 1 });
      const hold = net.connect(port, "127.0.0.1");
      sockets.add(hold);
      hold.write(`GET http://${HOST}/hold HTTP/1.1\r\nHost: ${HOST}\r\nProxy-Authorization: ${basic(TOKEN)}\r\n\r\n`);
      // The held request has reached the host, so it holds the run's only connection.
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      const reply = await forward(port, `http://${HOST}/`);
      expect(reply.status).toBe(429);
      expect(JSON.parse(reply.body).error.type).toBe("tunnel_limit");
      expect(seen).toHaveLength(1);
    });
  });

  it("relays a host that has an intercept rule blind, with no credential", async () => {
    const handle = await startTunnelListener({
      host: "127.0.0.1",
      config,
      authenticator: auth,
      interceptor: { hosts: new Set([HOST]), attach: () => ({ requests: () => 0, dispose: () => undefined }) },
      audit: (event) => audits.push(event),
      resolve: publicResolver,
      connect: async () => {
        const socket = net.connect((upstream.address() as AddressInfo).port, "127.0.0.1");
        sockets.add(socket);
        await once(socket, "connect");
        return socket;
      },
      upstreamTls: { ca: upstreamCaPem },
    });
    handles.push(handle);
    const reply = await forward(handle.port, `http://${HOST}/`);
    expect(reply.status).toBe(200);
    expect(seen[0].headers.authorization).toBeUndefined();
  });

  /** Waits for the audit record of the one request this test made, and checks it. */
  async function expectAudit(expected: Partial<TunnelAuditEvent>): Promise<void> {
    const deadline = Date.now() + 3_000;
    while (audits.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject(expected);
    expect(JSON.stringify(audits[0])).not.toMatch(/\/debian|secret-path|fake-query/);
  }
});
