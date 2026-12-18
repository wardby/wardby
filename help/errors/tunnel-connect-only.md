---
id: errors/tunnel-connect-only
title: Tunnel accepts CONNECT only (tunnel_connect_only)
summary: A request that is neither CONNECT nor an absolute http:// URL reached the tunnel port.
audience: operator
tags: [error, coding-agents, proxy, tunnel, tunnel_connect_only]
appliesTo: ">=0.10.1"
---

# tunnel_connect_only

`tunnel_connect_only` (HTTP 405) is an answer from the coding proxy's [CONNECT tunnel](../coding-proxy-tunnel.md). The body is fixed JSON and never repeats the host, the token or any header value.

The tunnel port serves `CONNECT`, and plain `http://` requests in absolute form (`GET http://host/path`), which it relays as `https://`. Anything else is answered `405` with `Allow: CONNECT` and is never forwarded: a request in origin form (`GET /path`, which means the client is talking to the tunnel as if it were the server) or another scheme.

Fix: use an `https://` URL, or send the request through `HTTP_PROXY` in absolute form. A client that sends registry or model requests to the tunnel port should go to the proxy's main port instead, with the proxy's own address in `NO_PROXY`.
