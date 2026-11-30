import { createServer, request as httpRequest, type Server } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { generateInterceptCa, loadInterceptCa, type InterceptCa } from "./tunnel-ca.js";
import { serveWorkerTls } from "./worker-tls.js";

let servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  servers = [];
});

async function proxyCa(): Promise<{ ca: InterceptCa; certificatePem: string }> {
  const pair = await generateInterceptCa({ hosts: ["registry.example.com", "wardby-proxy"] });
  const ca = await loadInterceptCa({ ...pair, hosts: ["registry.example.com"], proxyHosts: ["wardby-proxy"] });
  return { ca, certificatePem: pair.certificatePem };
}

/** An HTTP server answering with how the request arrived, made to serve TLS too. */
async function start(ca: InterceptCa, firstByteMs = 2_000): Promise<number> {
  const server = createServer((request, response) => {
    let size = 0;
    request.on("data", (chunk: Buffer) => (size += chunk.length));
    request.on("end", () => {
      const secure = (request.socket as { encrypted?: boolean }).encrypted === true;
      // Fixed words and a count only, as plain text: nothing from the request is echoed back.
      response.setHeader("content-type", "text/plain");
      response.end(`${secure ? "tls" : "plain"} ${request.method === "POST" ? "POST" : "GET"} ${size}`);
    });
  });
  serveWorkerTls(server, ca, firstByteMs);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return typeof address === "object" && address ? address.port : 0;
}

function call(
  port: number,
  options: { tls?: { ca: string; servername: string }; method?: string; body?: string } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const common = { host: "127.0.0.1", port, path: "/registry/npm/x", method: options.method ?? "GET" };
    const done = (response: import("node:http").IncomingMessage) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (text += chunk));
      response.on("end", () => resolve(text));
    };
    const outgoing = options.tls
      ? httpsRequest({ ...common, ca: options.tls.ca, servername: options.tls.servername }, done)
      : httpRequest(common, done);
    outgoing.on("error", reject);
    outgoing.end(options.body);
  });
}

describe("serveWorkerTls", () => {
  it("answers plain HTTP and TLS on one port, the TLS one with a leaf for the proxy's name", async () => {
    const { ca, certificatePem } = await proxyCa();
    const port = await start(ca);
    expect(await call(port)).toBe("plain GET 0");
    expect(await call(port, { tls: { ca: certificatePem, servername: "wardby-proxy" } })).toBe("tls GET 0");
    // A large body crosses the replayed first chunk and the relay intact.
    const body = "y".repeat(300_000);
    expect(await call(port, { tls: { ca: certificatePem, servername: "wardby-proxy" }, method: "POST", body })).toBe(
      "tls POST 300000",
    );
  });

  it("refuses a handshake for any other name, even one the CA intercepts, and keeps serving", async () => {
    const { ca, certificatePem } = await proxyCa();
    const port = await start(ca);
    await expect(call(port, { tls: { ca: certificatePem, servername: "registry.example.com" } })).rejects.toThrow();
    await expect(call(port, { tls: { ca: certificatePem, servername: "elsewhere.example" } })).rejects.toThrow();
    expect(await call(port)).toBe("plain GET 0");
  });

  it("closes a connection that says nothing", async () => {
    const { ca } = await proxyCa();
    const port = await start(ca, 50);
    const socket = connect(port, "127.0.0.1");
    const closed = await new Promise<boolean>((resolve) => {
      socket.once("close", () => resolve(true));
      setTimeout(() => resolve(false), 2_000).unref();
    });
    expect(closed).toBe(true);
  });

  it("refuses a server whose connection handler was already replaced", () => {
    const server = createServer();
    server.on("connection", () => undefined);
    expect(() =>
      serveWorkerTls(server, { proxyHosts: [], leafFor: async () => ({ certificatePem: "", privateKeyPem: "" }) }, 10),
    ).toThrow("worker_tls_unexpected_listeners");
  });
});
