import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setLogLineFilter } from "../../core/logger.js";
import { shippedCatalog } from "../llm/catalog.js";
import { entryOf } from "../llm/catalog-types.js";
import { MemoryProxyLedger } from "./memory-ledger.js";
import { CodingProxy, type CreatedCodingProxySession } from "./proxy.js";
import { logProxyAudit, startCodingProxyServer, type CodingProxyServerHandle } from "./server.js";

vi.hoisted(() => {
  process.env.LOG_LEVEL = "trace";
});

const FAKE_GEMINI_KEY = "AIzaFAKEfakeFAKEfake0123456789abcdEFGH";
const sse = `data: ${JSON.stringify({
  candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }],
  usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1 },
})}\r\n\r\n`;

describe("coding proxy Gemini routes", () => {
  let server: CodingProxyServerHandle;
  let session: CreatedCodingProxySession;
  let proxy: CodingProxy;
  const lines: string[] = [];
  const upstream = vi.fn(
    async () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }),
  );
  const observed: { protocol: string; status: number }[] = [];
  const audits: unknown[] = [];

  beforeAll(async () => {
    setLogLineFilter((line) => {
      lines.push(line);
      return "";
    });
    proxy = new CodingProxy({
      ledger: new MemoryProxyLedger(),
      credentials: { resolve: async () => FAKE_GEMINI_KEY },
      fetch: upstream,
      audit: (event) => {
        audits.push(event);
        logProxyAudit(event);
      },
    });
    session = await proxy.createSession({
      runId: "gemini-server-run",
      credentialRef: "env:GEMINI_API_KEY",
      protocol: "gemini-generate-content",
      allowedModels: ["google-ai-studio.gemini-4-neon"],
      deadlineAt: new Date(Date.now() + 60_000),
      budgetUsd: 5,
      terms: { version: "v", entry: entryOf(shippedCatalog().require("google-ai-studio.gemini-4-neon")) },
    });
    server = await startCodingProxyServer(proxy, { host: "127.0.0.1", port: 0, onRequest: (e) => observed.push(e) });
  });
  afterAll(async () => {
    setLogLineFilter((line) => line);
    await server.close();
  });

  const post = (
    path: string,
    headers: Record<string, string>,
    body = JSON.stringify({
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
      generationConfig: { maxOutputTokens: 10 },
    }),
  ) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    });

  it("serves the AI Studio stream path with the capability in x-goog-api-key", async () => {
    const response = await post("/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse", {
      "x-goog-api-key": session.capability,
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('"ok"');
    expect(observed.at(-1)).toMatchObject({ protocol: "gemini-generate-content", status: 200 });
  });

  it("refuses the Vertex path on an AI Studio session", async () => {
    const response = await post("/v1beta1/publishers/google/models/gemini-4-neon:generateContent", {
      "x-goog-api-key": session.capability,
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: {
        code: 403,
        status: "PERMISSION_DENIED",
        message: "gemini_backend_mismatch",
        type: "gemini_backend_mismatch",
      },
    });
  });

  it("refuses countTokens and a key in the query before reading the body or calling upstream", async () => {
    const calls = upstream.mock.calls.length;
    const counted = await post("/v1beta/models/gemini-4-neon:countTokens", { "x-goog-api-key": session.capability });
    expect(counted.status).toBe(404);
    expect(await counted.json()).toEqual({
      error: {
        code: 404,
        status: "NOT_FOUND",
        message: "gemini_method_not_supported",
        type: "gemini_method_not_supported",
      },
    });
    const keyed = await post(`/v1beta/models/gemini-4-neon:generateContent?key=${session.capability}`, {});
    expect(keyed.status).toBe(404);
    expect(await keyed.json()).toEqual({
      error: { code: 404, status: "NOT_FOUND", message: "gemini_query_not_allowed", type: "gemini_query_not_allowed" },
    });
    expect(upstream.mock.calls.length).toBe(calls);
  });

  it("refuses a capability sent in more than one header", async () => {
    const calls = upstream.mock.calls.length;
    for (const extra of [
      { authorization: `Bearer ${session.capability}` },
      { "x-api-key": session.capability },
    ] as Record<string, string>[]) {
      const response = await post("/v1beta/models/gemini-4-neon:generateContent", {
        "x-goog-api-key": session.capability,
        ...extra,
      });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        error: { code: 401, status: "UNAUTHENTICATED", message: "invalid_capability", type: "invalid_capability" },
      });
    }
    expect(upstream.mock.calls.length).toBe(calls);
  });

  it("keeps a key carried in a refused request's body out of the response, the audit events and the logs", async () => {
    const BODY_KEY = "AIzaBODYbodyBODYbody9876543210zyxwVUTS";
    const calls = upstream.mock.calls.length;
    const auditsBefore = audits.length;
    const linesBefore = lines.length;
    for (const body of [
      // A web tool under the session's "off" policy.
      { contents: [{ role: "user", parts: [{ text: BODY_KEY }] }], tools: [{ googleSearch: {} }] },
      // An unknown generation field whose value is the key.
      { contents: [{ role: "user", parts: [{ text: "hi" }] }], generationConfig: { [BODY_KEY]: BODY_KEY } },
      // A cached-content reference naming the key.
      { contents: [{ role: "user", parts: [{ text: "hi" }] }], cachedContent: BODY_KEY },
    ]) {
      const response = await post(
        "/v1beta/models/gemini-4-neon:generateContent",
        { "x-goog-api-key": session.capability },
        JSON.stringify(body),
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.text()).not.toContain(BODY_KEY);
    }
    expect(upstream.mock.calls.length).toBe(calls);
    expect(audits.length).toBeGreaterThan(auditsBefore);
    expect(JSON.stringify(audits.slice(auditsBefore))).not.toContain(BODY_KEY);
    expect(lines.length).toBeGreaterThan(linesBefore);
    expect(lines.slice(linesBefore).join("")).not.toContain(BODY_KEY);
  });

  it("never logs the capability or the upstream key", async () => {
    await post("/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse", { "x-goog-api-key": session.capability });
    await post(`/v1beta/models/gemini-4-neon:generateContent?key=${session.capability}`, {});
    await post("/v1beta/models/gemini-4-neon:generateContent", {
      "x-goog-api-key": session.capability,
      authorization: `Bearer ${session.capability}`,
    });
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("")).not.toContain(session.capability);
    expect(lines.join("")).not.toContain(FAKE_GEMINI_KEY);
  });

  it("keeps the wardby shape on the OpenAI and Anthropic routes", async () => {
    const response = await fetch(`http://127.0.0.1:${server.port}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer rrp_wrong" },
      body: "{}",
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: { type: "invalid_capability", message: "invalid_capability" } });
  });

  it("answers an unexpected failure on a Gemini route in Google's shape, with no detail", async () => {
    const spy = vi.spyOn(proxy, "execute").mockRejectedValueOnce(new Error(`boom ${FAKE_GEMINI_KEY}`));
    let res: Awaited<ReturnType<typeof post>>;
    try {
      res = await post("/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse", {
        "x-goog-api-key": session.capability,
      });
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: { code: number; status: string; message: string } };
    expect(body.error).toMatchObject({ code: 500, status: "INTERNAL", message: "internal_error" });
    expect(JSON.stringify(body)).not.toContain(FAKE_GEMINI_KEY);
  });
});

describe("coding proxy Gemini refusals", () => {
  it("answers a budget refusal in Google's shape with limit: 0 and no secret", async () => {
    const proxy = new CodingProxy({
      ledger: new MemoryProxyLedger(),
      credentials: { resolve: async () => FAKE_GEMINI_KEY },
      fetch: vi.fn(async () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })),
    });
    const tiny = await proxy.createSession({
      runId: "gemini-budget-run",
      credentialRef: "env:GEMINI_API_KEY",
      protocol: "gemini-generate-content",
      allowedModels: ["google-ai-studio.gemini-4-neon"],
      deadlineAt: new Date(Date.now() + 60_000),
      budgetUsd: 0.000_000_1,
      terms: { version: "v", entry: entryOf(shippedCatalog().require("google-ai-studio.gemini-4-neon")) },
    });
    const server = await startCodingProxyServer(proxy, { host: "127.0.0.1", port: 0 });
    try {
      const response = await fetch(
        `http://127.0.0.1:${server.port}/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": tiny.capability },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: "hi" }] }],
            generationConfig: { maxOutputTokens: 32_000 },
          }),
        },
      );
      expect(response.status).toBe(429);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({
        error: {
          code: 429,
          status: "RESOURCE_EXHAUSTED",
          message: "wardby_budget_exhausted (limit: 0)",
          type: "wardby_budget_exhausted",
        },
      });
      expect(text).not.toContain(tiny.capability);
      expect(text).not.toContain(FAKE_GEMINI_KEY);
    } finally {
      await server.close();
    }
  });
});
