/**
 * TLS on the coding proxy's worker port, beside plain HTTP (docs/coding-proxy-tunnel.md, "Registry over
 * TLS"). Package managers send the registry token only over HTTPS or loopback HTTP (pnpm 11.29 and later),
 * so when the deployment's intercept CA may sign for the proxy's worker-facing name, the same port answers
 * both: a connection whose first byte starts a TLS handshake is decrypted with a leaf for that name, and
 * any other is plain HTTP as before. One port, so no launcher, network policy or Service changes.
 *
 * The HTTP server keeps listening itself (its header and request timeouts, connection tracking and close()
 * stay its own); only its connection handler is wrapped. Secrets: the leaf keys stay in memory, and nothing
 * here logs a peer's bytes.
 */
import type { Server as HttpServer } from "node:http";
import type { Socket } from "node:net";
import { Duplex } from "node:stream";
import { createSecureContext, TLSSocket, type SecureContext } from "node:tls";

export interface WorkerPortTls {
  /** The names served over TLS, normalized; a handshake naming any other (or none) is refused. */
  readonly proxyHosts: readonly string[];
  leafFor(host: string): Promise<{ certificatePem: string; privateKeyPem: string }>;
}

/** A TLS record starts with its content type, 0x16 for a handshake; an HTTP request starts with a method's letter. */
const TLS_HANDSHAKE = 0x16;

/**
 * A stream over `socket` that first yields `first` (the bytes read to tell TLS from HTTP), then the
 * socket's own data. TLSSocket reads a net.Socket's native handle directly, which would skip bytes
 * already read, so it is given this stream instead.
 */
function replaying(socket: Socket, first: Buffer): Duplex {
  const stream = new Duplex({
    read() {
      socket.resume();
    },
    write(chunk: Buffer, _encoding, callback) {
      socket.write(chunk, callback);
    },
    final(callback) {
      socket.end();
      callback();
    },
    destroy(error, callback) {
      socket.destroy();
      callback(error);
    },
  });
  stream.push(first);
  socket.on("data", (chunk: Buffer) => {
    if (!stream.push(chunk)) socket.pause();
  });
  socket.on("end", () => stream.push(null));
  socket.on("close", () => stream.destroy());
  socket.on("error", (error) => stream.destroy(error));
  return stream;
}

/**
 * Makes `server` answer TLS as well as plain HTTP on its connections. Call before it listens.
 * `firstByteMs` bounds how long a connection may stay silent before it says which it is.
 */
export function serveWorkerTls(server: HttpServer, tls: WorkerPortTls, firstByteMs: number): void {
  const listeners = server.listeners("connection") as ((socket: Duplex) => void)[];
  if (listeners.length !== 1) throw new Error("worker_tls_unexpected_listeners");
  const httpConnection = listeners[0];
  server.removeAllListeners("connection");

  const contexts = new Map<string, { certificatePem: string; context: SecureContext }>();
  const contextFor = async (host: string): Promise<SecureContext> => {
    const leaf = await tls.leafFor(host);
    const known = contexts.get(host);
    if (known?.certificatePem === leaf.certificatePem) return known.context;
    const context = createSecureContext({ cert: leaf.certificatePem, key: leaf.privateKeyPem, minVersion: "TLSv1.2" });
    contexts.set(host, { certificatePem: leaf.certificatePem, context });
    return context;
  };

  server.on("connection", (socket: Socket) => {
    const silent = setTimeout(() => socket.destroy(), firstByteMs).unref();
    const fail = () => {
      clearTimeout(silent);
      socket.destroy();
    };
    socket.once("error", fail);
    socket.once("data", (first: Buffer) => {
      clearTimeout(silent);
      socket.pause();
      socket.removeListener("error", fail);
      if (first[0] !== TLS_HANDSHAKE) {
        socket.unshift(first);
        httpConnection.call(server, socket);
        socket.resume();
        return;
      }
      const secure = new TLSSocket(replaying(socket, first), {
        isServer: true,
        SNICallback: (servername, callback) => {
          const host = servername.toLowerCase();
          if (!tls.proxyHosts.includes(host)) return callback(new Error("worker_tls_unknown_name"));
          contextFor(host).then(
            (context) => callback(null, context),
            () => callback(new Error("worker_tls_no_certificate")),
          );
        },
      });
      // A failed handshake (an unknown name, no SNI, a bad client) only closes this connection.
      secure.on("error", () => secure.destroy());
      httpConnection.call(server, secure);
    });
  });
}
