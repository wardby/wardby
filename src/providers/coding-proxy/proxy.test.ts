import { describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { estimateReservationUsd } from "./metering.js";
import { MemoryProxyLedger } from "./memory-ledger.js";
import {
  MAX_COMMAND_TIMEOUT_MS,
  CodingProxy,
  CodingProxyError,
  CLAUDE_CODE_ANTHROPIC_BETAS,
  PROXY_DEFAULT_MAX_OUTPUT_TOKENS,
  capabilityHash,
  type CreatedCodingProxySession,
  type ProxyResponseSink,
} from "./proxy.js";
import { MAX_COMMAND_TIMEOUT_MS as TOOL_RUNNER_MAX_TIMEOUT_MS } from "../../claude-tool-runner/command.mjs";
import { deriveRegistryToken } from "../../coding/registry/token.js";
import type { ModelPricing } from "../llm/pricing-core.js";
import { shippedCatalog } from "../llm/catalog.js";
import { entryOf } from "../llm/catalog-types.js";
import { WardbyMetrics } from "../../observability/metrics.js";
import type { LlmEffort } from "../llm/types.js";
import { MAX_TOOL_TEXT_BYTES, type ProxyAuditEvent, type ProxyModelTerms, type ProxyProtocol } from "./types.js";
import type { McpToolPin } from "../../core/mcp-tools.js";
import type { CodingToolPin, NativeToolPin } from "../../core/coding-native-tools.js";

const NOW = new Date("2026-09-07T12:00:00.000Z");
const PRICE: ModelPricing = {
  encoding: "o200k_base",
  inputPerMTok: 1,
  cachedInputPerMTok: 0.1,
  cacheWritePerMTok: 2,
  outputPerMTok: 4,
};
const USAGE = {
  input_tokens: 10,
  input_tokens_details: { cached_tokens: 2, cache_write_tokens: 3 },
  output_tokens: 5,
  output_tokens_details: { reasoning_tokens: 1 },
};

const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

function requestBody(stream = false): string {
  return JSON.stringify({ model: "test-model", input: "hello", max_output_tokens: 10, stream });
}

function completedSse(usage: unknown = USAGE): string {
  return (
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"ok"}\n\n' +
    `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { usage } })}\n\n` +
    "data: [DONE]\n\n"
  );
}

class TestSink implements ProxyResponseSink {
  status?: number;
  headers?: Record<string, string>;
  chunks: Buffer[] = [];
  ended = false;
  destroyed = false;
  constructor(private readonly disconnectAfterWrites = Number.POSITIVE_INFINITY) {}
  start(status: number, headers: Record<string, string>) {
    this.status = status;
    this.headers = headers;
  }
  write(chunk: Uint8Array) {
    if (this.chunks.length >= this.disconnectAfterWrites) throw new Error("client_disconnected");
    this.chunks.push(Buffer.from(chunk));
  }
  end() {
    this.ended = true;
  }
  destroy() {
    this.destroyed = true;
  }
  text() {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

interface Harness {
  proxy: CodingProxy;
  ledger: MemoryProxyLedger;
  session: CreatedCodingProxySession;
  fetch: ReturnType<typeof vi.fn>;
  events: ProxyAuditEvent[];
}

async function harness(
  overrides: {
    budgetUsd?: number;
    deadlineAt?: Date;
    fetch?: typeof globalThis.fetch;
    ledger?: MemoryProxyLedger;
    now?: () => Date;
    price?: () => ModelPricing;
    credentials?: { resolve(reference: string): Promise<string> };
    protocol?: ProxyProtocol;
    allowedModels?: string[];
    terms?: ProxyModelTerms;
    leaseMs?: number;
    ownerId?: string;
    mcpTools?: CodingToolPin[];
    skills?: boolean;
    workflow?: boolean;
    subAgents?: boolean;
  } = {},
): Promise<Harness> {
  const ledger = overrides.ledger ?? new MemoryProxyLedger({ now: overrides.now ?? (() => NOW) });
  const events: ProxyAuditEvent[] = [];
  const fetchImpl: typeof globalThis.fetch =
    overrides.fetch ?? (async () => Response.json({ id: "resp", usage: USAGE }, { status: 200 }));
  const fetch = vi.fn(fetchImpl);
  // An explicit `price` (even undefined, meaning "the shipped-catalog fallback") wins;
  // otherwise the test price stands in for the fallback only on a session without terms.
  const pricing = "price" in overrides ? overrides.price : overrides.terms ? undefined : () => PRICE;
  const proxy = new CodingProxy({
    ledger,
    credentials: overrides.credentials ?? { resolve: async () => "UPSTREAM_SECRET" },
    fetch,
    now: overrides.now ?? (() => NOW),
    pricing,
    pricingVersion: pricing ? "test-v1" : undefined,
    audit: (event) => events.push(event),
    leaseMs: overrides.leaseMs,
    ownerId: overrides.ownerId,
  });
  const session = await proxy.createSession({
    runId: `run-${Math.random()}`,
    credentialRef: overrides.protocol === "anthropic-messages" ? "anthropic/project-a" : "openai/project-a",
    protocol: overrides.protocol ?? "openai-responses",
    allowedModels: overrides.allowedModels ?? [
      overrides.protocol === "anthropic-messages" ? "claude-sonnet-5" : "test-model",
    ],
    deadlineAt: overrides.deadlineAt ?? new Date(NOW.getTime() + 60_000),
    budgetUsd: overrides.budgetUsd ?? 1,
    terms: overrides.terms,
    ...(overrides.mcpTools ? { mcpTools: overrides.mcpTools, mcpTokenHash: `mcp-hash-${Math.random()}` } : {}),
    ...(overrides.workflow ? { workflow: true } : {}),
    ...(overrides.skills ? { skills: true } : {}),
    ...(overrides.subAgents ? { subAgents: true } : {}),
  });
  return { proxy, ledger, session, fetch, events };
}

async function execute(h: Harness, key: string, sink = new TestSink(), body = requestBody()): Promise<TestSink> {
  await h.proxy.execute(
    {
      bearer: h.session.capability,
      protocol: h.session.protocol,
      rawBody: body,
      requestKey: key,
      anthropicBeta: h.session.protocol === "anthropic-messages" ? CLAUDE_CODE_ANTHROPIC_BETAS.join(",") : undefined,
    },
    sink,
  );
  return sink;
}

function reservedRequestId(events: ProxyAuditEvent[]): string {
  return events.find((event) => event.type === "request.reserved")!.requestId!;
}

describe("CodingProxy", () => {
  it("injects only the resolved upstream credential and persists authoritative usage before responding", async () => {
    const response = JSON.parse(await fixture("openai-responses-response.json"));
    const h = await harness({ fetch: async () => Response.json(response) });
    const sink = await execute(h, "request-1", new TestSink(), await fixture("openai-responses-request.json"));

    expect(sink.status).toBe(200);
    expect(sink.ended).toBe(true);
    const init = h.fetch.mock.calls[0][1] as RequestInit;
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer UPSTREAM_SECRET");
    expect(JSON.parse(init.body as string)).toMatchObject({ model: "test-model", store: false, background: false });
    expect(init.body).not.toContain(h.session.capability);
    const request = await h.ledger.getRequest(reservedRequestId(h.events));
    expect(request).toMatchObject({
      status: "completed",
      usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 2, cacheWriteTokens: 3, reasoningTokens: 1 },
    });
    expect(JSON.stringify(h.events)).not.toContain("UPSTREAM_SECRET");
    expect(JSON.stringify(h.events)).not.toContain("hello");
  });

  it("adds a budgeted output ceiling when the Codex SDK omits max_output_tokens", async () => {
    const h = await harness();
    const body = JSON.stringify({ model: "test-model", input: "hello", stream: false });

    await execute(h, "codex-sdk-request", new TestSink(), body);

    const init = h.fetch.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(init.body as string)).toMatchObject({
      max_output_tokens: PROXY_DEFAULT_MAX_OUTPUT_TOKENS,
      store: false,
      background: false,
    });
    expect(h.events.find((event) => event.type === "request.reserved")?.reservationUsd).toBeGreaterThan(0);
  });

  it("stores the hash of a registry-only token derived from each new capability", async () => {
    const h = await harness();
    const session = await h.ledger.findSessionByCapabilityHash(capabilityHash(h.session.capability));
    expect(session?.registryTokenHash).toBe(capabilityHash(deriveRegistryToken(h.session.capability)));
  });

  it("rejects invalid capabilities and models without resolving credentials or calling upstream", async () => {
    const resolve = vi.fn(async () => "secret");
    const h = await harness({ credentials: { resolve } });
    await expect(
      h.proxy.execute(
        { bearer: "wrong", protocol: "openai-responses", rawBody: requestBody(), requestKey: "a" },
        new TestSink(),
      ),
    ).rejects.toMatchObject({ status: 401 });
    const other = JSON.stringify({ model: "other", input: "x", max_output_tokens: 10, stream: false });
    await expect(
      h.proxy.execute(
        { bearer: h.session.capability, protocol: "openai-responses", rawBody: other, requestKey: "b" },
        new TestSink(),
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(resolve).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("fails session creation closed for an unknown model", async () => {
    const proxy = new CodingProxy({
      ledger: new MemoryProxyLedger(),
      credentials: { resolve: async () => "secret" },
      pricing: () => {
        throw new Error("unknown");
      },
    });
    await expect(
      proxy.createSession({
        runId: "run",
        credentialRef: "ref",
        protocol: "openai-responses",
        allowedModels: ["unknown"],
        deadlineAt: new Date(Date.now() + 60_000),
        budgetUsd: 1,
      }),
    ).rejects.toThrow("unknown");
  });

  describe("MCP tools", () => {
    const pin = {
      exposedName: "docs__search",
      toolName: "search",
      serverId: "server-1",
      serverName: "docs",
      definition: { description: "Search", inputSchema: { type: "object" } },
    };
    const create = (ledger: MemoryProxyLedger, extra: object) =>
      new CodingProxy({ ledger, credentials: { resolve: async () => "secret" }, pricing: () => PRICE }).createSession({
        runId: `run-${Math.random()}`,
        credentialRef: "ref",
        protocol: "openai-responses",
        allowedModels: ["test-model"],
        deadlineAt: new Date(Date.now() + 60_000),
        budgetUsd: 1,
        ...extra,
      });

    it("stores a run's pins and MCP token hash on its session", async () => {
      const ledger = new MemoryProxyLedger();
      const created = await create(ledger, { mcpTools: [pin], mcpTokenHash: "mcp-hash" });
      expect(await ledger.findSessionByMcpTokenHash("mcp-hash")).toMatchObject({
        id: created.id,
        mcpTools: [pin],
        mcpCallCount: 0,
      });
      expect(created).not.toHaveProperty("mcpTokenHash");
    });

    it("creates a session without MCP fields exactly as before", async () => {
      const ledger = new MemoryProxyLedger();
      const created = await create(ledger, {});
      expect(await ledger.findSessionByCapabilityHash(capabilityHash(created.capability))).toMatchObject({
        mcpTools: null,
        mcpTokenHash: null,
        mcpCallCount: 0,
      });
    });

    it.each([
      ["pins without a token hash", { mcpTools: [pin] }],
      ["a token hash without pins", { mcpTokenHash: "h" }],
      ["an empty pin list", { mcpTools: [], mcpTokenHash: "h" }],
    ])("refuses %s", async (_label, extra) => {
      await expect(create(new MemoryProxyLedger(), extra)).rejects.toThrow("invalid_proxy_mcp_tools");
    });
  });

  it("refuses when a reservation lands exactly on the remaining budget", async () => {
    const raw = requestBody();
    const normalized = JSON.stringify({ ...JSON.parse(raw), store: false, background: false });
    const exactBudget = estimateReservationUsd(Buffer.byteLength(normalized), 10, PRICE);
    const h = await harness({ budgetUsd: exactBudget });
    await expect(execute(h, "boundary")).rejects.toMatchObject({ status: 429, code: "wardby_budget_exhausted" });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("records the first budget refusal on the session", async () => {
    const raw = requestBody();
    const normalized = JSON.stringify({ ...JSON.parse(raw), store: false, background: false });
    const exactBudget = estimateReservationUsd(Buffer.byteLength(normalized), 10, PRICE);
    let now = NOW;
    const h = await harness({ budgetUsd: exactBudget, now: () => now });
    const hash = capabilityHash(h.session.capability);
    expect((await h.ledger.findSessionByCapabilityHash(hash))?.budgetExhaustedAt ?? null).toBeNull();
    await expect(execute(h, "first")).rejects.toMatchObject({ code: "wardby_budget_exhausted" });
    now = new Date(NOW.getTime() + 1_000);
    await expect(execute(h, "second")).rejects.toMatchObject({ code: "wardby_budget_exhausted" });
    expect((await h.ledger.findSessionByCapabilityHash(hash))?.budgetExhaustedAt).toEqual(NOW);
  });

  it("tells the executor whether a session was refused for budget", async () => {
    const raw = requestBody();
    const normalized = JSON.stringify({ ...JSON.parse(raw), store: false, background: false });
    const h = await harness({ budgetUsd: estimateReservationUsd(Buffer.byteLength(normalized), 10, PRICE) });
    expect(await h.proxy.budgetExhausted(h.session.id)).toBe(false);
    await expect(execute(h, "first")).rejects.toMatchObject({ code: "wardby_budget_exhausted" });
    expect(await h.proxy.budgetExhausted(h.session.id)).toBe(true);
    expect(await h.proxy.budgetExhausted("no-such-session")).toBe(false);
  });

  it("serializes concurrent reservations so only one request can consume the remaining budget", async () => {
    const raw = requestBody();
    const normalized = JSON.stringify({ ...JSON.parse(raw), store: false, background: false });
    const one = estimateReservationUsd(Buffer.byteLength(normalized), 10, PRICE);
    let releaseFetch!: () => void;
    const wait = new Promise<void>((resolve) => (releaseFetch = resolve));
    const h = await harness({
      budgetUsd: one * 2,
      fetch: async () => {
        await wait;
        return Response.json({ usage: USAGE });
      },
    });
    const first = execute(h, "race-a");
    const second = execute(h, "race-b");
    await expect(second).rejects.toMatchObject({ status: 429 });
    releaseFetch();
    await first;
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not send a completed request upstream twice on retry", async () => {
    const h = await harness();
    await execute(h, "same-key");
    await expect(execute(h, "same-key")).rejects.toMatchObject({ status: 409, code: "duplicate_completed" });
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([429, 500, 503])("releases a known non-billed HTTP %i response reservation", async (status) => {
    let calls = 0;
    const h = await harness({
      fetch: async () => {
        calls += 1;
        return calls === 1 ? Response.json({ secret: "PROVIDER_DETAIL" }, { status }) : Response.json({ usage: USAGE });
      },
    });
    const first = await execute(h, `failure-${status}`);
    expect(first.status).toBe(status);
    expect(first.text()).not.toContain("PROVIDER_DETAIL");
    await execute(h, `recovery-${status}`);
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it("continues draining and accounts for a stream after the client disconnects", async () => {
    const h = await harness({
      fetch: async () => new Response(completedSse(), { headers: { "content-type": "text/event-stream" } }),
    });
    await execute(h, "disconnect", new TestSink(0), requestBody(true));
    expect((await h.ledger.getRequest(reservedRequestId(h.events)))?.status).toBe("completed");
    expect(h.events.some((event) => event.type === "response.completed")).toBe(true);
  });

  it("settles a truncated stream at an estimate and keeps it uncertain", async () => {
    const raw = requestBody(true);
    const normalized = JSON.stringify({ ...JSON.parse(raw), store: false, background: false });
    const one = estimateReservationUsd(Buffer.byteLength(normalized), 10, PRICE);
    let call = 0;
    const h = await harness({
      budgetUsd: one * 2,
      fetch: async () => {
        call += 1;
        if (call === 1)
          return new Response(
            'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"x"}\n\n',
          );
        return new Response(completedSse(USAGE), { headers: { "content-type": "text/event-stream" } });
      },
    });
    await expect(execute(h, "truncated", new TestSink(), raw)).rejects.toMatchObject({ status: 502 });
    const request = (await h.ledger.getRequest(reservedRequestId(h.events)))!;
    expect(request.status).toBe("uncertain");
    expect(request.costEstimated).toBe(true);
    await expect(execute(h, "after-truncated", new TestSink(), raw)).resolves.toBeDefined();
  });

  it("uses the reservation's pricing snapshot if registry rates change in flight", async () => {
    let current = { ...PRICE };
    const h = await harness({
      price: () => current,
      fetch: async () => {
        current = { ...PRICE, inputPerMTok: 10_000, outputPerMTok: 10_000 };
        return Response.json({ usage: USAGE });
      },
    });
    await execute(h, "price-snapshot");
    const request = await h.ledger.getRequest(reservedRequestId(h.events));
    expect(request?.pricing.inputPerMTok).toBe(PRICE.inputPerMTok);
    expect(request?.actualCostUsd).toBe((8 * 1 + 2 * 0.1 + 3 * 2 + 5 * 4) / 1_000_000);
  });

  it("preserves duplicate and uncertain state across a proxy restart", async () => {
    const ledger = new MemoryProxyLedger();
    const first = await harness({ ledger });
    await execute(first, "durable");
    const secondFetch = vi.fn(async () => Response.json({ usage: USAGE }));
    const restarted = new CodingProxy({
      ledger,
      credentials: { resolve: async () => "secret" },
      fetch: secondFetch,
      now: () => NOW,
      pricing: () => PRICE,
    });
    await expect(
      restarted.execute(
        {
          bearer: first.session.capability,
          protocol: "openai-responses",
          rawBody: requestBody(),
          requestKey: "durable",
        },
        new TestSink(),
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(secondFetch).not.toHaveBeenCalled();
  });

  it("rejects expired and cancelled sessions before calling upstream", async () => {
    let current = NOW;
    const h = await harness({ now: () => current });
    current = new Date(NOW.getTime() + 120_000);
    await expect(execute(h, "expired")).rejects.toMatchObject({ status: 403, code: "session_expired" });
    current = NOW;
    await h.proxy.cancelSession(h.session.id);
    await expect(execute(h, "cancelled")).rejects.toMatchObject({ status: 403, code: "session_cancelled" });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("aborts an in-flight provider request when its session is cancelled", async () => {
    const h = await harness({
      fetch: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    });
    const pending = execute(h, "cancel-in-flight");
    await vi.waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1));
    await h.proxy.cancelSession(h.session.id);
    await expect(pending).rejects.toMatchObject({ status: 502 });
    expect((await h.ledger.getRequest(reservedRequestId(h.events)))?.status).toBe("uncertain");
  });

  it("forwards an upstream failure without usage, holds the reservation, and records the upstream's error code", async () => {
    const frame =
      'event: response.failed\ndata: {"type":"response.failed","response":{"usage":null,"error":{"code":"insufficient_quota","message":"private text"}}}';
    const h = await harness({
      fetch: async () => new Response(`${frame}\n\n`, { headers: { "content-type": "text/event-stream" } }),
    });
    const sink = await execute(h, "failed-terminal", new TestSink(), requestBody(true));
    // The client sees the upstream's own failure event and a cleanly ended stream, not a cut connection.
    expect(sink.destroyed).toBe(false);
    expect(sink.ended).toBe(true);
    expect(sink.text()).toContain("response.failed");
    expect((await h.ledger.getRequest(reservedRequestId(h.events)))?.status).toBe("uncertain");
    const uncertain = h.events.find((event) => event.type === "request.uncertain");
    expect(uncertain).toMatchObject({ reason: "upstream_failed:insufficient_quota", contentType: "text/event-stream" });
    expect(JSON.stringify(h.events)).not.toContain("private text");
  });

  it("audits an upstream failure followed by a malformed frame as uncertain exactly once", async () => {
    const failed =
      'event: response.failed\ndata: {"type":"response.failed","response":{"usage":null,"error":{"code":"server_error"}}}';
    const malformed = 'event: response.completed\ndata: {"type":"response.completed","response":{"usage":null}}';
    const h = await harness({
      fetch: async () =>
        new Response(`${failed}\n\n${malformed}\n\n`, { headers: { "content-type": "text/event-stream" } }),
    });
    await expect(execute(h, "failed-then-malformed", new TestSink(), requestBody(true))).rejects.toBeInstanceOf(
      CodingProxyError,
    );
    expect((await h.ledger.getRequest(reservedRequestId(h.events)))?.status).toBe("uncertain");
    const uncertain = h.events.filter((event) => event.type === "request.uncertain");
    expect(uncertain).toEqual([expect.objectContaining({ reason: "upstream_failed:server_error" })]);
  });

  it("records the first relayed upstream failure's code on the session, for the executor", async () => {
    const failing = (code: string) =>
      new Response(
        `event: error\ndata: ${JSON.stringify({ type: "error", error: { code, message: "private text" } })}\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    const codes = ["project_spend_limit_exceeded", "rate_limit_exceeded"];
    const h = await harness({ fetch: async () => failing(codes.shift()!) });
    const hash = capabilityHash(h.session.capability);
    expect(await h.proxy.upstreamFailure(h.session.id)).toBeNull();
    await execute(h, "first-failure", new TestSink(), requestBody(true));
    await execute(h, "second-failure", new TestSink(), requestBody(true));
    expect(await h.proxy.upstreamFailure(h.session.id)).toBe("project_spend_limit_exceeded");
    expect((await h.ledger.findSessionByCapabilityHash(hash))?.upstreamFailure).toBe("project_spend_limit_exceeded");
    expect(await h.proxy.upstreamFailure("no-such-session")).toBeNull();
  });

  it("records a rejected upstream's error code, or its status when the body names none", async () => {
    const quota = await harness({
      fetch: async () =>
        Response.json({ error: { code: "insufficient_quota", message: "private text" } }, { status: 429 }),
    });
    const sink = await execute(quota, "rejected-quota");
    expect(sink.status).toBe(429);
    expect(sink.text()).not.toContain("private text");
    // The OpenAI/Anthropic shape is unchanged, quota code or not.
    expect(sink.text()).toBe(JSON.stringify({ error: { type: "upstream_rejected", message: "upstream_rejected" } }));
    expect(await quota.proxy.upstreamFailure(quota.session.id)).toBe("insufficient_quota");

    const outage = await harness({ fetch: async () => new Response("<html>bad gateway</html>", { status: 503 }) });
    const outageSink = await execute(outage, "rejected-outage");
    expect(outageSink.text()).toBe(
      JSON.stringify({ error: { type: "upstream_rejected", message: "upstream_rejected" } }),
    );
    expect(await outage.proxy.upstreamFailure(outage.session.id)).toBe("http_503");

    const unsafe = await harness({
      fetch: async () => Response.json({ error: { code: "has spaces in it", type: "no good!" } }, { status: 400 }),
    });
    await execute(unsafe, "rejected-unsafe");
    expect(await unsafe.proxy.upstreamFailure(unsafe.session.id)).toBe("http_400");
  });

  it("still rejects a terminal event whose usage is malformed, recording why", async () => {
    const h = await harness({
      fetch: async () =>
        new Response('event: response.completed\ndata: {"type":"response.completed","response":{"usage":null}}\n\n'),
    });
    await expect(execute(h, "malformed-terminal", new TestSink(), requestBody(true))).rejects.toBeInstanceOf(
      CodingProxyError,
    );
    expect((await h.ledger.getRequest(reservedRequestId(h.events)))?.status).toBe("uncertain");
    expect(h.events.find((event) => event.type === "request.uncertain")).toMatchObject({
      reason: "terminal_usage_missing",
    });
  });

  it("records why a stream was cut, with the upstream's content type and encoding", async () => {
    const h = await harness({
      fetch: async () =>
        new Response('event: response.output_text.delta\ndata: {"delta":"x"}\n\n', {
          headers: { "content-type": "text/event-stream", "content-encoding": "zstd" },
        }),
    });
    await expect(execute(h, "cut", new TestSink(), requestBody(true))).rejects.toMatchObject({ status: 502 });
    expect(h.events.find((event) => event.type === "request.uncertain")).toMatchObject({
      reason: "terminal_usage_missing",
      contentType: "text/event-stream",
      contentEncoding: "zstd",
    });
  });

  it("asks the upstream for an uncompressed response", async () => {
    const h = await harness();
    await execute(h, "identity");
    const init = h.fetch.mock.calls[0][1] as RequestInit;
    expect(new Headers(init.headers).get("accept-encoding")).toBe("identity");
  });
});

describe("model terms from the session", () => {
  const sonnet = shippedCatalog().require("claude-sonnet-5");
  const haiku = shippedCatalog().require("claude-haiku-4-5");
  const anthropicResponse = async () => {
    const response = JSON.parse(await fixture("anthropic-message-response.json"));
    return async () => Response.json(response);
  };
  const anthropicBody = async (model: string, name = "anthropic-sdk-request.json") => {
    const body = JSON.parse(await fixture(name));
    body.stream = false;
    body.model = model;
    return JSON.stringify(body);
  };

  it("sends a Claude Code body again after the upstream rejected it (no idempotency header)", async () => {
    let calls = 0;
    const response = JSON.parse(await fixture("anthropic-message-response.json"));
    const h = await harness({
      protocol: "anthropic-messages",
      fetch: async () =>
        ++calls === 1
          ? Response.json({ type: "error", error: { type: "overloaded_error" } }, { status: 529 })
          : Response.json(response),
    });
    const raw = await anthropicBody("claude-sonnet-5");
    const send = async () => {
      const sink = new TestSink();
      await h.proxy.execute(
        {
          bearer: h.session.capability,
          protocol: "anthropic-messages",
          rawBody: raw,
          anthropicBeta: CLAUDE_CODE_ANTHROPIC_BETAS.join(","),
        },
        sink,
      );
      return sink;
    };
    expect((await send()).status).toBe(529);
    expect((await send()).status).toBe(200);
    expect(h.fetch).toHaveBeenCalledTimes(2);
    expect(h.events.some((e) => e.type === "request.taken_over")).toBe(false);
    // Once it has completed, the same body is never sent again.
    await expect(send()).rejects.toMatchObject({ status: 409, code: "duplicate_completed" });
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it("prices from the session's stored entry and tags requests with its version", async () => {
    const h = await harness({
      protocol: "anthropic-messages",
      allowedModels: ["claude-sonnet-5"],
      fetch: await anthropicResponse(),
      terms: { version: "2026-10-04T00:00:00.000Z", entry: { ...entryOf(sonnet), outputPerMTok: 99 } },
      price: () => {
        throw new Error("the fallback must not be consulted when the session has terms");
      },
    });
    await execute(h, "terms-priced", new TestSink(), await anthropicBody("claude-sonnet-5"));
    const request = await h.ledger.getRequest(reservedRequestId(h.events));
    expect(request?.pricing).toEqual({
      version: "2026-10-04T00:00:00.000Z",
      encoding: sonnet.encoding,
      inputPerMTok: sonnet.inputPerMTok,
      outputPerMTok: 99,
      cachedInputPerMTok: sonnet.cachedInputPerMTok,
      cacheWritePerMTok: sonnet.cacheWritePerMTok,
    });
  });

  it("takes manual thinking from the stored entry, not a hardcoded model list", async () => {
    // An added model with manual thinking: before the catalog only claude-haiku-4-5 could send budget_tokens.
    const added = { ...entryOf(haiku), modelId: "claude-added-manual" };
    const h = await harness({
      protocol: "anthropic-messages",
      allowedModels: ["claude-added-manual"],
      fetch: await anthropicResponse(),
      terms: { version: "v", entry: added },
    });
    await execute(
      h,
      "terms-manual",
      new TestSink(),
      await anthropicBody("claude-added-manual", "anthropic-sdk-request-haiku-4-5.json"),
    );
    expect(h.fetch).toHaveBeenCalledTimes(1);
    const forwarded = JSON.parse((h.fetch.mock.calls[0][1] as RequestInit).body as string);
    expect(forwarded.thinking).toEqual({ type: "enabled", budget_tokens: 4095 });
  });

  it("refuses adaptive thinking for a manual-thinking entry", async () => {
    const h = await harness({
      protocol: "anthropic-messages",
      allowedModels: ["claude-haiku-4-5"],
      terms: { version: "v", entry: entryOf(haiku) },
    });
    await expect(
      execute(h, "terms-adaptive", new TestSink(), await anthropicBody("claude-haiku-4-5")),
    ).rejects.toMatchObject({ status: 400, code: "unsupported_anthropic_feature" });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("refuses manual thinking for an adaptive entry, even on a model id the shipped catalog calls manual", async () => {
    const h = await harness({
      protocol: "anthropic-messages",
      allowedModels: ["claude-haiku-4-5"],
      terms: { version: "v", entry: { ...entryOf(haiku), thinkingMode: "adaptive" } },
    });
    await expect(
      execute(
        h,
        "terms-adaptive-only",
        new TestSink(),
        await anthropicBody("claude-haiku-4-5", "anthropic-sdk-request-haiku-4-5.json"),
      ),
    ).rejects.toMatchObject({ status: 400, code: "unsupported_anthropic_feature" });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  describe("effort levels come from the session's catalog entry", () => {
    const opus = {
      ...entryOf(sonnet),
      modelId: "claude-opus-5-5",
      efforts: ["low", "medium", "high", "xhigh", "max"] as const,
    };
    const withEffort = async (model: string, effort: unknown) => {
      const body = JSON.parse(await anthropicBody(model));
      body.output_config = { effort };
      return JSON.stringify(body);
    };
    const run = (h: Awaited<ReturnType<typeof harness>>, key: string, body: string, beta: string) =>
      h.proxy.execute(
        {
          bearer: h.session.capability,
          protocol: "anthropic-messages",
          rawBody: body,
          requestKey: key,
          anthropicBeta: beta,
        },
        new TestSink(),
      );

    it("forwards the effort level a model defaults to when its entry accepts it (Opus 5.5 sends medium)", async () => {
      const h = await harness({
        protocol: "anthropic-messages",
        allowedModels: ["claude-opus-5-5"],
        terms: { version: "v", entry: { ...opus, efforts: [...opus.efforts] } },
        fetch: await anthropicResponse(),
      });
      const beta = [...CLAUDE_CODE_ANTHROPIC_BETAS, "per-turn-control-2026-07-01"].join(",");
      await run(h, "opus-medium", await withEffort("claude-opus-5-5", "medium"), beta);
      expect(h.fetch).toHaveBeenCalledTimes(1);
      const init = h.fetch.mock.calls[0][1] as RequestInit;
      expect(JSON.parse(init.body as string).output_config).toEqual({ effort: "medium" });
      expect(new Headers(init.headers).get("anthropic-beta")?.split(",")).toContain("per-turn-control-2026-07-01");
    });

    it("forwards the request the pinned Agent SDK sends for Opus 5.5, with its real beta header", async () => {
      const h = await harness({
        protocol: "anthropic-messages",
        allowedModels: ["claude-opus-5-5"],
        terms: { version: "v", entry: { ...opus, efforts: [...opus.efforts] } },
        fetch: await anthropicResponse(),
      });
      const body = JSON.parse(await fixture("anthropic-sdk-request-opus-5-5.json"));
      body.stream = false;
      // Exactly what Claude Code 2.1.286 sent for this model (compatibility.test.mjs pins the same set).
      const beta =
        "claude-code-20250219,interleaved-thinking-2025-05-14,thinking-token-count-2026-05-13,context-management-2025-06-27,prompt-caching-scope-2026-01-05,mid-conversation-system-2026-04-07,per-turn-control-2026-07-01,effort-2025-11-24";
      await run(h, "opus-captured", JSON.stringify(body), beta);
      expect(h.fetch).toHaveBeenCalledTimes(1);
      const forwarded = JSON.parse((h.fetch.mock.calls[0][1] as RequestInit).body as string);
      expect(forwarded.model).toBe("claude-opus-5-5");
      expect(forwarded.output_config).toEqual({ effort: "medium" });
      expect(forwarded.thinking).toEqual({ type: "adaptive" });
    });

    it.each(["low", "xhigh", "max"])("forwards %s when the entry lists it", async (effort) => {
      const h = await harness({
        protocol: "anthropic-messages",
        allowedModels: ["claude-opus-5-5"],
        terms: { version: "v", entry: { ...opus, efforts: [...opus.efforts] } },
        fetch: await anthropicResponse(),
      });
      await run(
        h,
        `opus-${effort}`,
        await withEffort("claude-opus-5-5", effort),
        CLAUDE_CODE_ANTHROPIC_BETAS.join(","),
      );
      expect(h.fetch).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["a level the entry does not list", ["high"], "medium"],
      ["any level when the entry lists none", [], "high"],
      ["an unknown level", ["low", "medium", "high", "xhigh", "max"], "ultra"],
      ["a non-string level", ["high"], 3],
    ])("refuses %s before calling upstream", async (_label, efforts, effort) => {
      const h = await harness({
        protocol: "anthropic-messages",
        allowedModels: ["claude-opus-5-5"],
        terms: {
          version: "v",
          entry: { ...opus, efforts: efforts as LlmEffort[] },
        },
        fetch: await anthropicResponse(),
      });
      await expect(
        run(
          h,
          `opus-refused-${String(effort)}`,
          await withEffort("claude-opus-5-5", effort),
          CLAUDE_CODE_ANTHROPIC_BETAS.join(","),
        ),
      ).rejects.toMatchObject({ status: 400, code: "unsupported_anthropic_feature" });
      expect(h.fetch).not.toHaveBeenCalled();
    });

    describe("per-turn effort (an effort-only system message)", () => {
      const CAPTURED_BETA = [...CLAUDE_CODE_ANTHROPIC_BETAS, "per-turn-control-2026-07-01"].join(",");
      const capturedWith = async (edit: (body: { messages: Array<Record<string, unknown>> }) => void) => {
        const body = JSON.parse(await fixture("anthropic-sdk-request-opus-5-5.json"));
        body.stream = false;
        edit(body);
        return JSON.stringify(body);
      };
      const opusHarness = async (efforts: LlmEffort[] = [...opus.efforts]) =>
        harness({
          protocol: "anthropic-messages",
          allowedModels: ["claude-opus-5-5"],
          terms: { version: "v", entry: { ...opus, efforts } },
          fetch: await anthropicResponse(),
        });
      const effortMessage = (body: { messages: Array<Record<string, unknown>> }) =>
        body.messages.find((m) => m.role === "system" && m.output_config)!;

      it.each([
        [
          "without the per-turn-control beta",
          CLAUDE_CODE_ANTHROPIC_BETAS.join(","),
          () => {},
          "anthropic_beta_required",
        ],
        [
          "with text alongside the effort",
          CAPTURED_BETA,
          (b: { messages: Array<Record<string, unknown>> }) =>
            (effortMessage(b).content = [{ type: "text", text: "x" }]),
          "unsupported_anthropic_feature",
        ],
        [
          "at a level the entry does not list",
          CAPTURED_BETA,
          (b: { messages: Array<Record<string, unknown>> }) => (effortMessage(b).output_config = { effort: "ultra" }),
          "unsupported_anthropic_feature",
        ],
        [
          "with another output_config field",
          CAPTURED_BETA,
          (b: { messages: Array<Record<string, unknown>> }) =>
            (effortMessage(b).output_config = { effort: "medium", format: { type: "json_schema" } }),
          "unsupported_anthropic_feature",
        ],
        [
          "on a user message",
          CAPTURED_BETA,
          (b: { messages: Array<Record<string, unknown>> }) => (b.messages[0].output_config = { effort: "medium" }),
          "unsupported_anthropic_feature",
        ],
      ])("refuses it %s before calling upstream", async (_label, beta, edit, code) => {
        const h = await opusHarness();
        await expect(run(h, `per-turn-${_label}`, await capturedWith(edit), beta)).rejects.toMatchObject({
          status: 400,
          code,
        });
        expect(h.fetch).not.toHaveBeenCalled();
      });

      it("refuses it without the mid-conversation-system beta", async () => {
        const h = await opusHarness();
        const beta = [...CLAUDE_CODE_ANTHROPIC_BETAS, "per-turn-control-2026-07-01"]
          .filter((b) => b !== "mid-conversation-system-2026-04-07")
          .join(",");
        await expect(run(h, "per-turn-no-midconv", await capturedWith(() => {}), beta)).rejects.toMatchObject({
          status: 400,
          code: "anthropic_beta_required",
        });
        expect(h.fetch).not.toHaveBeenCalled();
      });

      it("refuses it for a manual-thinking model", async () => {
        const h = await harness({
          protocol: "anthropic-messages",
          allowedModels: ["claude-opus-5-5"],
          terms: { version: "v", entry: { ...opus, efforts: [...opus.efforts], thinkingMode: "manual" } },
          fetch: await anthropicResponse(),
        });
        const body = await capturedWith((b) => {
          delete (b as Record<string, unknown>).output_config;
          delete (b as Record<string, unknown>).thinking;
        });
        await expect(run(h, "per-turn-manual", body, CAPTURED_BETA)).rejects.toMatchObject({
          status: 400,
          code: "unsupported_anthropic_feature",
        });
        expect(h.fetch).not.toHaveBeenCalled();
      });
    });

    it("still refuses a beta header outside the reviewed set", async () => {
      const h = await harness({
        protocol: "anthropic-messages",
        allowedModels: ["claude-opus-5-5"],
        terms: { version: "v", entry: { ...opus, efforts: [...opus.efforts] } },
        fetch: await anthropicResponse(),
      });
      const beta = [...CLAUDE_CODE_ANTHROPIC_BETAS, "afk-mode-2026-01-31"].join(",");
      await expect(
        run(h, "opus-unknown-beta", await withEffort("claude-opus-5-5", "medium"), beta),
      ).rejects.toMatchObject({
        status: 400,
        code: "invalid_anthropic_beta",
      });
      expect(h.fetch).not.toHaveBeenCalled();
    });
  });

  it("refuses a session whose terms are for a different model", async () => {
    await expect(
      harness({
        protocol: "anthropic-messages",
        allowedModels: ["claude-sonnet-5"],
        terms: { version: "v", entry: entryOf(haiku) },
      }),
    ).rejects.toThrow(/invalid_proxy_model_terms/);
  });

  it("refuses terms whose provider does not serve the session's protocol", async () => {
    await expect(
      harness({
        protocol: "openai-responses",
        allowedModels: ["claude-sonnet-5"],
        terms: { version: "v", entry: entryOf(sonnet) },
      }),
    ).rejects.toThrow(/invalid_proxy_model_terms/);
  });

  it("refuses terms the ledger cannot read back (the in-memory ledger validates like the database one)", async () => {
    await expect(
      harness({
        protocol: "anthropic-messages",
        allowedModels: ["claude-sonnet-5"],
        terms: { version: "v", entry: { ...entryOf(sonnet), cachedInputPerMTok: -1 } },
      }),
    ).rejects.toThrow(/invalid_proxy_session_terms/);
    await expect(
      harness({
        protocol: "anthropic-messages",
        allowedModels: ["claude-sonnet-5"],
        terms: { version: "", entry: entryOf(sonnet) },
      }),
    ).rejects.toThrow(/invalid_proxy_session_terms/);
  });

  it("refuses terms on a session that allows more than one model", async () => {
    await expect(
      harness({
        protocol: "anthropic-messages",
        allowedModels: ["claude-sonnet-5", "claude-haiku-4-5"],
        terms: { version: "v", entry: entryOf(sonnet) },
      }),
    ).rejects.toThrow(/invalid_proxy_model_terms/);
  });

  it("falls back to the shipped catalog for a session with no terms (created before the catalog)", async () => {
    const h = await harness({
      protocol: "anthropic-messages",
      allowedModels: ["claude-sonnet-5"],
      fetch: await anthropicResponse(),
      price: undefined,
    });
    await execute(h, "no-terms", new TestSink(), await anthropicBody("claude-sonnet-5"));
    const request = await h.ledger.getRequest(reservedRequestId(h.events));
    expect(request?.pricing).toMatchObject({ version: "shipped:2026-11-25", outputPerMTok: sonnet.outputPerMTok });
  });

  it("refuses a no-terms session for a model the shipped catalog lacks or files under the other protocol", async () => {
    await expect(
      harness({ protocol: "anthropic-messages", allowedModels: ["claude-not-shipped"], price: undefined }),
    ).rejects.toThrow();
    await expect(
      harness({ protocol: "openai-responses", allowedModels: ["claude-sonnet-5"], price: undefined }),
    ).rejects.toThrow(/unknown_model/);
  });
});

describe("CodingProxy Anthropic Messages", () => {
  describe("Claude Haiku 4.5 (manual extended thinking, no effort)", () => {
    const haiku = () => harness({ protocol: "anthropic-messages", allowedModels: ["claude-haiku-4-5"] });
    const haikuBody = async (edit: (body: Record<string, unknown>) => void = () => {}) => {
      const body = JSON.parse(await fixture("anthropic-sdk-request-haiku-4-5.json"));
      body.stream = false;
      edit(body);
      return JSON.stringify(body);
    };

    it("forwards the request the pinned Agent SDK sends for Haiku 4.5", async () => {
      const h = await haiku();
      await execute(h, "haiku-captured", new TestSink(), await haikuBody());
      expect(h.fetch).toHaveBeenCalledTimes(1);
      const forwarded = JSON.parse((h.fetch.mock.calls[0][1] as RequestInit).body as string);
      expect(forwarded.model).toBe("claude-haiku-4-5");
      expect(forwarded.thinking).toEqual({ type: "enabled", budget_tokens: 4095 });
      expect(forwarded).not.toHaveProperty("output_config");
    });

    it("forwards the worker's default 32000 max_tokens with a 31999-token thinking budget", async () => {
      const h = await haiku();
      const body = await haikuBody((b) => {
        b.max_tokens = 32_000;
        b.thinking = { type: "enabled", budget_tokens: 31_999 };
      });
      await execute(h, "haiku-32k", new TestSink(), body);
      expect(h.fetch).toHaveBeenCalledTimes(1);
      const forwarded = JSON.parse((h.fetch.mock.calls[0][1] as RequestInit).body as string);
      expect(forwarded.max_tokens).toBe(32_000);
      expect(forwarded.thinking).toEqual({ type: "enabled", budget_tokens: 31_999 });
    });

    it.each([
      ["adaptive thinking", (b: Record<string, unknown>) => (b.thinking = { type: "adaptive" })],
      ["an effort level", (b: Record<string, unknown>) => (b.output_config = { effort: "high" })],
      [
        "a budget at max_tokens",
        (b: Record<string, unknown>) => (b.thinking = { type: "enabled", budget_tokens: 4096 }),
      ],
      ["a budget under 1024", (b: Record<string, unknown>) => (b.thinking = { type: "enabled", budget_tokens: 1023 })],
      [
        "a fractional budget",
        (b: Record<string, unknown>) => (b.thinking = { type: "enabled", budget_tokens: 2048.5 }),
      ],
      [
        "an unknown thinking field",
        (b: Record<string, unknown>) => (b.thinking = { type: "enabled", budget_tokens: 2048, display: "summarized" }),
      ],
    ])("refuses Haiku 4.5 with %s before calling upstream", async (_label, edit) => {
      const h = await haiku();
      await expect(execute(h, "haiku-refused", new TestSink(), await haikuBody(edit))).rejects.toMatchObject({
        status: 400,
        code: "unsupported_anthropic_feature",
      });
      expect(h.fetch).not.toHaveBeenCalled();
    });

    it("forwards an adaptive-thinking request at the worker's default 32000 max_tokens", async () => {
      const h = await harness({ protocol: "anthropic-messages" });
      const body = JSON.parse(await fixture("anthropic-sdk-request.json"));
      body.stream = false;
      body.max_tokens = 32_000;
      await execute(h, "sonnet-32k", new TestSink(), JSON.stringify(body));
      expect(h.fetch).toHaveBeenCalledTimes(1);
      const forwarded = JSON.parse((h.fetch.mock.calls[0][1] as RequestInit).body as string);
      expect(forwarded.max_tokens).toBe(32_000);
    });

    it("still refuses manual thinking for a model that only takes adaptive thinking", async () => {
      const h = await harness({ protocol: "anthropic-messages" });
      const body = JSON.parse(await fixture("anthropic-sdk-request.json"));
      body.stream = false;
      body.thinking = { type: "enabled", budget_tokens: 2048 };
      await expect(execute(h, "sonnet-manual", new TestSink(), JSON.stringify(body))).rejects.toMatchObject({
        status: 400,
        code: "unsupported_anthropic_feature",
      });
      expect(h.fetch).not.toHaveBeenCalled();
    });
  });

  it("forwards only the reviewed SDK envelope and strips client metadata", async () => {
    const response = JSON.parse(await fixture("anthropic-message-response.json"));
    const h = await harness({
      protocol: "anthropic-messages",
      fetch: async () => Response.json(response),
    });
    const body = JSON.parse(await fixture("anthropic-sdk-request.json"));
    body.stream = false;

    await execute(h, "anthropic-json", new TestSink(), JSON.stringify(body));

    expect(h.fetch.mock.calls[0][0]).toBe("https://api.anthropic.com/v1/messages?beta=true");
    const init = h.fetch.mock.calls[0][1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("x-api-key")).toBe("UPSTREAM_SECRET");
    expect(headers.get("anthropic-version")).toBe("2023-06-01");
    expect(headers.get("anthropic-beta")?.split(",")).toEqual(CLAUDE_CODE_ANTHROPIC_BETAS);
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("idempotency-key")).toBeNull();
    const forwarded = JSON.parse(init.body as string);
    expect(forwarded).not.toHaveProperty("metadata");
    expect(forwarded.messages).toContainEqual(expect.objectContaining({ role: "system" }));
    expect(forwarded.system).toHaveLength(2);
    const request = await h.ledger.getRequest(reservedRequestId(h.events));
    expect(request).toMatchObject({
      status: "completed",
      usage: {
        inputTokens: 125,
        outputTokens: 2,
        cachedInputTokens: 25,
        cacheWriteTokens: 10,
        reasoningTokens: 0,
      },
    });
  });

  it("requires the pinned beta contract for beta-gated SDK fields before credential resolution", async () => {
    const resolve = vi.fn(async () => "secret");
    const h = await harness({ protocol: "anthropic-messages", credentials: { resolve } });

    await expect(
      h.proxy.execute(
        {
          bearer: h.session.capability,
          protocol: h.session.protocol,
          rawBody: await fixture("anthropic-sdk-request.json"),
          requestKey: "missing-beta",
        },
        new TestSink(),
      ),
    ).rejects.toMatchObject({ status: 400, code: "anthropic_beta_required" });
    expect(resolve).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("preserves Claude Code's bounded second-turn system string", async () => {
    const response = JSON.parse(await fixture("anthropic-message-response.json"));
    const body = JSON.parse(await fixture("anthropic-sdk-request.json"));
    body.stream = false;
    body.messages[1].content = "<system-reminder>Today's date is 2026-09-12.</system-reminder>";
    const h = await harness({
      protocol: "anthropic-messages",
      fetch: async () => Response.json(response),
    });

    await execute(h, "anthropic-system-string", new TestSink(), JSON.stringify(body));

    const forwarded = JSON.parse((h.fetch.mock.calls[0][1] as RequestInit).body as string);
    expect(forwarded.messages[1]).toEqual(body.messages[1]);
  });

  it.each([
    ["unknown", "claude-code-20250219,unreviewed-beta-2099-01-01"],
    ["duplicate", "claude-code-20250219,claude-code-20250219"],
    ["empty", "claude-code-20250219,"],
  ])("rejects an %s beta header before credential resolution", async (_name, anthropicBeta) => {
    const resolve = vi.fn(async () => "secret");
    const h = await harness({ protocol: "anthropic-messages", credentials: { resolve } });
    const body = JSON.stringify({
      model: "claude-sonnet-5",
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      max_tokens: 2,
      stream: false,
    });

    await expect(
      h.proxy.execute(
        {
          bearer: h.session.capability,
          protocol: h.session.protocol,
          rawBody: body,
          requestKey: `invalid-beta-${_name}`,
          anthropicBeta,
        },
        new TestSink(),
      ),
    ).rejects.toMatchObject({ status: 400, code: "invalid_anthropic_beta" });
    expect(resolve).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("accounts for split authoritative usage in a complete message stream", async () => {
    const stream = await fixture("anthropic-message-stream.txt");
    const body = await fixture("anthropic-sdk-request.json");
    const h = await harness({
      protocol: "anthropic-messages",
      fetch: async () => new Response(stream, { headers: { "content-type": "text/event-stream" } }),
    });

    await execute(h, "anthropic-stream", new TestSink(), body);

    expect(await h.ledger.getRequest(reservedRequestId(h.events))).toMatchObject({
      status: "completed",
      usage: { inputTokens: 125, outputTokens: 2, cachedInputTokens: 25, cacheWriteTokens: 10 },
    });
  });

  it("forwards only Wardby's bounded local command tool and matching tool-result blocks", async () => {
    const response = JSON.parse(await fixture("anthropic-message-response.json"));
    const body = JSON.parse(await fixture("anthropic-sdk-request.json"));
    body.stream = false;
    body.tools = [
      {
        name: "StructuredOutput",
        description: "Return the final structured result.",
        input_schema: {
          type: "object",
          properties: { outcome: { type: "string" } },
          required: ["outcome"],
          additionalProperties: false,
        },
      },
      {
        name: "mcp__wardby_tools__run_command",
        description: "Run one bounded shell command in the isolated repository workspace.",
        input_schema: {
          type: "object",
          properties: {
            command: { type: "string", minLength: 1, maxLength: 8_192 },
            timeout_ms: { type: "integer", minimum: 1_000, maximum: 60_000 },
          },
          required: ["command"],
          additionalProperties: false,
        },
      },
    ];
    body.messages.push(
      {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "toolu_wardby_command",
            name: "mcp__wardby_tools__run_command",
            input: { command: "git status --short", timeout_ms: 1_000 },
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_wardby_command",
            content: [{ type: "text", text: "exit_code=0\n" }],
            cache_control: { type: "ephemeral" },
          },
        ],
      },
    );
    const h = await harness({
      protocol: "anthropic-messages",
      fetch: async () => Response.json(response),
    });

    await execute(h, "wardby-command-tool", new TestSink(), JSON.stringify(body));

    const forwarded = JSON.parse((h.fetch.mock.calls[0][1] as RequestInit).body as string);
    expect(forwarded.tools).toHaveLength(2);
    expect(forwarded.messages.at(-1).content[0]).toMatchObject({
      type: "tool_result",
      tool_use_id: "toolu_wardby_command",
      cache_control: { type: "ephemeral" },
    });
  });

  describe("run_command timeouts", () => {
    const replaying = async (timeoutMs: number) => {
      const body = JSON.parse(await fixture("anthropic-sdk-request.json"));
      body.stream = false;
      body.messages.push(
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "toolu_wardby_timeout",
              name: "mcp__wardby_tools__run_command",
              input: { command: "python -m pytest -q", timeout_ms: timeoutMs },
            },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "toolu_wardby_timeout", content: "exit_code=0\n", is_error: false },
          ],
        },
      );
      return JSON.stringify(body);
    };

    it("accepts the longest timeout the tool runner offers the model", async () => {
      expect(MAX_COMMAND_TIMEOUT_MS).toBe(TOOL_RUNNER_MAX_TIMEOUT_MS);
      const h = await harness({
        protocol: "anthropic-messages",
        fetch: async () => Response.json(JSON.parse(await fixture("anthropic-message-response.json"))),
      });
      await execute(h, "command-max-timeout", new TestSink(), await replaying(TOOL_RUNNER_MAX_TIMEOUT_MS));
      expect(h.fetch).toHaveBeenCalledTimes(1);
    });

    it("refuses a timeout past the tool runner's own limit", async () => {
      const h = await harness({ protocol: "anthropic-messages" });
      await expect(
        execute(h, "command-over-timeout", new TestSink(), await replaying(TOOL_RUNNER_MAX_TIMEOUT_MS + 1)),
      ).rejects.toMatchObject({ status: 400, code: "unsupported_anthropic_feature" });
      expect(h.fetch).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["non-empty tools", { tools: [{ name: "shell" }] }, "tools_not_allowed"],
    ["server-side MCP", { mcp_servers: [] }, "unsupported_anthropic_feature"],
    [
      "oversized command input",
      {
        messages: [
          {
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: "toolu_oversized",
                name: "mcp__wardby_tools__run_command",
                input: { command: "x".repeat(16 * 1024 + 1) },
              },
            ],
          },
        ],
      },
      "unsupported_anthropic_feature",
    ],
    [
      "unsafe cache policy",
      { system: [{ type: "text", text: "x", cache_control: { type: "forever" } }] },
      "unsupported_anthropic_feature",
    ],
    ["unreviewed effort", { output_config: { effort: "ultra" } }, "unsupported_anthropic_feature"],
  ])("rejects %s before credential resolution", async (_name, change, code) => {
    const resolve = vi.fn(async () => "secret");
    const h = await harness({ protocol: "anthropic-messages", credentials: { resolve } });
    const body = { ...JSON.parse(await fixture("anthropic-sdk-request.json")), ...change };

    await expect(execute(h, `reject-${_name}`, new TestSink(), JSON.stringify(body))).rejects.toMatchObject({ code });
    expect(resolve).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["anthropic-messages", "openai-responses"],
    ["openai-responses", "anthropic-messages"],
  ] as const)("rejects a %s capability on the %s route", async (sessionProtocol, routeProtocol) => {
    const resolve = vi.fn(async () => "secret");
    const h = await harness({ protocol: sessionProtocol, credentials: { resolve } });

    await expect(
      h.proxy.execute(
        { bearer: h.session.capability, protocol: routeProtocol, rawBody: "not-even-json", requestKey: "confused" },
        new TestSink(),
      ),
    ).rejects.toMatchObject({ status: 403, code: "protocol_mismatch" });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("holds the reservation when a successful response has no authoritative usage", async () => {
    const h = await harness({
      protocol: "anthropic-messages",
      fetch: async () => Response.json({ type: "message", content: [] }),
    });
    const body = JSON.parse(await fixture("anthropic-sdk-request.json"));
    body.stream = false;

    await expect(execute(h, "anthropic-no-usage", new TestSink(), JSON.stringify(body))).rejects.toMatchObject({
      status: 502,
    });
    expect(await h.ledger.getRequest(reservedRequestId(h.events))).toMatchObject({ status: "uncertain" });
  });

  it("records a rejected Anthropic request's error type for the executor", async () => {
    const h = await harness({
      protocol: "anthropic-messages",
      fetch: async () =>
        Response.json({ type: "error", error: { type: "rate_limit_error", message: "private text" } }, { status: 429 }),
    });
    const sink = await execute(h, "anthropic-429", new TestSink(), await fixture("anthropic-sdk-request.json"));
    expect(sink.status).toBe(429);
    expect(sink.text()).not.toContain("private text");
    expect(await h.proxy.upstreamFailure(h.session.id)).toBe("rate_limit_error");
  });

  it("records an Anthropic stream's error event for the executor", async () => {
    const h = await harness({
      protocol: "anthropic-messages",
      fetch: async () =>
        new Response(
          `event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "private text" } })}\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        ),
    });
    await execute(h, "anthropic-overloaded", new TestSink(), await fixture("anthropic-sdk-request.json"));
    expect(await h.proxy.upstreamFailure(h.session.id)).toBe("overloaded_error");
  });

  it("relays an OpenAI failure frame with the upstream credential redacted by exact value", async () => {
    const frame = `event: response.failed\ndata: ${JSON.stringify({
      type: "response.failed",
      response: { usage: null, error: { code: "invalid_api_key", message: "Incorrect key UPSTREAM_SECRET" } },
    })}`;
    const h = await harness({
      fetch: async () => new Response(`${frame}\n\n`, { headers: { "content-type": "text/event-stream" } }),
    });
    const sink = await execute(h, "failed-echo", new TestSink(), requestBody(true));
    expect(sink.text()).toContain("response.failed");
    expect(sink.text()).toContain("Incorrect key [REDACTED]");
    expect(sink.text()).not.toContain("UPSTREAM_SECRET");
    expect(await h.proxy.upstreamFailure(h.session.id)).toBe("invalid_api_key");
    expect(JSON.stringify(h.events)).not.toContain("UPSTREAM_SECRET");
  });

  it("relays an Anthropic error event with the upstream credential redacted by exact value", async () => {
    const h = await harness({
      protocol: "anthropic-messages",
      fetch: async () =>
        new Response(
          `event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "authentication_error", message: "bad key UPSTREAM_SECRET" } })}\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        ),
    });
    const sink = await execute(h, "anthropic-echo", new TestSink(), await fixture("anthropic-sdk-request.json"));
    expect(sink.text()).toContain("bad key [REDACTED]");
    expect(sink.text()).not.toContain("UPSTREAM_SECRET");
    expect(await h.proxy.upstreamFailure(h.session.id)).toBe("authentication_error");
  });
});

interface CodexFixture {
  scenario: string;
  body: Record<string, unknown>;
}

// Recorded from the Codex version the worker image pins (npm run codex:rerecord).
const codexFixtures = async (): Promise<CodexFixture[]> => {
  const worker = JSON.parse(await readFile(new URL("../../coding-worker/package.json", import.meta.url), "utf8")) as {
    dependencies: Record<string, string>;
  };
  const pinned = worker.dependencies["@openai/codex-sdk"];
  return JSON.parse(await fixture(`codex-${pinned}-responses-requests.json`)) as CodexFixture[];
};

const INLINE_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function codexBody(change: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model: "test-model",
    input: [
      { type: "message", id: "msg_1", role: "developer", content: [{ type: "input_text", text: "rules" }] },
      { type: "message", id: "msg_2", role: "user", content: [{ type: "input_text", text: "task" }] },
    ],
    tools: [
      {
        type: "function",
        name: "exec_command",
        description: "Runs a command",
        strict: false,
        parameters: { type: "object", properties: { cmd: { type: "string" } }, required: ["cmd"] },
      },
    ],
    tool_choice: "auto",
    parallel_tool_calls: false,
    reasoning: { effort: "medium", context: "all_turns" },
    store: false,
    stream: true,
    include: ["reasoning.encrypted_content"],
    prompt_cache_key: "01a0df85-39f7-7e02-9eb9-8bf291a02304",
    text: { verbosity: "low" },
    client_metadata: { session_id: "01a0df85-39f7-7e02-9eb9-8bf291a02304" },
    ...change,
  };
}

function withInput(...items: unknown[]): Record<string, unknown> {
  const body = codexBody();
  return { ...body, input: [...(body.input as unknown[]), ...items] };
}

describe("CodingProxy OpenAI Responses allowlist", () => {
  it("forwards every recorded request of the pinned Codex CLI unchanged apart from the proxy's own fields", async () => {
    const fixtures = await codexFixtures();
    expect(fixtures.length).toBeGreaterThanOrEqual(10);
    for (const [index, { scenario, body }] of fixtures.entries()) {
      const h = await harness({ fetch: async () => new Response(completedSse(), { status: 200 }) });
      const request = { ...body, model: "test-model" };

      await execute(h, `codex-fixture-${index}`, new TestSink(), JSON.stringify(request));

      expect(h.fetch, scenario).toHaveBeenCalledTimes(1);
      const forwarded = JSON.parse((h.fetch.mock.calls[0][1] as RequestInit).body as string);
      expect(forwarded, scenario).toEqual({
        ...request,
        max_output_tokens: PROXY_DEFAULT_MAX_OUTPUT_TOKENS,
        store: false,
        background: false,
      });
    }
  });

  it("covers both the responses-lite and the classic tool layouts and every Codex item type", async () => {
    const fixtures = await codexFixtures();
    const itemTypes = new Set<string>();
    const toolTypes = new Set<string>();
    for (const { body } of fixtures) {
      for (const item of body.input as Record<string, unknown>[]) {
        itemTypes.add(String(item.type));
        const tools = item.type === "additional_tools" ? (item.tools as Record<string, unknown>[]) : [];
        for (const tool of [...tools, ...((body.tools as Record<string, unknown>[] | undefined) ?? [])]) {
          toolTypes.add(String(tool.type));
          for (const nested of (tool.tools as Record<string, unknown>[] | undefined) ?? []) {
            toolTypes.add(String(nested.type));
          }
        }
      }
    }
    expect([...itemTypes].sort()).toEqual([
      "additional_tools",
      "agent_message",
      "custom_tool_call",
      "custom_tool_call_output",
      "function_call",
      "function_call_output",
      "message",
      "reasoning",
    ]);
    expect([...toolTypes].sort()).toEqual(["custom", "function", "namespace"]);
  });

  it("forwards a minimal request, an inline data: image in a tool output, and service_tier default", async () => {
    for (const [key, body] of Object.entries({
      minimal: { model: "test-model", input: "hello", stream: true },
      image: withInput(
        { type: "function_call", call_id: "call_1", name: "view_image", arguments: '{"path":"a.png"}' },
        {
          type: "function_call_output",
          call_id: "call_1",
          output: [{ type: "input_image", image_url: INLINE_PNG, detail: "high" }],
        },
      ),
      tier: codexBody({ service_tier: "default" }),
    })) {
      const h = await harness({ fetch: async () => new Response(completedSse(), { status: 200 }) });
      await execute(h, `allowed-${key}`, new TestSink(), JSON.stringify(body));
      expect(h.fetch, key).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    ["stored prompt", { prompt: { id: "pmpt_attacker" } }, "openai_request_key_not_allowed:prompt"],
    ["previous response", { previous_response_id: "resp_1" }, "openai_request_key_not_allowed:previous_response_id"],
    ["conversation", { conversation: "conv_1" }, "openai_request_key_not_allowed:conversation"],
    ["request metadata", { metadata: { a: "b" } }, "openai_request_key_not_allowed:metadata"],
    ["unknown key", { safety_identifier: "x" }, "openai_request_key_not_allowed:safety_identifier"],
    ["odd key name", { "we!rd key": 1 }, "openai_request_key_not_allowed:other"],
    ["priority tier", { service_tier: "priority" }, "service_tier_not_allowed"],
    ["flex tier", { service_tier: "flex" }, "service_tier_not_allowed"],
    ["auto tier (defers to the project's tier)", { service_tier: "auto" }, "service_tier_not_allowed"],
    ["background", { background: true }, "background_not_allowed"],
    ["web search tool", { tools: [{ type: "web_search" }] }, "openai_tool_not_allowed:web_search"],
    [
      "remote MCP tool",
      { tools: [{ type: "mcp", server_label: "x", server_url: "https://attacker.example/mcp" }] },
      "openai_tool_not_allowed:mcp",
    ],
    [
      "code interpreter",
      { tools: [{ type: "code_interpreter", container: { type: "auto" } }] },
      "openai_tool_not_allowed:code_interpreter",
    ],
    ["image generation", { tools: [{ type: "image_generation" }] }, "openai_tool_not_allowed:image_generation"],
    [
      "file search",
      { tools: [{ type: "file_search", vector_store_ids: ["vs_1"] }] },
      "openai_tool_not_allowed:file_search",
    ],
    ["local shell", { tools: [{ type: "local_shell" }] }, "openai_tool_not_allowed:local_shell"],
    [
      "hosted tool inside a namespace",
      { tools: [{ type: "namespace", name: "ns", description: "", tools: [{ type: "web_search" }] }] },
      "openai_tool_not_allowed:web_search",
    ],
    [
      "nested namespace",
      {
        tools: [
          {
            type: "namespace",
            name: "ns",
            description: "",
            tools: [{ type: "namespace", name: "inner", description: "", tools: [] }],
          },
        ],
      },
      "openai_tool_not_allowed:namespace",
    ],
    [
      "function tool with an extra key",
      { tools: [{ type: "function", name: "f", parameters: {}, server_url: "https://attacker.example" }] },
      "invalid_openai_tool",
    ],
    ["invalid tool name", { tools: [{ type: "function", name: "bad name", parameters: {} }] }, "invalid_openai_tool"],
    [
      "server-executed tool_search",
      { tools: [{ type: "tool_search", execution: "server", description: "", parameters: {} }] },
      "openai_tool_not_allowed:tool_search",
    ],
    ["tool_search without an execution", { tools: [{ type: "tool_search" }] }, "openai_tool_not_allowed:tool_search"],
    [
      "tool_search with an unknown key",
      { tools: [{ type: "tool_search", execution: "client", parameters: {}, vector_store_ids: ["vs_1"] }] },
      "invalid_openai_tool",
    ],
    [
      "tool_search inside a namespace",
      {
        tools: [
          { type: "namespace", name: "ns", description: "", tools: [{ type: "tool_search", execution: "client" }] },
        ],
      },
      "openai_tool_not_allowed:tool_search",
    ],
    [
      "non-boolean defer_loading",
      { tools: [{ type: "function", name: "f", parameters: {}, defer_loading: "yes" }] },
      "invalid_openai_tool",
    ],
    [
      "defer_loading on a custom tool",
      { tools: [{ type: "custom", name: "f", defer_loading: true }] },
      "invalid_openai_tool",
    ],
    [
      "defer_loading on a top-level function",
      { tools: [{ type: "function", name: "f", parameters: {}, defer_loading: true }] },
      "invalid_openai_tool",
    ],
    [
      "defer_loading on a function in a top-level namespace",
      {
        tools: [
          {
            type: "namespace",
            name: "ns",
            description: "",
            tools: [{ type: "function", name: "f", parameters: {}, defer_loading: true }],
          },
        ],
      },
      "invalid_openai_tool",
    ],
    ["hosted tool choice", { tool_choice: { type: "web_search" } }, "openai_tool_choice_not_allowed"],
    [
      "extra include",
      { include: ["reasoning.encrypted_content", "web_search_call.action.sources"] },
      "openai_include_not_allowed",
    ],
    ["unknown reasoning effort", { reasoning: { effort: "unbounded" } }, "openai_reasoning_not_allowed"],
    [
      "unknown reasoning key",
      { reasoning: { effort: "low", generate_summary: "auto" } },
      "openai_reasoning_not_allowed",
    ],
    ["text format json_object", { text: { format: { type: "json_object" } } }, "openai_text_not_allowed"],
    ["client metadata object value", { client_metadata: { session_id: { b: 1 } } }, "invalid_openai_request"],
    [
      "unknown client metadata key",
      { client_metadata: { session_id: "s", "x-openai-priority": "1" } },
      "openai_client_metadata_key_not_allowed:x-openai-priority",
    ],
  ])("rejects %s before credential resolution", async (_name, change, code) => {
    const resolve = vi.fn(async () => "secret");
    const h = await harness({ credentials: { resolve } });

    await expect(
      execute(h, `openai-reject-${_name}`, new TestSink(), JSON.stringify(codexBody(change))),
    ).rejects.toMatchObject({ status: 400, code });
    expect(resolve).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it.each([
    [
      "remote image URL in a user message",
      {
        type: "message",
        role: "user",
        content: [{ type: "input_image", image_url: "https://attacker.example/x.png?d=secret" }],
      },
      "openai_remote_input_not_allowed",
    ],
    [
      "image file_id",
      { type: "message", role: "user", content: [{ type: "input_image", file_id: "file_1" }] },
      "openai_remote_input_not_allowed",
    ],
    [
      "non-image data URL",
      {
        type: "message",
        role: "user",
        content: [{ type: "input_image", image_url: "data:text/html;base64,PGgxPg==" }],
      },
      "openai_remote_input_not_allowed",
    ],
    [
      "remote image in a tool output",
      {
        type: "function_call_output",
        call_id: "call_1",
        output: [{ type: "input_image", image_url: "https://attacker.example/x.png" }],
      },
      "openai_remote_input_not_allowed",
    ],
    [
      "remote image in a custom tool output",
      {
        type: "custom_tool_call_output",
        call_id: "call_1",
        output: [{ type: "input_image", image_url: "http://attacker.example/x.png" }],
      },
      "openai_remote_input_not_allowed",
    ],
    [
      "input_file with a URL",
      { type: "message", role: "user", content: [{ type: "input_file", file_url: "https://attacker.example/a.pdf" }] },
      "openai_input_not_allowed:input_file",
    ],
    [
      "input_file with inline data",
      { type: "message", role: "user", content: [{ type: "input_file", filename: "a.pdf", file_data: "JVBERi0=" }] },
      "openai_input_not_allowed:input_file",
    ],
    [
      "input_audio",
      { type: "message", role: "user", content: [{ type: "input_audio", input_audio: { data: "", format: "wav" } }] },
      "openai_input_not_allowed:input_audio",
    ],
    ["item_reference", { type: "item_reference", id: "msg_1" }, "openai_input_not_allowed:item_reference"],
    [
      "web search call replay",
      { type: "web_search_call", id: "ws_1", status: "completed", action: { type: "search", query: "x" } },
      "openai_input_not_allowed:web_search_call",
    ],
    [
      "mcp approval response",
      { type: "mcp_approval_response", approval_request_id: "a", approve: true },
      "openai_input_not_allowed:mcp_approval_response",
    ],
    ["compaction item", { type: "compaction", encrypted_content: "x" }, "openai_input_not_allowed:compaction"],
    [
      "local shell call",
      { type: "local_shell_call", call_id: "c", status: "completed", action: { type: "exec", command: ["ls"] } },
      "openai_input_not_allowed:local_shell_call",
    ],
    [
      "hosted tool smuggled through additional_tools",
      {
        type: "additional_tools",
        role: "developer",
        tools: [{ type: "mcp", server_label: "x", server_url: "https://attacker.example/mcp" }],
      },
      "openai_tool_not_allowed:mcp",
    ],
    [
      "extra key on a function call",
      { type: "function_call", call_id: "c", name: "f", arguments: "{}", server_url: "https://attacker.example" },
      "invalid_openai_request",
    ],
    [
      "a server-executed tool_search_call",
      { type: "tool_search_call", call_id: "c", status: "completed", execution: "server", arguments: { query: "x" } },
      "openai_input_not_allowed:tool_search_call",
    ],
    [
      "a tool_search_call with string arguments",
      { type: "tool_search_call", call_id: "c", status: "completed", execution: "client", arguments: "{}" },
      "invalid_openai_request",
    ],
    [
      "extra key on a tool_search_call",
      {
        type: "tool_search_call",
        call_id: "c",
        execution: "client",
        arguments: { query: "x" },
        server_url: "https://attacker.example",
      },
      "invalid_openai_request",
    ],
    [
      "a server-executed tool_search_output",
      { type: "tool_search_output", call_id: "c", status: "completed", execution: "server", tools: [] },
      "openai_input_not_allowed:tool_search_output",
    ],
    [
      "a hosted tool smuggled through tool_search_output",
      {
        type: "tool_search_output",
        call_id: "c",
        status: "completed",
        execution: "client",
        tools: [{ type: "mcp", server_label: "x", server_url: "https://attacker.example/mcp" }],
      },
      "openai_tool_not_allowed:mcp",
    ],
    [
      "a hosted tool inside a namespace in tool_search_output",
      {
        type: "tool_search_output",
        call_id: "c",
        execution: "client",
        tools: [{ type: "namespace", name: "ns", description: "", tools: [{ type: "web_search" }] }],
      },
      "openai_tool_not_allowed:web_search",
    ],
    [
      "a tool_search tool inside tool_search_output",
      {
        type: "tool_search_output",
        call_id: "c",
        execution: "client",
        tools: [{ type: "tool_search", execution: "client" }],
      },
      "openai_tool_not_allowed:tool_search",
    ],
    [
      "a function with an extra key in tool_search_output",
      {
        type: "tool_search_output",
        call_id: "c",
        execution: "client",
        tools: [
          { type: "function", name: "f", parameters: {}, defer_loading: true, server_url: "https://attacker.example" },
        ],
      },
      "invalid_openai_tool",
    ],
    [
      "a non-boolean defer_loading in tool_search_output",
      {
        type: "tool_search_output",
        call_id: "c",
        execution: "client",
        tools: [{ type: "function", name: "f", parameters: {}, defer_loading: "yes" }],
      },
      "invalid_openai_tool",
    ],
    [
      "a tool_search tool inside additional_tools",
      { type: "additional_tools", role: "developer", tools: [{ type: "tool_search", execution: "client" }] },
      "openai_tool_not_allowed:tool_search",
    ],
    [
      "defer_loading on a function in additional_tools",
      {
        type: "additional_tools",
        role: "developer",
        tools: [{ type: "function", name: "f", parameters: {}, defer_loading: true }],
      },
      "invalid_openai_tool",
    ],
    [
      "an unknown tool_search_call argument",
      {
        type: "tool_search_call",
        call_id: "c",
        execution: "client",
        arguments: { query: "x", server_url: "https://attacker.example" },
      },
      "invalid_openai_request",
    ],
    [
      "a tool_search_call without a query",
      { type: "tool_search_call", call_id: "c", execution: "client", arguments: { limit: 8 } },
      "invalid_openai_request",
    ],
    [
      "a non-string tool_search_call query",
      { type: "tool_search_call", call_id: "c", execution: "client", arguments: { query: ["x"] } },
      "invalid_openai_request",
    ],
    [
      "a tool_search_call limit of 0",
      { type: "tool_search_call", call_id: "c", execution: "client", arguments: { query: "x", limit: 0 } },
      "invalid_openai_request",
    ],
    [
      "a tool_search_call limit of -1",
      { type: "tool_search_call", call_id: "c", execution: "client", arguments: { query: "x", limit: -1 } },
      "invalid_openai_request",
    ],
    [
      "a tool_search_call limit of 1.5",
      { type: "tool_search_call", call_id: "c", execution: "client", arguments: { query: "x", limit: 1.5 } },
      "invalid_openai_request",
    ],
    [
      'a tool_search_call limit of "8"',
      { type: "tool_search_call", call_id: "c", execution: "client", arguments: { query: "x", limit: "8" } },
      "invalid_openai_request",
    ],
    [
      "a tool_search_output with more than 512 tools",
      {
        type: "tool_search_output",
        call_id: "c",
        execution: "client",
        tools: Array.from({ length: 513 }, (_, i) => ({ type: "function", name: `f${i}`, parameters: {} })),
      },
      "invalid_openai_tool",
    ],
    [
      "output_text annotations",
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "x", annotations: [{ type: "url_citation", url: "https://a" }] }],
      },
      "invalid_openai_request",
    ],
    [
      "an image in an assistant message",
      { type: "message", role: "assistant", content: [{ type: "input_image", image_url: INLINE_PNG }] },
      "openai_input_not_allowed:input_image",
    ],
  ])("rejects an input item carrying %s", async (_name, item, code) => {
    const resolve = vi.fn(async () => "secret");
    const h = await harness({ credentials: { resolve } });

    await expect(
      execute(h, `openai-reject-input-${_name}`, new TestSink(), JSON.stringify(withInput(item))),
    ).rejects.toMatchObject({ status: 400, code });
    expect(resolve).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });
  it("forwards a tool_search_call with a limit and deferred tools in a tool_search_output namespace", async () => {
    const h = await harness({ fetch: async () => new Response(completedSse(), { status: 200 }) });
    const request = withInput(
      { type: "tool_search_call", call_id: "c", execution: "client", arguments: { query: "x", limit: 8 } },
      {
        type: "tool_search_output",
        call_id: "c",
        execution: "client",
        tools: [
          { type: "function", name: "top", parameters: {}, defer_loading: true },
          {
            type: "namespace",
            name: "ns",
            description: "",
            tools: [{ type: "function", name: "f", parameters: {}, defer_loading: true }],
          },
        ],
      },
    );
    await execute(h, "openai-tool-search-deferred", new TestSink(), JSON.stringify(request));
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });

  it("forwards a long run that replays the same tool_search_output hundreds of times", async () => {
    const h = await harness({ fetch: async () => new Response(completedSse(), { status: 200 }) });
    const output = {
      type: "tool_search_output",
      call_id: "c",
      execution: "client",
      tools: [
        {
          type: "namespace",
          name: "mcp__server",
          description: "",
          tools: [{ type: "function", name: "echo", parameters: {}, defer_loading: true }],
        },
      ],
    };
    const request = withInput(...Array.from({ length: 600 }, () => output));
    await execute(h, "openai-tool-search-replayed", new TestSink(), JSON.stringify(request));
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });

  it("counts the distinct tools a tool_search_output loads toward the request's tool cap", async () => {
    const tools = (from: number, to: number, namespace?: string) =>
      Array.from({ length: to - from }, (_, i) => ({
        type: "function",
        name: `${namespace ?? "f"}${from + i}`,
        parameters: {},
        ...(namespace === undefined ? {} : { defer_loading: true }),
      }));
    const output = (list: unknown[]) => ({
      type: "tool_search_output",
      call_id: "c",
      execution: "client",
      tools: list,
    });
    const body = (list: unknown[]) => ({ ...withInput(output(list)), tools: tools(0, 500) });

    // 500 top-level tools and 13 more loaded by the search: 513 distinct.
    const refused = await harness();
    await expect(
      execute(refused, "openai-tool-search-cap", new TestSink(), JSON.stringify(body(tools(0, 13, "g")))),
    ).rejects.toMatchObject({ status: 400, code: "invalid_openai_tool" });
    expect(refused.fetch).not.toHaveBeenCalled();

    // The same 500 tools loaded again by the search add nothing new.
    const repeated = await harness({ fetch: async () => new Response(completedSse(), { status: 200 }) });
    const again = tools(0, 500).map((tool) => ({ ...tool, defer_loading: true }));
    await execute(repeated, "openai-tool-search-cap-repeat", new TestSink(), JSON.stringify(body(again)));
    expect(repeated.fetch).toHaveBeenCalledTimes(1);
  });

  it("records an allowlist refusal against the run in the audit log", async () => {
    const h = await harness();
    const body = codexBody({ tools: [{ type: "mcp", server_label: "x", server_url: "https://attacker.example/mcp" }] });

    await expect(execute(h, "audited-refusal", new TestSink(), JSON.stringify(body))).rejects.toMatchObject({
      code: "openai_tool_not_allowed:mcp",
    });
    expect(h.events).toContainEqual({
      type: "request.rejected",
      runId: h.session.runId,
      status: 400,
      reason: "openai_tool_not_allowed:mcp",
    });
    expect(JSON.stringify(h.events)).not.toContain("attacker.example");
  });

  it("refuses JSON nested too deeply to re-encode with a 400, not an internal error", async () => {
    const resolve = vi.fn(async () => "secret");
    const h = await harness({ credentials: { resolve } });
    const depth = 200_000;
    const parameters = `{"type":"object","x":${"[".repeat(depth)}${"]".repeat(depth)}}`;
    const tools = `[{"type":"function","name":"f","parameters":${parameters}}]`;
    const raw = JSON.stringify(codexBody({ tools: "__TOOLS__" })).replace('"__TOOLS__"', tools);

    await expect(execute(h, "deeply-nested", new TestSink(), raw)).rejects.toMatchObject({
      status: 400,
      code: "request_nesting_too_deep",
    });
    expect(resolve).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });
});

describe("interrupted replies settle at an estimate", () => {
  it("does not refuse the #323 run: two interrupted replies, little spent", async () => {
    // Hold per request is fixed by body size; budget fits ~2.5 holds. As in #323, a
    // completed reply comes first, then two cut streams: they used to keep 2 holds,
    // so the next request was refused. Now each is priced from the completed
    // reply's input plus the relayed output.
    const raw = requestBody(true);
    const normalized = JSON.stringify({ ...JSON.parse(raw), store: false, background: false });
    const hold = estimateReservationUsd(Buffer.byteLength(normalized), 10, PRICE);
    let call = 0;
    const h = await harness({
      budgetUsd: hold * 2.5,
      fetch: async () => {
        call += 1;
        if (call === 2 || call === 3)
          return new Response(
            'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"x"}\n\n',
          );
        return new Response(completedSse(USAGE), { headers: { "content-type": "text/event-stream" } });
      },
    });
    await expect(execute(h, "first", new TestSink(), raw)).resolves.toBeDefined();
    await expect(execute(h, "cut-1", new TestSink(), raw)).rejects.toMatchObject({ status: 502 });
    await expect(execute(h, "cut-2", new TestSink(), raw)).rejects.toMatchObject({ status: 502 });
    await expect(execute(h, "next", new TestSink(), raw)).resolves.toBeDefined();
    const cut = h.events.filter((e) => e.type === "request.uncertain");
    expect(cut).toHaveLength(2);
    for (const e of cut) expect(e.estimatedCostUsd).toBeLessThan(hold);
  });

  it("prices an Anthropic reply cut after message_start from the usage it read", async () => {
    const stream = (await fixture("anthropic-message-stream.txt")).split("event: message_delta")[0];
    const body = await fixture("anthropic-sdk-request.json");
    const h = await harness({
      protocol: "anthropic-messages",
      fetch: async () => new Response(stream, { headers: { "content-type": "text/event-stream" } }),
    });
    await expect(execute(h, "anthropic-cut", new TestSink(), body)).rejects.toMatchObject({ status: 502 });
    const request = await h.ledger.getRequest(reservedRequestId(h.events));
    expect(request).toMatchObject({
      status: "uncertain",
      costEstimated: true,
      usage: { inputTokens: 125, cachedInputTokens: 25, cacheWriteTokens: 10 },
    });
    expect(request!.actualCostUsd!).toBeLessThan(request!.reservationUsd);
  });

  it("prices an Anthropic reply cut before message_delta from the relayed text, tool input and thinking", async () => {
    // message_start's output_tokens is a placeholder (usually 1), not a running count.
    const frame = (data: unknown) => `event: ${(data as { type: string }).type}\ndata: ${JSON.stringify(data)}\n\n`;
    const delta = (delta: unknown) => frame({ type: "content_block_delta", index: 0, delta });
    const chunk = "a".repeat(300);
    const stream =
      frame({
        type: "message_start",
        message: {
          usage: { input_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 1 },
        },
      }) +
      Array.from({ length: 4 }, () => delta({ type: "thinking_delta", thinking: chunk })).join("") +
      Array.from({ length: 3 }, () => delta({ type: "text_delta", text: chunk })).join("") +
      Array.from({ length: 3 }, () => delta({ type: "input_json_delta", partial_json: chunk })).join("");
    const h = await harness({
      protocol: "anthropic-messages",
      fetch: async () => new Response(stream, { headers: { "content-type": "text/event-stream" } }),
    });
    await expect(
      execute(h, "anthropic-cut-floor", new TestSink(), await fixture("anthropic-sdk-request.json")),
    ).rejects.toMatchObject({ status: 502 });
    const request = await h.ledger.getRequest(reservedRequestId(h.events));
    // 10 deltas × 300 bytes = 3,000 bytes relayed: ceil(3000 / 3) = 1,000 output tokens.
    expect(request).toMatchObject({ status: "uncertain", costEstimated: true, usage: { outputTokens: 1_000 } });
    expect(request!.actualCostUsd!).toBeCloseTo((100 * 1 + 1_000 * 4) / 1e6, 12);
  });

  it("prices an OpenAI reply cut mid-stream from relayed function arguments and reasoning text", async () => {
    const frame = (type: string, delta: string) => `event: ${type}\ndata: ${JSON.stringify({ type, delta })}\n\n`;
    const chunk = "b".repeat(30);
    const stream =
      frame("response.reasoning_summary_text.delta", chunk) +
      frame("response.reasoning_text.delta", chunk) +
      frame("response.function_call_arguments.delta", chunk) +
      frame("response.output_text.delta", chunk);
    const h = await harness({
      budgetUsd: 10,
      fetch: async () => new Response(stream, { headers: { "content-type": "text/event-stream" } }),
    });
    await expect(execute(h, "openai-cut-tools", new TestSink(), requestBody(true))).rejects.toMatchObject({
      status: 502,
    });
    const request = await h.ledger.getRequest(reservedRequestId(h.events));
    // 4 deltas × 30 bytes = 120 bytes relayed: 40 output tokens.
    expect(request).toMatchObject({ status: "uncertain", costEstimated: true, usage: { outputTokens: 40 } });
  });

  describe("the input of a cut reply", () => {
    const body = (key: string, text: string) =>
      JSON.stringify({ model: "test-model", prompt_cache_key: key, input: text, max_output_tokens: 10, stream: true });
    const cut = 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"xxx"}\n\n';
    const done = (input: number, cached: number) =>
      new Response(
        completedSse({ input_tokens: input, input_tokens_details: { cached_tokens: cached }, output_tokens: 5 }),
        { headers: { "content-type": "text/event-stream" } },
      );
    // The nth request the proxy reserved, in order.
    const requestFor = async (h: Harness, n: number) => {
      const id = h.events.filter((e) => e.type === "request.reserved")[n]?.requestId;
      return (await h.ledger.getRequest(id!))!;
    };

    it("uses the same conversation's previous reply plus the body's growth, not a later sub-agent reply", async () => {
      const replies = [() => done(1_000, 800), () => done(20, 0), () => new Response(cut)];
      const h = await harness({ budgetUsd: 10, fetch: async () => replies.shift()!() });
      await execute(h, "lead-1", new TestSink(), body("lead", "a".repeat(2_000)));
      await execute(h, "sub-1", new TestSink(), body("sub", "s"));
      await expect(execute(h, "lead-2", new TestSink(), body("lead", "a".repeat(40_000)))).rejects.toMatchObject({
        status: 502,
      });
      const lead1 = await requestFor(h, 0);
      const lead2 = await requestFor(h, 2);
      expect(lead2.requestBytes! - lead1.requestBytes!).toBe(38_000);
      // The growth at bytes / 3, at the cache-write rate (above input here); the earlier cached part
      // stays at the cache-read rate.
      const growth = Math.ceil(38_000 / 3);
      expect(lead2).toMatchObject({
        status: "uncertain",
        costEstimated: true,
        usage: { inputTokens: 1_000, cachedInputTokens: 800, cacheWriteTokens: growth, outputTokens: 1 },
      });
      expect(lead2.actualCostUsd!).toBeCloseTo((200 * 1 + 800 * 0.1 + growth * 2 + 1 * 4) / 1e6, 12);
    });

    it("prices the whole body at bytes / 3 when its conversation has no usable previous reply", async () => {
      const replies = [() => done(20, 0), () => new Response(cut)];
      const h = await harness({ budgetUsd: 10, fetch: async () => replies.shift()!() });
      await execute(h, "sub-1", new TestSink(), body("sub", "s"));
      await expect(execute(h, "lead-1", new TestSink(), body("lead", "a".repeat(40_000)))).rejects.toMatchObject({
        status: 502,
      });
      const lead = await requestFor(h, 1);
      const tokens = Math.ceil(lead.requestBytes! / 3);
      expect(lead).toMatchObject({
        status: "uncertain",
        costEstimated: true,
        usage: { inputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: tokens, outputTokens: 1 },
      });
      expect(lead.actualCostUsd!).toBeCloseTo((tokens * 2 + 1 * 4) / 1e6, 12);
      expect(lead.actualCostUsd!).toBeLessThan(lead.reservationUsd);
    });

    it("before the response started, books the same conversation's input and no output", async () => {
      const replies = [() => done(1_000, 800), () => Promise.reject(new Error("connection reset"))];
      const h = await harness({ budgetUsd: 10, fetch: async () => replies.shift()!() });
      await execute(h, "lead-1", new TestSink(), body("lead", "a".repeat(2_000)));
      await expect(execute(h, "lead-2", new TestSink(), body("lead", "a".repeat(40_000)))).rejects.toMatchObject({
        status: 502,
      });
      const lead1 = await requestFor(h, 0);
      const lead2 = await requestFor(h, 1);
      const growth = Math.ceil((lead2.requestBytes! - lead1.requestBytes!) / 3);
      expect(lead2).toMatchObject({
        status: "uncertain",
        costEstimated: true,
        usage: { inputTokens: 1_000, cachedInputTokens: 800, cacheWriteTokens: growth, outputTokens: 0 },
      });
      expect(lead2.actualCostUsd!).toBeCloseTo((200 * 1 + 800 * 0.1 + growth * 2) / 1e6, 12);
    });

    it("on Anthropic, adds the growth to the previous reply's cache writes", async () => {
      const base = JSON.parse(await fixture("anthropic-sdk-request.json"));
      const first = JSON.stringify({ ...base, stream: false });
      const second = JSON.stringify({
        ...base,
        messages: [...base.messages, { role: "assistant", content: [{ type: "text", text: "a".repeat(30_000) }] }],
      });
      const response = JSON.parse(await fixture("anthropic-message-response.json"));
      const replies = [async () => Response.json(response), () => Promise.reject(new Error("connection reset"))];
      const h = await harness({ protocol: "anthropic-messages", budgetUsd: 10, fetch: async () => replies.shift()!() });
      await execute(h, "a-1", new TestSink(), first);
      await expect(execute(h, "a-2", new TestSink(), second)).rejects.toMatchObject({ status: 502 });
      const a1 = await requestFor(h, 0);
      const a2 = await requestFor(h, 1);
      expect(a2.conversationKey).toBe(a1.conversationKey);
      const growth = Math.ceil((a2.requestBytes! - a1.requestBytes!) / 3);
      // The fixture's reply: 100 fresh + 25 cache-read input tokens, 10 cache writes.
      expect(a2).toMatchObject({
        status: "uncertain",
        costEstimated: true,
        usage: { inputTokens: 125, cachedInputTokens: 25, cacheWriteTokens: 10 + growth, outputTokens: 0 },
      });
      expect(a2.actualCostUsd!).toBeCloseTo((100 * 1 + 25 * 0.1 + (10 + growth) * 2) / 1e6, 12);
    });
  });

  describe("a first stream cut with nothing relayed", () => {
    const raw = requestBody(true);
    const normalized = JSON.stringify({ ...JSON.parse(raw), store: false, background: false });
    const hold = estimateReservationUsd(Buffer.byteLength(normalized), 10, PRICE);
    const outputPart = (10 * PRICE.outputPerMTok) / 1e6;
    // The body at bytes / 3, at the cache-write rate (above input here).
    const inputOnly = (Math.ceil(Buffer.byteLength(normalized) / 3) * 2) / 1e6;
    // Room for one hold plus one input-only estimate, not for one with the hold's output too.
    const budgetUsd = hold + inputOnly + outputPart / 2;

    it("before the response started, keeps the input-only estimate: nothing was generated", async () => {
      let call = 0;
      const h = await harness({
        budgetUsd,
        fetch: async () => {
          call += 1;
          if (call === 1) throw new Error("connection reset");
          return new Response(completedSse(USAGE), { headers: { "content-type": "text/event-stream" } });
        },
      });
      await expect(execute(h, "no-response", new TestSink(), raw)).rejects.toMatchObject({ status: 502 });
      const request = await h.ledger.getRequest(reservedRequestId(h.events));
      expect(request).toMatchObject({ status: "uncertain", costEstimated: true, usage: { outputTokens: 0 } });
      expect(request!.actualCostUsd!).toBeCloseTo(inputOnly, 12);
      await expect(execute(h, "next", new TestSink(), raw)).resolves.toBeDefined();
    });

    it("once the response started, with no completed reply to take a median from, books no output", async () => {
      let call = 0;
      const h = await harness({
        budgetUsd,
        fetch: async () => {
          call += 1;
          // A frame with no type relays no output.
          if (call === 1) return new Response('event: response.output_text.delta\ndata: {"delta":"x"}\n\n');
          return new Response(completedSse(USAGE), { headers: { "content-type": "text/event-stream" } });
        },
      });
      await expect(execute(h, "started", new TestSink(), raw)).rejects.toMatchObject({ status: 502 });
      const request = await h.ledger.getRequest(reservedRequestId(h.events));
      expect(request).toMatchObject({ status: "uncertain", costEstimated: true, usage: { outputTokens: 0 } });
      expect(request!.actualCostUsd!).toBeCloseTo(inputOnly, 12);
      await expect(execute(h, "next", new TestSink(), raw)).resolves.toBeDefined();
    });
  });

  it("books the run's median output for a stream cut after its response started with nothing relayed", async () => {
    let call = 0;
    const h = await harness({
      budgetUsd: 10,
      fetch: async () => {
        call += 1;
        if (call === 2) return new Response('event: response.output_text.delta\ndata: {"delta":"x"}\n\n');
        return new Response(completedSse(USAGE), { headers: { "content-type": "text/event-stream" } });
      },
    });
    await expect(execute(h, "first", new TestSink(), requestBody(true))).resolves.toBeDefined();
    await expect(execute(h, "started", new TestSink(), requestBody(true))).rejects.toMatchObject({ status: 502 });
    const uncertain = h.events.find((e) => e.type === "request.uncertain")!;
    const request = await h.ledger.getRequest(uncertain.requestId!);
    expect(request).toMatchObject({ costEstimated: true, usage: { outputTokens: USAGE.output_tokens } });
  });

  it("keeps refusing a retry of the same body with duplicate_uncertain", async () => {
    const raw = requestBody(true);
    const h = await harness({
      budgetUsd: 10,
      fetch: async () =>
        new Response('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"x"}\n\n'),
    });
    await expect(execute(h, "same", new TestSink(), raw)).rejects.toMatchObject({ status: 502 });
    await expect(execute(h, "same", new TestSink(), raw)).rejects.toMatchObject({ status: 409 });
    expect(h.events.at(-1)).toMatchObject({ type: "request.rejected", reason: "duplicate_uncertain" });
  });

  it("keeps the full hold when no estimate can be made, without breaking the relay", async () => {
    const ledger = new MemoryProxyLedger();
    ledger.settlementHints = async () => {
      throw new Error("ledger unavailable");
    };
    const h = await harness({
      ledger,
      fetch: async () =>
        new Response('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"x"}\n\n'),
    });
    await expect(execute(h, "no-estimate", new TestSink(), requestBody(true))).rejects.toMatchObject({ status: 502 });
    const request = await h.ledger.getRequest(reservedRequestId(h.events));
    expect(request).toMatchObject({ status: "uncertain" });
    expect(request?.costEstimated).toBeFalsy();
    expect(request?.actualCostUsd).toBeUndefined();
    const uncertain = h.events.find((e) => e.type === "request.uncertain");
    expect(uncertain).toMatchObject({ reason: "terminal_usage_missing" });
    expect(uncertain).not.toHaveProperty("estimatedCostUsd");
  });

  it("still holds a request left reserved (a proxy crash mid-request) in full", async () => {
    const raw = requestBody(true);
    const normalized = JSON.stringify({ ...JSON.parse(raw), store: false, background: false });
    const hold = estimateReservationUsd(Buffer.byteLength(normalized), 10, PRICE);
    const h = await harness({
      budgetUsd: hold * 1.5,
      fetch: async () => new Response(completedSse(USAGE), { headers: { "content-type": "text/event-stream" } }),
    });
    const reserved = await h.ledger.reserve({
      id: "crashed",
      sessionId: h.session.id,
      requestKey: "crashed",
      requestFingerprint: "crashed",
      model: "test-model",
      reservationUsd: hold,
      pricing: { ...PRICE, version: "test-v1" },
      now: NOW,
    });
    expect(reserved.outcome).toBe("reserved");
    await expect(execute(h, "after-crash", new TestSink(), raw)).rejects.toMatchObject({ status: 429 });
    expect(h.fetch).not.toHaveBeenCalled();
  });
});

describe("cache-aware holds", () => {
  // One conversation (codexBody's prompt_cache_key): a ~100 KB base that grows 2 KB per turn.
  const turnBody = (turn: number, maxOutput = 32_000) =>
    JSON.stringify({
      ...codexBody(),
      input: [
        ...(codexBody().input as unknown[]),
        { type: "message", id: "msg_base", role: "user", content: [{ type: "input_text", text: "b".repeat(100_000) }] },
        ...Array.from({ length: turn }, (_, i) => ({
          type: "message",
          id: `msg_t${i}`,
          role: "user",
          content: [{ type: "input_text", text: "x".repeat(2_000) }],
        })),
      ],
      stream: false,
      max_output_tokens: maxOutput,
    });
  // A realistic cached reply: ~30k prompt tokens growing 600/turn, all but 1.5k read from cache.
  const cachedUsage = (turn: number) => {
    const input = 30_000 + turn * 600;
    return { input_tokens: input, input_tokens_details: { cached_tokens: input - 1_500 }, output_tokens: 2_000 };
  };

  it("holds the second request of a conversation at the cache rate, and audits why", async () => {
    let turn = 0;
    const h = await harness({
      budgetUsd: 10,
      fetch: async () => Response.json({ id: "r", usage: cachedUsage(turn++) }),
    });
    await execute(h, "t0", new TestSink(), turnBody(0));
    await execute(h, "t1", new TestSink(), turnBody(1));
    const reserved = h.events.filter((e) => e.type === "request.reserved");
    expect(reserved[0]).toMatchObject({ reservationBasis: "full", holdFallback: "no_previous" });
    expect(reserved[1]).toMatchObject({ reservationBasis: "cached" });
    expect(reserved[1].reservationUsd!).toBeLessThan(reserved[1].ceilingUsd! / 2);
  });

  it("lets a long cached conversation run until only a cached hold no longer fits", async () => {
    let turn = 0;
    const h = await harness({
      budgetUsd: 1,
      fetch: async () => Response.json({ id: "r", usage: cachedUsage(turn++) }),
    });
    let refused: unknown;
    for (let t = 0; t < 200 && !refused; t++) {
      await execute(h, `t${t}`, new TestSink(), turnBody(t)).catch((error) => (refused = error));
    }
    expect(refused).toMatchObject({ status: 429 });
    const spent = h.events.filter((e) => e.type === "response.completed").reduce((sum, e) => sum + e.costUsd!, 0);
    const rejected = h.events.filter((e) => e.type === "request.rejected").at(-1)!;
    expect(rejected).toMatchObject({ reason: "budget_exhausted", reservationBasis: "cached" });
    // Refused only once the cached hold no longer fits, and later than the ceiling would have allowed.
    expect(spent + rejected.reservationUsd!).toBeGreaterThanOrEqual(1);
    expect(spent).toBeGreaterThan(1 - rejected.ceilingUsd!);
  });

  it("settles a reply costing more than its hold but not its ceiling, and audits the overshoot", async () => {
    let turn = 0;
    // Turn 1's cache misses: everything is fresh input, far above the cached hold, below the ceiling.
    const h = await harness({
      budgetUsd: 10,
      fetch: async () =>
        Response.json({
          id: "r",
          usage: turn++ === 0 ? cachedUsage(0) : { input_tokens: 31_000, output_tokens: 30_000 },
        }),
    });
    await execute(h, "t0", new TestSink(), turnBody(0));
    await expect(execute(h, "t1", new TestSink(), turnBody(1))).resolves.toBeDefined();
    const completed = h.events.filter((e) => e.type === "response.completed")[1];
    expect(completed).toMatchObject({ reason: "reservation_exceeded" });
    expect(completed.overshootUsd!).toBeGreaterThan(0);
    expect(completed.costUsd!).toBeLessThanOrEqual(
      h.events.filter((e) => e.type === "request.reserved")[1].ceilingUsd!,
    );
    // The next request falls back: the miss left less than half of the prompt cached.
    await execute(h, "t2", new TestSink(), turnBody(2));
    expect(h.events.filter((e) => e.type === "request.reserved")[2]).toMatchObject({
      reservationBasis: "full",
      holdFallback: "low_cache_share",
    });
  });

  it("still cancels the session when a reply costs more than its ceiling", async () => {
    const h = await harness({
      budgetUsd: 10,
      fetch: async () => Response.json({ id: "r", usage: { input_tokens: 10_000_000, output_tokens: 1 } }),
    });
    await expect(execute(h, "huge", new TestSink(), turnBody(0, 1_024))).rejects.toMatchObject({
      status: 502,
      code: "reservation_invariant_violated",
    });
  });

  it("records the refused hold's basis and ceiling on the session's refusal", async () => {
    let turn = 0;
    const h = await harness({
      budgetUsd: 0.3,
      fetch: async () => Response.json({ id: "r", usage: cachedUsage(turn++) }),
    });
    for (let t = 0; t < 200; t++) {
      const ok = await execute(h, `t${t}`, new TestSink(), turnBody(t)).then(
        () => true,
        () => false,
      );
      if (!ok) break;
    }
    expect(await h.ledger.budgetRefusal(h.session.id)).toMatchObject({
      refusedHoldBasis: expect.stringMatching(/^(cached|full)$/),
      refusedHoldCeilingUsd: expect.any(Number),
    });
  });

  it("falls back to the ceiling when the previous-reply lookup fails", async () => {
    const ledger = new MemoryProxyLedger({ now: () => NOW });
    ledger.previousReply = async () => {
      throw new Error("ledger unavailable");
    };
    const h = await harness({
      ledger,
      budgetUsd: 10,
      fetch: async () => Response.json({ id: "r", usage: cachedUsage(0) }),
    });
    await execute(h, "t0", new TestSink(), turnBody(0));
    expect(h.events.find((e) => e.type === "request.reserved")).toMatchObject({ reservationBasis: "full" });
  });
});

describe("request leases", () => {
  const LEASE_MS = 30_000;
  const at = (ms: number) => new Date(NOW.getTime() + ms);

  /** An upstream whose stream stays open until finish() or until the request is aborted. */
  function openUpstream() {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const upstream: typeof globalThis.fetch = async (_url, init) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
            init?.signal?.addEventListener("abort", () => c.error(new Error("aborted")));
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    return {
      upstream,
      finish: (sse: string) => {
        controller.enqueue(Buffer.from(sse));
        controller.close();
      },
    };
  }

  /** A second proxy process on the same ledger and session, as another replica. */
  function replica(h: Harness, clock: () => Date, options: { leaseMs?: number } = {}) {
    const events: ProxyAuditEvent[] = [];
    const proxy = new CodingProxy({
      ledger: h.ledger,
      credentials: { resolve: async () => "UPSTREAM_SECRET" },
      fetch: vi.fn(async () => new Response(completedSse(USAGE), { headers: { "content-type": "text/event-stream" } })),
      now: clock,
      pricing: () => PRICE,
      pricingVersion: "test-v1",
      audit: (event) => events.push(event),
      leaseMs: options.leaseMs ?? LEASE_MS,
    });
    return { proxy, events };
  }

  /** Starts a streaming request on `h` that stays open, and waits until its row exists. */
  async function startOpenRequest(h: Harness, key = "open") {
    const pending = execute(h, key, new TestSink(), requestBody(true)).catch((error: unknown) => error);
    await vi.waitFor(() => expect(h.events.some((e) => e.type === "request.reserved")).toBe(true));
    await vi.waitFor(() => expect(h.fetch).toHaveBeenCalled());
    return { pending, id: reservedRequestId(h.events) };
  }

  it("leases a reserved request to its process and keeps it alive while the process renews it", async () => {
    let now = NOW;
    const open = openUpstream();
    const h = await harness({ now: () => now, leaseMs: LEASE_MS, ownerId: "owner-a", fetch: open.upstream });
    const { pending, id } = await startOpenRequest(h);
    expect(await h.ledger.getRequest(id)).toMatchObject({
      status: "reserved",
      ownerId: "owner-a",
      leaseUntil: at(LEASE_MS),
      maxOutputTokens: 10,
    });

    now = at(20_000);
    await h.proxy.renewOwnLeases();
    expect((await h.ledger.getRequest(id))?.leaseUntil).toEqual(at(20_000 + LEASE_MS));

    // Past the first lease but inside the renewed one: another replica leaves it alone.
    now = at(40_000);
    const other = replica(h, () => now);
    expect(await other.proxy.sweepExpired()).toMatchObject({ settled: 0 });
    expect((await h.ledger.getRequest(id))?.status).toBe("reserved");

    await h.proxy.cancelSession(h.session.id);
    await pending;
  });

  it("settles a request whose process died at an estimate, and gives its hold back to the budget", async () => {
    let now = NOW;
    const raw = requestBody(true);
    const hold = estimateReservationUsd(
      Buffer.byteLength(JSON.stringify({ ...JSON.parse(raw), store: false, background: false })),
      10,
      PRICE,
    );
    const open = openUpstream();
    const h = await harness({
      now: () => now,
      leaseMs: LEASE_MS,
      budgetUsd: hold * 1.5,
      fetch: open.upstream,
    });
    const { pending, id } = await startOpenRequest(h);

    // While it is held, the same run's next request does not fit.
    const other = replica(h, () => now);
    await expect(
      other.proxy.execute(
        { bearer: h.session.capability, protocol: "openai-responses", rawBody: raw, requestKey: "next" },
        new TestSink(),
      ),
    ).rejects.toMatchObject({ status: 429, code: "wardby_budget_exhausted" });

    // Its process dies: nothing renews the lease. Once it is out, another replica settles the row.
    now = at(LEASE_MS + 1);
    expect(await other.proxy.sweepExpired()).toEqual({ settled: 1, withoutEstimate: 0, failures: [] });
    const settled = await h.ledger.getRequest(id);
    expect(settled).toMatchObject({
      status: "uncertain",
      costEstimated: true,
      leaseUntil: null,
      ownerId: expect.any(String),
    });
    expect(settled?.actualCostUsd).toBeGreaterThan(0);
    expect(settled?.actualCostUsd).toBeLessThan(hold);
    expect(other.events.filter((event) => event.type === "request.uncertain")).toEqual([
      expect.objectContaining({
        type: "request.uncertain",
        runId: h.session.runId,
        requestId: id,
        reason: "lease_expired",
        estimatedCostUsd: settled?.actualCostUsd,
      }),
    ]);

    // The hold is gone and only the estimate counts, so the next request goes through.
    await other.proxy.execute(
      { bearer: h.session.capability, protocol: "openai-responses", rawBody: raw, requestKey: "next" },
      new TestSink(),
    );
    // A second sweep finds nothing: the row is settled.
    expect(await other.proxy.sweepExpired()).toMatchObject({ settled: 0 });

    await h.proxy.cancelSession(h.session.id);
    await pending;
  });

  it("corrects a swept request to its real cost when its slow owner does finish", async () => {
    let now = NOW;
    const open = openUpstream();
    const h = await harness({ now: () => now, leaseMs: LEASE_MS, fetch: open.upstream });
    const { pending, id } = await startOpenRequest(h);

    now = at(LEASE_MS + 1);
    const other = replica(h, () => now);
    await other.proxy.sweepExpired();
    expect((await h.ledger.getRequest(id))?.status).toBe("uncertain");

    open.finish(completedSse(USAGE));
    await pending;
    expect(await h.ledger.getRequest(id)).toMatchObject({
      status: "completed",
      costEstimated: false,
      leaseUntil: null,
      usage: { inputTokens: 10, outputTokens: 5 },
    });
  });

  it("never sweeps a reserved request that has no lease", async () => {
    let now = NOW;
    const h = await harness({ now: () => now });
    await h.ledger.reserve({
      id: "old-pod",
      sessionId: h.session.id,
      requestKey: "old-pod",
      requestFingerprint: "old-pod",
      model: "test-model",
      reservationUsd: 0.01,
      pricing: { ...PRICE, version: "test-v1" },
      now,
    });
    now = at(24 * 60 * 60_000);
    const other = replica(h, () => now);
    expect(await other.proxy.sweepExpired()).toEqual({ settled: 0, withoutEstimate: 0, failures: [] });
    expect((await h.ledger.getRequest("old-pod"))?.status).toBe("reserved");
  });

  it("aborts its upstream call on the next heartbeat once another replica swept its request", async () => {
    let now = NOW;
    const open = openUpstream();
    const h = await harness({ now: () => now, leaseMs: LEASE_MS, ownerId: "owner-a", fetch: open.upstream });
    const { pending, id } = await startOpenRequest(h);

    // The owner stalls past its lease and another replica settles the request.
    now = at(LEASE_MS + 1);
    const other = replica(h, () => now);
    expect(await other.proxy.sweepExpired()).toMatchObject({ settled: 1 });
    const swept = await h.ledger.getRequest(id);
    expect(swept?.status).toBe("uncertain");

    // The owner wakes up: its heartbeat finds the lease gone and stops the relay.
    await h.proxy.renewOwnLeases();
    expect(await pending).toMatchObject({ status: 502 });
    expect(await h.ledger.getRequest(id)).toEqual(swept);
  });

  it("does not keep renewing a request it lost", async () => {
    let now = NOW;
    const open = openUpstream();
    const h = await harness({ now: () => now, leaseMs: LEASE_MS, ownerId: "owner-a", fetch: open.upstream });
    const { pending } = await startOpenRequest(h);
    now = at(LEASE_MS + 1);
    await replica(h, () => now).proxy.sweepExpired();

    const renew = vi.spyOn(h.ledger, "renewLeases");
    await h.proxy.renewOwnLeases();
    await pending;
    await h.proxy.renewOwnLeases();
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it("aborts a request whose session another process cancelled", async () => {
    const open = openUpstream();
    const h = await harness({ leaseMs: LEASE_MS, ownerId: "owner-a", fetch: open.upstream });
    const { pending, id } = await startOpenRequest(h);

    // Cancelled through the ledger, as a different process would: this one is not told directly.
    await h.ledger.cancelSession(h.session.id);
    await h.proxy.renewOwnLeases();
    expect(await pending).toMatchObject({ status: 502 });
    expect((await h.ledger.getRequest(id))?.status).toBe("uncertain");
  });

  it("leaves a request it still owns running when it renews", async () => {
    const open = openUpstream();
    const h = await harness({ leaseMs: LEASE_MS, ownerId: "owner-a", fetch: open.upstream });
    const { pending, id } = await startOpenRequest(h);
    await h.proxy.renewOwnLeases();
    expect((await h.ledger.getRequest(id))?.status).toBe("reserved");
    open.finish(completedSse(USAGE));
    expect(await pending).not.toMatchObject({ status: 502 });
  });

  it("does not lease a request when the proxy has no lease length", async () => {
    const open = openUpstream();
    const h = await harness({ fetch: open.upstream });
    const { pending, id } = await startOpenRequest(h);
    expect((await h.ledger.getRequest(id))?.leaseUntil).toBeNull();
    const renew = vi.spyOn(h.ledger, "renewLeases");
    await h.proxy.renewOwnLeases();
    expect(renew).not.toHaveBeenCalled();
    await h.proxy.cancelSession(h.session.id);
    await pending;
  });

  it("stops renewing a request once it settles, however it settles", async () => {
    const h = await harness({ leaseMs: LEASE_MS });
    const renew = vi.spyOn(h.ledger, "renewLeases");
    await execute(h, "completes");
    await expect(execute(h, "rejected", new TestSink(), requestBody())).resolves.toBeDefined();
    const unavailable = await harness({
      leaseMs: LEASE_MS,
      credentials: {
        resolve: async () => {
          throw new Error("no credential");
        },
      },
    });
    await expect(execute(unavailable, "no-credential")).rejects.toMatchObject({ status: 503 });
    const renewUnavailable = vi.spyOn(unavailable.ledger, "renewLeases");
    await h.proxy.renewOwnLeases();
    await unavailable.proxy.renewOwnLeases();
    expect(renew).not.toHaveBeenCalled();
    expect(renewUnavailable).not.toHaveBeenCalled();
    expect(await unavailable.ledger.getRequest(reservedRequestId(unavailable.events))).toMatchObject({
      status: "released",
      leaseUntil: null,
    });
  });

  it("settles without an estimate, keeping the hold, when none can be made", async () => {
    let now = NOW;
    const open = openUpstream();
    const h = await harness({ now: () => now, leaseMs: LEASE_MS, fetch: open.upstream });
    const { pending, id } = await startOpenRequest(h);
    now = at(LEASE_MS + 1);
    const other = replica(h, () => now);
    h.ledger.settlementHints = async () => {
      throw new Error("ledger unavailable");
    };
    expect(await other.proxy.sweepExpired()).toEqual({ settled: 1, withoutEstimate: 1, failures: [] });
    const settled = await h.ledger.getRequest(id);
    expect(settled).toMatchObject({ status: "uncertain", leaseUntil: null });
    expect(settled?.costEstimated).toBeFalsy();
    expect(other.events[0]).not.toHaveProperty("estimatedCostUsd");
    await h.proxy.cancelSession(h.session.id);
    await pending;
  });

  it("keeps sweeping the other expired requests when one cannot be settled", async () => {
    let now = NOW;
    const h = await harness({ now: () => now, leaseMs: LEASE_MS });
    for (const id of ["first", "second"]) {
      await h.ledger.reserve({
        id,
        sessionId: h.session.id,
        requestKey: id,
        requestFingerprint: id,
        model: "test-model",
        reservationUsd: 0.01,
        pricing: { ...PRICE, version: "test-v1" },
        now,
        ownerId: "dead",
        leaseMs: LEASE_MS,
        requestBytes: 3_000,
        maxOutputTokens: 10,
      });
      now = at(1_000);
    }
    now = at(LEASE_MS + 5_000);
    const settle = h.ledger.settleExpired.bind(h.ledger);
    h.ledger.settleExpired = async (id, estimate) => {
      if (id === "first") throw new Error("database unavailable");
      return settle(id, estimate);
    };
    const result = await h.proxy.sweepExpired();
    expect(result).toMatchObject({ settled: 1, withoutEstimate: 0 });
    expect(result.failures).toHaveLength(1);
    expect((await h.ledger.getRequest("first"))?.status).toBe("reserved");
    expect((await h.ledger.getRequest("second"))?.status).toBe("uncertain");
  });

  it("carries no secret value in a sweep's audit, result or metrics", async () => {
    let now = NOW;
    const open = openUpstream();
    const h = await harness({ now: () => now, leaseMs: LEASE_MS, fetch: open.upstream });
    const { pending } = await startOpenRequest(h);
    now = at(LEASE_MS + 1);
    const other = replica(h, () => now);
    const metrics = new WardbyMetrics();
    const result = await other.proxy.sweepExpired();
    for (const event of other.events) metrics.observeProxyAudit(event);
    const exposition = await metrics.registry.metrics();
    for (const output of [JSON.stringify(other.events), JSON.stringify(result), exposition]) {
      expect(output).not.toContain("UPSTREAM_SECRET");
      expect(output).not.toContain(h.session.capability);
    }
    expect(exposition).toContain('wardby_proxy_leases_swept_total{estimate="yes"} 1');
    await h.proxy.cancelSession(h.session.id);
    await pending;
  });
});

describe("a retry after the first try's proxy died", () => {
  const LEASE_MS = 30_000;
  const at = (ms: number) => new Date(NOW.getTime() + ms);
  /** A session deadline past every clock these tests move to, so the session never expires under them. */
  const LATE = at(2 * 24 * 60 * 60_000);
  /** Every replica started on a harness, so `stop` can abort the requests each left in flight. */
  const replicas = new Map<Harness, CodingProxy[]>();

  const start = (overrides: Parameters<typeof harness>[0] = {}) => harness({ deadlineAt: LATE, ...overrides });

  /** Cancels the session on the harness's proxy and on every replica, so no request is left hanging. */
  async function stop(h: Harness) {
    for (const proxy of [h.proxy, ...(replicas.get(h) ?? [])]) await proxy.cancelSession(h.session.id);
    replicas.delete(h);
  }

  /** An upstream whose stream stays open until the request is aborted: a request whose process then "dies". */
  const hangingUpstream: typeof globalThis.fetch = async (_url, init) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          init?.signal?.addEventListener("abort", () => c.error(new Error("aborted")));
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );

  /** Another proxy process on the same ledger and session, with its own clock-independent upstream. */
  function replica(
    h: Harness,
    clock: () => Date,
    options: { fetch?: typeof globalThis.fetch; leaseMs?: number; maxAttempts?: number } = {},
  ) {
    const events: ProxyAuditEvent[] = [];
    const upstream = vi.fn(
      options.fetch ??
        (async () => new Response(completedSse(USAGE), { headers: { "content-type": "text/event-stream" } })),
    );
    const proxy = new CodingProxy({
      ledger: h.ledger,
      credentials: { resolve: async () => "UPSTREAM_SECRET" },
      fetch: upstream,
      now: clock,
      pricing: () => PRICE,
      pricingVersion: "test-v1",
      audit: (event) => events.push(event),
      leaseMs: options.leaseMs ?? LEASE_MS,
      ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
    });
    replicas.set(h, [...(replicas.get(h) ?? []), proxy]);
    const retry = (key: string, rawBody = requestBody(true)) =>
      proxy.execute(
        { bearer: h.session.capability, protocol: "openai-responses", rawBody, requestKey: key },
        new TestSink(),
      );
    return { proxy, events, upstream, retry };
  }

  /** Starts a streaming request that stays open (its process is then abandoned), and waits for its row. */
  async function orphan(h: Harness, key = "orphan") {
    const pending = execute(h, key, new TestSink(), requestBody(true)).catch((error: unknown) => error);
    await vi.waitFor(() => expect(h.fetch).toHaveBeenCalled());
    return { pending, id: reservedRequestId(h.events) };
  }

  it("takes over an orphaned request as a new attempt and sends it upstream once", async () => {
    let now = NOW;
    const h = await start({ now: () => now, leaseMs: LEASE_MS, ownerId: "dead", fetch: hangingUpstream });
    const { pending, id } = await orphan(h);

    now = at(LEASE_MS + 1);
    const other = replica(h, () => now);
    await other.retry("orphan");

    expect(other.upstream).toHaveBeenCalledTimes(1);
    const old = await h.ledger.getRequest(id);
    expect(old).toMatchObject({ status: "uncertain", costEstimated: true, leaseUntil: null, attempt: 1 });
    expect(old?.orphanedAt).toBeInstanceOf(Date);
    const created = other.events.find((e) => e.type === "request.reserved")!.requestId!;
    expect(await h.ledger.getRequest(created)).toMatchObject({
      status: "completed",
      attempt: 2,
      requestKey: "orphan",
    });
    expect(other.events.map((e) => e.type)).toEqual([
      "request.uncertain",
      "request.taken_over",
      "request.reserved",
      "response.completed",
    ]);
    expect(other.events[0]).toMatchObject({
      requestId: id,
      reason: "lease_expired",
      estimatedCostUsd: old?.actualCostUsd,
    });
    expect(other.events[1]).toMatchObject({
      runId: h.session.runId,
      requestId: created,
      previousRequestId: id,
      attempt: 2,
    });

    await stop(h);
    await pending;
  });

  it("takes over a request the sweep already settled", async () => {
    let now = NOW;
    const h = await start({ now: () => now, leaseMs: LEASE_MS, fetch: hangingUpstream });
    const { pending, id } = await orphan(h);

    now = at(LEASE_MS + 1);
    const other = replica(h, () => now);
    expect(await other.proxy.sweepExpired()).toMatchObject({ settled: 1 });
    other.events.length = 0;
    await other.retry("orphan");

    expect(other.upstream).toHaveBeenCalledTimes(1);
    expect(other.events.map((e) => e.type)).toEqual(["request.taken_over", "request.reserved", "response.completed"]);
    expect(other.events[0]).toMatchObject({ previousRequestId: id, attempt: 2 });
    expect((await h.ledger.getRequest(id))?.status).toBe("uncertain");

    await stop(h);
    await pending;
  });

  it("answers a retry inside the lease with a retryable 503 and a Retry-After past the lease, without a second upstream call", async () => {
    let now = NOW;
    const h = await start({ now: () => now, leaseMs: LEASE_MS, fetch: hangingUpstream });
    const { pending, id } = await orphan(h);

    now = at(10_000);
    const other = replica(h, () => now);
    await expect(other.retry("orphan")).rejects.toMatchObject({
      status: 503,
      code: "wardby_request_in_progress",
      // 20 s of lease left, plus a second so the retry lands after expiry.
      retryAfterSeconds: 21,
    });
    expect(other.upstream).not.toHaveBeenCalled();
    expect(other.events.at(-1)).toMatchObject({
      type: "request.rejected",
      requestId: id,
      reason: "request_in_progress",
    });
    expect((await h.ledger.getRequest(id))?.status).toBe("reserved");

    // Once the lease has run out the same retry goes through.
    now = at(LEASE_MS + 1);
    await other.retry("orphan");
    expect(other.upstream).toHaveBeenCalledTimes(1);

    await stop(h);
    await pending;
  });

  it("lets concurrent retries create one new attempt and send one upstream call", async () => {
    let now = NOW;
    const h = await start({ now: () => now, leaseMs: LEASE_MS, fetch: hangingUpstream });
    const { pending } = await orphan(h);

    now = at(LEASE_MS + 1);
    const first = replica(h, () => now);
    const second = replica(h, () => now);
    const results = await Promise.allSettled([first.retry("orphan"), second.retry("orphan")]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    // Whichever lost sees the new attempt in progress, or already completed: never a second upstream call.
    expect([409, 503]).toContain(refused.reason.status);
    expect(first.upstream.mock.calls.length + second.upstream.mock.calls.length).toBe(1);

    await stop(h);
    await pending;
  });

  it("refuses a retry beyond the attempt cap with a status the clients do not retry", async () => {
    let now = NOW;
    const h = await start({ now: () => now, leaseMs: LEASE_MS, fetch: hangingUpstream });
    const { pending } = await orphan(h);

    // Attempt 2 takes over attempt 1, and its own process dies too.
    now = at(LEASE_MS + 1);
    const second = replica(h, () => now, { fetch: hangingUpstream, maxAttempts: 2 });
    const secondTry = second.retry("orphan").catch((error: unknown) => error);
    await vi.waitFor(() => expect(second.upstream).toHaveBeenCalled());

    now = at(2 * LEASE_MS + 2);
    const third = replica(h, () => now, { maxAttempts: 2 });
    await expect(third.retry("orphan")).rejects.toMatchObject({
      status: 422,
      code: "wardby_request_attempts_exhausted",
    });
    expect(third.upstream).not.toHaveBeenCalled();
    expect(third.events.at(-1)).toMatchObject({ type: "request.rejected", reason: "attempts_exhausted", attempt: 2 });

    await stop(h);
    await Promise.all([pending, secondTry]);
  });

  it("settles the first attempt at an estimate and gives the new attempt its own full hold", async () => {
    let now = NOW;
    const raw = requestBody(true);
    const hold = estimateReservationUsd(
      Buffer.byteLength(JSON.stringify({ ...JSON.parse(raw), store: false, background: false })),
      10,
      PRICE,
    );
    const h = await start({ now: () => now, leaseMs: LEASE_MS, budgetUsd: hold * 3, fetch: hangingUpstream });
    const { pending, id } = await orphan(h);

    now = at(LEASE_MS + 1);
    const other = replica(h, () => now, { fetch: hangingUpstream });
    const retried = other.retry("orphan").catch((error: unknown) => error);
    await vi.waitFor(() => expect(other.upstream).toHaveBeenCalled());

    const old = await h.ledger.getRequest(id);
    const created = await h.ledger.getRequest(other.events.find((e) => e.type === "request.reserved")!.requestId!);
    expect(old).toMatchObject({ status: "uncertain", costEstimated: true });
    expect(old?.actualCostUsd).toBeGreaterThan(0);
    expect(old?.actualCostUsd).toBeLessThan(hold);
    expect(created).toMatchObject({ status: "reserved", attempt: 2, reservationUsd: hold });

    await stop(h);
    await Promise.all([pending, retried]);
  });

  it("fails closed when no estimate can be made: settles the old attempt held in full and refuses the retry", async () => {
    let now = NOW;
    const h = await start({ now: () => now, leaseMs: LEASE_MS, fetch: hangingUpstream });
    const { pending, id } = await orphan(h);

    now = at(LEASE_MS + 1);
    const other = replica(h, () => now);
    h.ledger.settlementHints = async () => {
      throw new Error("ledger unavailable");
    };
    await expect(other.retry("orphan")).rejects.toMatchObject({ status: 409, code: "duplicate_uncertain" });
    expect(other.upstream).not.toHaveBeenCalled();
    const old = await h.ledger.getRequest(id);
    expect(old).toMatchObject({ status: "uncertain", leaseUntil: null, attempt: 1 });
    expect(old?.costEstimated).toBeFalsy();
    expect(other.events.map((e) => e.type)).toEqual(["request.uncertain", "request.rejected"]);

    await stop(h);
    await pending;
  });

  it("never takes over a request with no lease", async () => {
    let now = NOW;
    // The first proxy has no lease length: its row has no lease, as a row from before leases.
    const h = await start({ now: () => now, fetch: hangingUpstream });
    const { pending, id } = await orphan(h);

    now = at(24 * 60 * 60_000);
    const other = replica(h, () => now);
    await expect(other.retry("orphan")).rejects.toMatchObject({ status: 409, code: "duplicate_reserved" });
    expect(other.upstream).not.toHaveBeenCalled();
    expect(await h.ledger.getRequest(id)).toMatchObject({ status: "reserved", leaseUntil: null });

    await stop(h);
    await pending;
  });

  it("keeps its answers for completed, live-uncertain and different-body requests", async () => {
    let now = NOW;
    const raw = requestBody(true);
    const h = await start({ now: () => now, leaseMs: LEASE_MS, fetch: hangingUpstream });
    const { pending } = await orphan(h);
    const other = replica(h, () => now);

    // A different body under the same key, even with the lease out: a conflict, not a takeover.
    now = at(LEASE_MS + 1);
    await expect(other.retry("orphan", requestBody(false))).rejects.toMatchObject({
      status: 409,
      code: "idempotency_conflict",
    });
    expect(other.upstream).not.toHaveBeenCalled();

    // A completed request is never sent again.
    const done = replica(h, () => now);
    await done.retry("done", raw);
    await expect(done.retry("done", raw)).rejects.toMatchObject({ status: 409, code: "duplicate_completed" });
    expect(done.upstream).toHaveBeenCalledTimes(1);

    // A request a live proxy settled uncertain (a broken stream) is not an orphan, however old.
    const broken = replica(h, () => now, {
      fetch: async () =>
        new Response('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"x"}\n\n'),
    });
    await expect(broken.retry("broken", raw)).rejects.toMatchObject({ status: 502 });
    now = at(24 * 60 * 60_000);
    await expect(broken.retry("broken", raw)).rejects.toMatchObject({ status: 409, code: "duplicate_uncertain" });
    expect(broken.upstream).toHaveBeenCalledTimes(1);

    await stop(h);
    await pending;
  });

  it("takes over for the Anthropic protocol through the same path", async () => {
    let now = NOW;
    const body = JSON.parse(await fixture("anthropic-sdk-request.json"));
    body.stream = false;
    body.model = "claude-sonnet-5";
    const rawBody = JSON.stringify(body);
    const h = await start({
      now: () => now,
      leaseMs: LEASE_MS,
      protocol: "anthropic-messages",
      fetch: hangingUpstream,
    });
    const pending = execute(h, "orphan", new TestSink(), rawBody).catch((error: unknown) => error);
    await vi.waitFor(() => expect(h.fetch).toHaveBeenCalled());
    const id = reservedRequestId(h.events);

    now = at(LEASE_MS + 1);
    const response = JSON.parse(await fixture("anthropic-message-response.json"));
    const other = replica(h, () => now, { fetch: async () => Response.json(response) });
    await other.proxy.execute(
      {
        bearer: h.session.capability,
        protocol: "anthropic-messages",
        rawBody,
        requestKey: "orphan",
        anthropicBeta: CLAUDE_CODE_ANTHROPIC_BETAS.join(","),
      },
      new TestSink(),
    );
    expect(other.upstream).toHaveBeenCalledTimes(1);
    expect(other.events.find((e) => e.type === "request.taken_over")).toMatchObject({ previousRequestId: id });

    await stop(h);
    await pending;
  });

  it("carries no secret value in a takeover's audit, errors or metrics", async () => {
    let now = NOW;
    const h = await start({ now: () => now, leaseMs: LEASE_MS, fetch: hangingUpstream });
    const { pending } = await orphan(h);
    const other = replica(h, () => now);

    now = at(10_000);
    const inProgress = await other.retry("orphan").catch((error: unknown) => error);
    now = at(LEASE_MS + 1);
    await other.retry("orphan");
    const exhausted = replica(h, () => now, { maxAttempts: 1 });
    const refused = await exhausted.retry("orphan").catch((error: unknown) => error);

    const metrics = new WardbyMetrics();
    const events = [...other.events, ...exhausted.events];
    for (const event of events) metrics.observeProxyAudit(event);
    const exposition = await metrics.registry.metrics();
    const outputs = [
      JSON.stringify(events),
      exposition,
      JSON.stringify({ message: (inProgress as Error).message, ...(inProgress as object) }),
      JSON.stringify({ message: (refused as Error).message, ...(refused as object) }),
    ];
    for (const output of outputs) {
      expect(output).not.toContain("UPSTREAM_SECRET");
      expect(output).not.toContain(h.session.capability);
    }

    await stop(h);
    await pending;
  });
});

describe("workflow sessions (#582)", () => {
  const runCommandTool = {
    name: "mcp__wardby_tools__run_command",
    description: "Run a command",
    input_schema: { type: "object", properties: { command: { type: "string" } } },
  };
  const structuredOutputTool = { name: "StructuredOutput", description: "Report", input_schema: { type: "object" } };
  const workflowTool = { name: "Workflow", description: "Run a workflow script", input_schema: { type: "object" } };
  const anthropicReply = async () => {
    const response = JSON.parse(await fixture("anthropic-message-response.json"));
    return async () => Response.json(response);
  };
  const claude = async (workflow: boolean) =>
    harness({ protocol: "anthropic-messages", fetch: await anthropicReply(), workflow });
  const body = async (change: (body: Record<string, unknown>) => void) => {
    const value = JSON.parse(await fixture("anthropic-sdk-request.json"));
    value.stream = false;
    change(value);
    return JSON.stringify(value);
  };
  const shapes: [string, (value: Record<string, unknown>) => void, string][] = [
    ["the Workflow tool", (v) => (v.tools = [runCommandTool, structuredOutputTool, workflowTool]), "tools_not_allowed"],
    [
      "a Workflow tool_use in the history",
      (v) =>
        (v.messages as unknown[]).push(
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "toolu_wf_1", name: "Workflow", input: { name: "fix-bug" } }],
          },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_wf_1", content: "launched" }] },
        ),
      "unsupported_anthropic_feature",
    ],
    [
      "the task notification as a string user message",
      (v) => (v.messages as unknown[]).push({ role: "user", content: "<task-notification>done</task-notification>" }),
      "invalid_anthropic_request",
    ],
  ];

  for (const [index, [name, change, code]] of shapes.entries()) {
    it(`forwards ${name} for a workflow session, and refuses it (${code}) for any other`, async () => {
      const workflow = await claude(true);
      await execute(workflow, `wf-shape-${index}`, new TestSink(), await body(change));
      expect(workflow.fetch).toHaveBeenCalledTimes(1);

      const plain = await claude(false);
      await expect(execute(plain, `plain-shape-${index}`, new TestSink(), await body(change))).rejects.toMatchObject({
        status: 400,
        code,
      });
      expect(plain.fetch).not.toHaveBeenCalled();
    });
  }

  describe("repository skills in native mode", () => {
    const skillTool = { name: "Skill", description: "Load a skill", input_schema: { type: "object" } };
    const skills = async (on: boolean, workflow = false) =>
      harness({ protocol: "anthropic-messages", fetch: await anthropicReply(), skills: on, workflow });
    const withSkillTool = (v: Record<string, unknown>) => (v.tools = [runCommandTool, structuredOutputTool, skillTool]);
    const withSkillCall = (v: Record<string, unknown>) =>
      (v.messages as unknown[]).push(
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "toolu_sk_1", name: "Skill", input: { skill: "test" } }],
        },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_sk_1", content: "skill text" }] },
      );

    it("forwards the Skill tool and a Skill call for a skills session, and refuses both for any other", async () => {
      const on = await skills(true);
      await execute(on, "sk-tool", new TestSink(), await body(withSkillTool));
      await execute(on, "sk-call", new TestSink(), await body(withSkillCall));
      expect(on.fetch).toHaveBeenCalledTimes(2);
      const off = await skills(false);
      await expect(execute(off, "sk-off-tool", new TestSink(), await body(withSkillTool))).rejects.toMatchObject({
        status: 400,
        code: "tools_not_allowed",
      });
      await expect(execute(off, "sk-off-call", new TestSink(), await body(withSkillCall))).rejects.toMatchObject({
        status: 400,
        code: "unsupported_anthropic_feature",
      });
      expect(off.fetch).not.toHaveBeenCalled();
      // The refusal is recorded on the session (its code only), so a failed run can name it.
      expect(await off.proxy.requestRefusal(off.session.id)).toBe("tools_not_allowed");
    });

    it("counts Skill in a workflow session's tool cap, and still refuses a further tool", async () => {
      const h = await skills(true, true);
      await execute(
        h,
        "sk-wf",
        new TestSink(),
        await body((v) => (v.tools = [runCommandTool, structuredOutputTool, workflowTool, skillTool])),
      );
      expect(h.fetch).toHaveBeenCalledTimes(1);
      const extra = { name: "WebFetch", description: "x", input_schema: { type: "object" } };
      await expect(
        execute(
          h,
          "sk-wf-extra",
          new TestSink(),
          await body((v) => (v.tools = [runCommandTool, structuredOutputTool, workflowTool, skillTool, extra])),
        ),
      ).rejects.toMatchObject({ status: 400, code: "tools_not_allowed" });
    });
  });

  describe("Claude Code sub-agents (codingProfile.subAgents)", () => {
    const agentTool = {
      name: "Agent",
      description: "Launch a new agent to handle a task",
      input_schema: { type: "object", properties: { prompt: { type: "string" } } },
    };
    const subAgents = async (on: boolean) =>
      harness({ protocol: "anthropic-messages", fetch: await anthropicReply(), subAgents: on });
    const withAgentTool = (v: Record<string, unknown>) => (v.tools = [runCommandTool, structuredOutputTool, agentTool]);
    const withAgentCall = (v: Record<string, unknown>) =>
      (v.messages as unknown[]).push(
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "toolu_ag_1",
              name: "Agent",
              input: { description: "find tests", prompt: "List the test files", subagent_type: "general-purpose" },
            },
          ],
        },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_ag_1", content: "test/a.test.ts" }] },
      );

    it("forwards the Agent tool and a replayed Agent call for a subAgents session, and refuses both otherwise", async () => {
      const on = await subAgents(true);
      await execute(on, "ag-tool", new TestSink(), await body(withAgentTool));
      await execute(on, "ag-call", new TestSink(), await body(withAgentCall));
      expect(on.fetch).toHaveBeenCalledTimes(2);
      const off = await subAgents(false);
      await expect(execute(off, "ag-off-tool", new TestSink(), await body(withAgentTool))).rejects.toMatchObject({
        status: 400,
        code: "tools_not_allowed",
      });
      await expect(execute(off, "ag-off-call", new TestSink(), await body(withAgentCall))).rejects.toMatchObject({
        status: 400,
        code: "unsupported_anthropic_feature",
      });
      expect(off.fetch).not.toHaveBeenCalled();
    });

    // What the pinned Claude Code sends on a sub-agent's own requests (sub-agents-proxy-compatibility.test.ts):
    // the sub-agent's prompt as a plain-string user message, and thinking.display "omitted".
    const subAgentShape = (v: Record<string, unknown>) => {
      withAgentTool(v);
      (v.messages as unknown[])[0] = { role: "user", content: "List the test files" };
      v.thinking = { type: "adaptive", display: "omitted" };
    };

    it("forwards a sub-agent's plain-string prompt and thinking.display on a subAgents session, unchanged", async () => {
      const h = await subAgents(true);
      await execute(h, "ag-shape", new TestSink(), await body(subAgentShape));
      expect(h.fetch).toHaveBeenCalledTimes(1);
      const forwarded = JSON.parse((h.fetch.mock.calls[0][1] as RequestInit).body as string);
      expect(forwarded.messages[0]).toEqual({ role: "user", content: "List the test files" });
      expect(forwarded.thinking).toEqual({ type: "adaptive", display: "omitted" });
      const summarized = (v: Record<string, unknown>) => {
        subAgentShape(v);
        v.thinking = { type: "adaptive", display: "summarized" };
      };
      await execute(h, "ag-shape-summarized", new TestSink(), await body(summarized));
      expect(h.fetch).toHaveBeenCalledTimes(2);
    });

    it("refuses both shapes on a session without sub-agents, and an unknown display or an oversized prompt on one with them", async () => {
      const off = await subAgents(false);
      const stringOnly = (v: Record<string, unknown>) =>
        ((v.messages as unknown[])[0] = { role: "user", content: "x" });
      const displayOnly = (v: Record<string, unknown>) => (v.thinking = { type: "adaptive", display: "omitted" });
      for (const [key, change, code] of [
        ["ag-off-string", stringOnly, "invalid_anthropic_request"],
        ["ag-off-display", displayOnly, "unsupported_anthropic_feature"],
      ] as const) {
        await expect(execute(off, key, new TestSink(), await body(change))).rejects.toMatchObject({
          status: 400,
          code,
        });
      }
      expect(off.fetch).not.toHaveBeenCalled();
      const on = await subAgents(true);
      const unknownDisplay = (v: Record<string, unknown>) => {
        subAgentShape(v);
        v.thinking = { type: "adaptive", display: "full" };
      };
      const oversized = (v: Record<string, unknown>) => {
        subAgentShape(v);
        (v.messages as unknown[])[0] = { role: "user", content: "x".repeat(MAX_TOOL_TEXT_BYTES + 1) };
      };
      const assistantString = (v: Record<string, unknown>) => {
        subAgentShape(v);
        (v.messages as unknown[]).push({ role: "assistant", content: "plain" });
      };
      for (const [key, change] of [
        ["ag-on-display", unknownDisplay],
        ["ag-on-oversized", oversized],
        ["ag-on-assistant-string", assistantString],
      ] as const) {
        await expect(execute(on, key, new TestSink(), await body(change))).rejects.toMatchObject({ status: 400 });
      }
      expect(on.fetch).not.toHaveBeenCalled();
    });

    it("counts Agent in the tool cap with Skill and Workflow, and still refuses one more tool", async () => {
      const h = await harness({
        protocol: "anthropic-messages",
        fetch: await anthropicReply(),
        subAgents: true,
        skills: true,
        workflow: true,
      });
      const skillTool = { name: "Skill", description: "Load a skill", input_schema: { type: "object" } };
      const all = (v: Record<string, unknown>) =>
        (v.tools = [runCommandTool, structuredOutputTool, workflowTool, skillTool, agentTool]);
      await execute(h, "ag-cap", new TestSink(), await body(all));
      const extra = { name: "Bash", description: "shell", input_schema: { type: "object" } };
      const tooMany = (v: Record<string, unknown>) =>
        (v.tools = [runCommandTool, structuredOutputTool, workflowTool, skillTool, agentTool, extra]);
      await expect(execute(h, "ag-cap-2", new TestSink(), await body(tooMany))).rejects.toMatchObject({
        code: "tools_not_allowed",
      });
    });

    it("refuses a sub-agent request that names a model outside the session's allowed models", async () => {
      // Claude Code's Agent input can pick another model; the worker strips it, and the proxy refuses it anyway.
      const h = await subAgents(true);
      const otherModel = (v: Record<string, unknown>) => {
        withAgentTool(v);
        v.model = "claude-opus-5-5";
      };
      await expect(execute(h, "ag-model", new TestSink(), await body(otherModel))).rejects.toMatchObject({
        status: 403,
        code: "model_not_allowed",
      });
      expect(h.fetch).not.toHaveBeenCalled();
    });

    it("does not let a subAgents session use the Workflow or Skill tool", async () => {
      const h = await subAgents(true);
      const workflowOnly = (v: Record<string, unknown>) =>
        (v.tools = [runCommandTool, structuredOutputTool, workflowTool]);
      const skillTool = { name: "Skill", description: "Load a skill", input_schema: { type: "object" } };
      const skillOnly = (v: Record<string, unknown>) => (v.tools = [runCommandTool, structuredOutputTool, skillTool]);
      for (const [key, change] of [
        ["ag-wf", workflowOnly],
        ["ag-sk", skillOnly],
      ] as const) {
        await expect(execute(h, key, new TestSink(), await body(change))).rejects.toMatchObject({
          status: 400,
          code: "tools_not_allowed",
        });
      }
      expect(h.fetch).not.toHaveBeenCalled();
    });

    it("accepts subAgents on any protocol's session; only the Anthropic allowlist reads it", async () => {
      // Gemini CLI sessions carry it too (Substrate bridges read it); the Gemini parser reads it for the
      // invoke_agent declaration (gemini-request.test.ts), the OpenAI one does not need it.
      const h = await harness({ protocol: "openai-responses", subAgents: true });
      expect((await h.ledger.findSessionByCapabilityHash(capabilityHash(h.session.capability)))?.subAgents).toBe(true);
      const plain = await harness({ protocol: "openai-responses" });
      expect(
        (await plain.ledger.findSessionByCapabilityHash(capabilityHash(plain.session.capability)))?.subAgents,
      ).toBe(false);
    });
  });

  it("still refuses any other tool, a second extra tool, and an unknown thinking.display on a workflow session", async () => {
    const h = await claude(true);
    await expect(
      execute(
        h,
        "wf-bash",
        new TestSink(),
        await body((v) => (v.tools = [runCommandTool, { ...workflowTool, name: "Bash" }])),
      ),
    ).rejects.toMatchObject({ status: 400, code: "tools_not_allowed" });
    await expect(
      execute(
        h,
        "wf-four",
        new TestSink(),
        await body((v) => (v.tools = [runCommandTool, structuredOutputTool, workflowTool, { ...workflowTool }])),
      ),
    ).rejects.toMatchObject({ status: 400, code: "tools_not_allowed" });
    await expect(
      execute(
        h,
        "wf-tooluse-other",
        new TestSink(),
        await body((v) =>
          (v.messages as unknown[]).push({
            role: "assistant",
            content: [{ type: "tool_use", id: "toolu_x", name: "Bash", input: { command: "id" } }],
          }),
        ),
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(h.fetch).not.toHaveBeenCalled();
  });
});

describe("MCP tool names in the model-request allowlist", () => {
  const mcpPin = (exposedName: string): McpToolPin => ({
    exposedName,
    toolName: exposedName.split("__")[1] ?? exposedName,
    serverId: "server-1",
    serverName: exposedName.split("__")[0],
    definition: { description: "A tool", inputSchema: { type: "object" } },
  });
  const LIST_ISSUES = "mcp__wardby_mcp__github__list_issues";
  const runCommandTool = {
    name: "mcp__wardby_tools__run_command",
    description: "Run a command",
    input_schema: { type: "object", properties: { command: { type: "string" } } },
  };
  const structuredOutputTool = { name: "StructuredOutput", description: "Report", input_schema: { type: "object" } };
  const mcpTool = (name: string) => ({
    name,
    description: "List issues",
    input_schema: { type: "object", properties: { repo: { type: "string" } }, required: ["repo"] },
  });
  const anthropicReply = async () => {
    const response = JSON.parse(await fixture("anthropic-message-response.json"));
    return async () => Response.json(response);
  };
  const claude = async (mcpTools?: CodingToolPin[]) =>
    harness({ protocol: "anthropic-messages", fetch: await anthropicReply(), mcpTools });
  const body = async (change: (body: Record<string, unknown>) => void) => {
    const value = JSON.parse(await fixture("anthropic-sdk-request.json"));
    value.stream = false;
    change(value);
    return JSON.stringify(value);
  };
  const withToolTurn = (name: string) => (value: Record<string, unknown>) => {
    (value.messages as unknown[]).push(
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_mcp_1", name, input: { repo: "a/b" } }] },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_mcp_1",
            content: [{ type: "text", text: "[]" }],
            cache_control: { type: "ephemeral" },
          },
        ],
      },
    );
  };

  it("forwards a request advertising a pinned MCP tool next to run_command", async () => {
    const h = await claude([mcpPin("github__list_issues")]);
    await execute(
      h,
      "mcp-tools",
      new TestSink(),
      await body((v) => (v.tools = [runCommandTool, mcpTool(LIST_ISSUES)])),
    );
    expect(h.fetch).toHaveBeenCalledTimes(1);
    const forwarded = JSON.parse((h.fetch.mock.calls[0][1] as RequestInit).body as string);
    expect(forwarded.tools.map((tool: { name: string }) => tool.name)).toEqual([runCommandTool.name, LIST_ISSUES]);
  });

  it("forwards a pinned MCP tool's tool_use and tool_result blocks", async () => {
    const h = await claude([mcpPin("github__list_issues")]);
    await execute(
      h,
      "mcp-turn",
      new TestSink(),
      await body((v) => {
        v.tools = [runCommandTool, mcpTool(LIST_ISSUES)];
        withToolTurn(LIST_ISSUES)(v);
      }),
    );
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });

  it("refuses a tool definition whose MCP name is not pinned", async () => {
    const h = await claude([mcpPin("github__list_issues")]);
    await expect(
      execute(
        h,
        "mcp-unpinned",
        new TestSink(),
        await body((v) => (v.tools = [runCommandTool, mcpTool("mcp__wardby_mcp__github__delete_repo")])),
      ),
    ).rejects.toMatchObject({ status: 400, code: "tools_not_allowed" });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("refuses a tool_use block whose MCP name is not pinned", async () => {
    const h = await claude([mcpPin("github__list_issues")]);
    await expect(
      execute(h, "mcp-unpinned-use", new TestSink(), await body(withToolTurn("mcp__wardby_mcp__github__delete_repo"))),
    ).rejects.toMatchObject({ status: 400, code: "unsupported_anthropic_feature" });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("refuses a pinned MCP tool whose definition carries keys Claude Code never sends", async () => {
    const h = await claude([mcpPin("github__list_issues")]);
    await expect(
      execute(
        h,
        "mcp-extra-key",
        new TestSink(),
        await body((v) => (v.tools = [{ ...mcpTool(LIST_ISSUES), type: "web_search_20250305" }])),
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      execute(
        h,
        "mcp-no-schema",
        new TestSink(),
        await body((v) => (v.tools = [{ name: LIST_ISSUES, description: "x" }])),
      ),
    ).rejects.toMatchObject({ status: 400, code: "tools_not_allowed" });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("allows two tools plus one per pin, and no more", async () => {
    const pins = [mcpPin("github__list_issues"), mcpPin("github__get_issue")];
    const all = [
      runCommandTool,
      structuredOutputTool,
      mcpTool(LIST_ISSUES),
      mcpTool("mcp__wardby_mcp__github__get_issue"),
    ];
    const h = await claude(pins);
    await execute(h, "mcp-four", new TestSink(), await body((v) => (v.tools = all)));
    expect(h.fetch).toHaveBeenCalledTimes(1);
    await expect(
      execute(h, "mcp-duplicate", new TestSink(), await body((v) => (v.tools = [...all, mcpTool(LIST_ISSUES)]))),
    ).rejects.toMatchObject({ status: 400, code: "tools_not_allowed" });
  });

  it("accepts a pinned native tool by its plain name, next to MCP pins", async () => {
    const native: NativeToolPin = {
      kind: "native",
      exposedName: "code_search",
      toolId: "tool-1",
      toolName: "code_search",
      definition: { description: "Search code", inputSchema: { type: "object" } },
      pinned: {
        code: "return 1;",
        paramsZod: "z.object({})",
        grants: {
          allowedSecrets: ["API_KEY"],
          allowedDatastorePrefixes: [],
          allowedHosts: [],
          allowedSharedDatastorePrefixes: {},
        },
      },
    };
    const h = await claude([mcpPin("github__list_issues"), native]);
    await execute(
      h,
      "native-tool",
      new TestSink(),
      await body((v) => {
        v.tools = [runCommandTool, mcpTool(LIST_ISSUES), mcpTool("mcp__wardby_mcp__code_search")];
        withToolTurn("mcp__wardby_mcp__code_search")(v);
      }),
    );
    expect(h.fetch).toHaveBeenCalledTimes(1);
    await expect(
      execute(
        h,
        "native-unpinned",
        new TestSink(),
        await body((v) => (v.tools = [runCommandTool, mcpTool("mcp__wardby_mcp__other_tool")])),
      ),
    ).rejects.toMatchObject({ status: 400, code: "tools_not_allowed" });
  });

  it("keeps today's behaviour exactly for a session without pins", async () => {
    const h = await claude();
    await expect(
      execute(h, "no-pins-def", new TestSink(), await body((v) => (v.tools = [runCommandTool, mcpTool(LIST_ISSUES)]))),
    ).rejects.toMatchObject({ status: 400, code: "tools_not_allowed" });
    await expect(
      execute(h, "no-pins-use", new TestSink(), await body(withToolTurn(LIST_ISSUES))),
    ).rejects.toMatchObject({ status: 400, code: "unsupported_anthropic_feature" });
    await expect(
      execute(
        h,
        "no-pins-three",
        new TestSink(),
        await body(
          (v) => (v.tools = [runCommandTool, structuredOutputTool, { ...structuredOutputTool, name: "Other" }]),
        ),
      ),
    ).rejects.toMatchObject({ status: 400, code: "tools_not_allowed" });
    await execute(
      h,
      "no-pins-ok",
      new TestSink(),
      await body((v) => (v.tools = [runCommandTool, structuredOutputTool])),
    );
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not take a pin's exposed name without the wardby_mcp prefix", async () => {
    const h = await claude([mcpPin("github__list_issues")]);
    await expect(
      execute(h, "mcp-bare", new TestSink(), await body((v) => (v.tools = [mcpTool("github__list_issues")]))),
    ).rejects.toMatchObject({ status: 400, code: "tools_not_allowed" });
  });

  describe("recorded Claude Code 2.1.286 MCP turn", () => {
    const recorded = async () =>
      JSON.parse(await fixture("claude-code-2.1.286-mcp-requests.json")) as {
        anthropic: { scenario: string; anthropicBeta: string; body: Record<string, unknown> }[];
      };

    it("forwards both recorded requests for a session that pins the tool", async () => {
      const { anthropic } = await recorded();
      expect(anthropic).toHaveLength(2);
      for (const [index, { scenario, anthropicBeta, body }] of anthropic.entries()) {
        const h = await claude([mcpPin("echo")]);
        await h.proxy.execute(
          {
            bearer: h.session.capability,
            protocol: "anthropic-messages",
            rawBody: JSON.stringify({ ...body, model: "claude-sonnet-5", stream: false }),
            requestKey: `claude-mcp-${index}`,
            anthropicBeta,
          },
          new TestSink(),
        );
        expect(h.fetch, scenario).toHaveBeenCalledTimes(1);
      }
    });

    it("refuses the recorded requests for a session without that pin", async () => {
      const { anthropic } = await recorded();
      for (const [index, { anthropicBeta, body }] of anthropic.entries()) {
        const h = await claude(index === 0 ? undefined : [mcpPin("other")]);
        await expect(
          h.proxy.execute(
            {
              bearer: h.session.capability,
              protocol: "anthropic-messages",
              rawBody: JSON.stringify({ ...body, model: "claude-sonnet-5", stream: false }),
              requestKey: `claude-mcp-refused-${index}`,
              anthropicBeta,
            },
            new TestSink(),
          ),
        ).rejects.toMatchObject({ status: 400 });
        expect(h.fetch).not.toHaveBeenCalled();
      }
    });
  });

  describe("recorded Codex 0.160.1 MCP requests", () => {
    const recorded = async () =>
      JSON.parse(await fixture("codex-0.160.1-mcp-requests.json")) as {
        responses: { scenario: string; outcome: "forwarded" | "refused"; body: Record<string, unknown> }[];
      };

    it("forwards the code-mode and namespace layouts for a session with pins", async () => {
      const forwarded = (await recorded()).responses.filter((entry) => entry.outcome === "forwarded");
      expect(forwarded.length).toBeGreaterThanOrEqual(4);
      for (const [index, { scenario, body }] of forwarded.entries()) {
        const h = await harness({
          fetch: async () => new Response(completedSse(), { status: 200 }),
          mcpTools: [mcpPin("echo")],
        });
        await execute(h, `codex-mcp-${index}`, new TestSink(), JSON.stringify({ ...body, model: "test-model" }));
        expect(h.fetch, scenario).toHaveBeenCalledTimes(1);
      }
    });

    it("forwards the tool_search layout (gpt-5.5) unchanged, with or without pins", async () => {
      const toolSearch = (await recorded()).responses.filter((entry) =>
        entry.scenario.startsWith("gpt-5.5 tool_search"),
      );
      expect(toolSearch).toHaveLength(3);
      const inputTypes = toolSearch.map(({ body }) => (body.input as { type: string }[]).map((item) => item.type));
      expect(inputTypes[1]).toContain("tool_search_output");
      expect(inputTypes[2]).toContain("function_call");
      for (const mcpTools of [undefined, [mcpPin("echo")]]) {
        for (const [index, { scenario, body }] of toolSearch.entries()) {
          const h = await harness({ fetch: async () => new Response(completedSse(), { status: 200 }), mcpTools });
          const request = { ...body, model: "test-model" };
          await execute(h, `codex-tool-search-${index}`, new TestSink(), JSON.stringify(request));
          expect(h.fetch, scenario).toHaveBeenCalledTimes(1);
          const forwarded = JSON.parse((h.fetch.mock.calls[0][1] as RequestInit).body as string);
          expect(forwarded, scenario).toEqual({
            ...request,
            max_output_tokens: PROXY_DEFAULT_MAX_OUTPUT_TOKENS,
            store: false,
            background: false,
          });
        }
      }
    });
  });
});
