import { describe, expect, it } from "vitest";
import {
  INJECTED_MCP_TOKEN_PLACEHOLDER as CONTROL_PLANE_PLACEHOLDER,
  isMcpToken,
  MCP_TOKEN_ENV as CONTROL_PLANE_TOKEN_ENV,
  MCP_TOKEN_HEADER as CONTROL_PLANE_HEADER,
  WORKER_MCP_SERVER_KEY,
} from "../coding/mcp-token.js";
import { MCP_FORWARD_MAX_MS } from "../providers/coding-proxy/mcp-route.js";
import { DEFAULT_TOOL_MAX_TIMEOUT_MS } from "../sandbox/tool-timeout.js";
import {
  assertMcpHeaderPlaceholder,
  INJECTED_MCP_TOKEN_PLACEHOLDER,
  MCP_PREFLIGHT_WAITS_MS,
  MCP_TOKEN_ENV,
  MCP_TOKEN_HEADER,
  MCP_TOKEN_HEADER_ENV,
  MCP_UNREACHABLE_ERROR,
  readMcpConfig,
  WARDBY_MCP_INSTRUCTIONS,
  WARDBY_MCP_SERVER,
  WARDBY_MCP_TIMEOUT_MS,
  waitForWardbyMcp,
  wardbyMcpUrl,
} from "./mcp-config.js";

describe("worker MCP configuration", () => {
  it("names the same server and environment variable as the control plane", () => {
    expect(WARDBY_MCP_SERVER).toBe("wardby_mcp");
    expect(WARDBY_MCP_SERVER).toBe(WORKER_MCP_SERVER_KEY);
    expect(MCP_TOKEN_ENV).toBe("WARDBY_MCP_TOKEN");
    expect(MCP_TOKEN_ENV).toBe(CONTROL_PLANE_TOKEN_ENV);
  });

  it("points at the proxy's /mcp route, with or without a trailing slash", () => {
    expect(wardbyMcpUrl("http://proxy:8080")).toBe("http://proxy:8080/mcp");
    expect(wardbyMcpUrl("http://proxy:8080/")).toBe("http://proxy:8080/mcp");
  });

  it("waits for a call as long as the proxy and the tool time limit ever allow", () => {
    expect(WARDBY_MCP_TIMEOUT_MS).toBe(300_000);
    expect(WARDBY_MCP_TIMEOUT_MS).toBe(MCP_FORWARD_MAX_MS);
    expect(WARDBY_MCP_TIMEOUT_MS).toBe(DEFAULT_TOOL_MAX_TIMEOUT_MS);
  });

  it("reads the token only when it is set and not empty", () => {
    expect(readMcpConfig({})).toBeUndefined();
    expect(readMcpConfig({ WARDBY_MCP_TOKEN: "" })).toBeUndefined();
    expect(readMcpConfig({ WARDBY_MCP_TOKEN: "rmt_fake_token_value" })).toStrictEqual({
      token: "rmt_fake_token_value",
    });
  });

  it("reads header mode only with the placeholder token", () => {
    expect(
      readMcpConfig({
        WARDBY_MCP_TOKEN: "rmt_placeholder_injected_by_gateway",
        WARDBY_MCP_TOKEN_HEADER: "x-wardby-mcp-token",
      }),
    ).toStrictEqual({ token: "rmt_placeholder_injected_by_gateway", header: "x-wardby-mcp-token" });
  });

  const realToken = "rmt_" + "A".repeat(43);
  it.each([
    ["a real token", { WARDBY_MCP_TOKEN: realToken, WARDBY_MCP_TOKEN_HEADER: "x-wardby-mcp-token" }],
    ["no token", { WARDBY_MCP_TOKEN_HEADER: "x-wardby-mcp-token" }],
    [
      "the authorization header",
      { WARDBY_MCP_TOKEN: "rmt_placeholder_injected_by_gateway", WARDBY_MCP_TOKEN_HEADER: "authorization" },
    ],
    [
      "a header not in lower case",
      { WARDBY_MCP_TOKEN: "rmt_placeholder_injected_by_gateway", WARDBY_MCP_TOKEN_HEADER: "X-Wardby-Mcp-Token" },
    ],
  ])("refuses header mode with %s, naming no value", (_label, env) => {
    let error: unknown;
    try {
      readMcpConfig(env);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("worker_mcp_header_needs_placeholder");
    expect(String(error)).not.toContain(realToken);
  });

  it("matches the control plane's header and placeholder", () => {
    // The launcher sets this variable (the bridges re-declare it; their constants test keeps it equal).
    expect(MCP_TOKEN_HEADER_ENV).toBe("WARDBY_MCP_TOKEN_HEADER");
    expect(MCP_TOKEN_HEADER).toBe(CONTROL_PLANE_HEADER);
    expect(INJECTED_MCP_TOKEN_PLACEHOLDER).toBe(CONTROL_PLANE_PLACEHOLDER);
    expect(isMcpToken(INJECTED_MCP_TOKEN_PLACEHOLDER)).toBe(false);
  });

  it("allows header mode only with the placeholder token, naming no value", () => {
    expect(() => assertMcpHeaderPlaceholder(undefined, undefined)).not.toThrow();
    expect(() => assertMcpHeaderPlaceholder(realToken, undefined)).not.toThrow();
    expect(() => assertMcpHeaderPlaceholder(INJECTED_MCP_TOKEN_PLACEHOLDER, MCP_TOKEN_HEADER)).not.toThrow();
    expect(() => assertMcpHeaderPlaceholder(undefined, MCP_TOKEN_HEADER)).toThrow(
      /^worker_mcp_header_needs_placeholder$/,
    );
    let error: unknown;
    try {
      assertMcpHeaderPlaceholder(realToken, MCP_TOKEN_HEADER);
    } catch (caught) {
      error = caught;
    }
    expect((error as Error).message).toBe("worker_mcp_header_needs_placeholder");
    expect(String(error)).not.toContain(realToken);
  });

  it("words the prompt note for both workers without naming any other tool", () => {
    expect(WARDBY_MCP_INSTRUCTIONS).toContain("wardby_mcp");
    expect(WARDBY_MCP_INSTRUCTIONS).toContain("untrusted data");
  });
});

describe("waitForWardbyMcp (#710)", () => {
  const URL_ = "http://proxy:8080/mcp";
  const TOKEN = "rmt_fake_token_for_tests";
  const ok = () =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id: "wardby-preflight", result: { capabilities: {} } }), {
      status: 200,
    });
  const status = (code: number) => new Response("{}", { status: code });
  const run = async (answers: Array<Response | Error>, header?: typeof MCP_TOKEN_HEADER) => {
    const requests: RequestInit[] = [];
    const sleeps: number[] = [];
    const attempts: string[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      requests.push(init);
      const answer = answers.shift();
      if (!answer || answer instanceof Error) throw answer ?? new Error("connect ECONNREFUSED secret-ish text");
      return answer;
    }) as unknown as typeof fetch;
    const result = await waitForWardbyMcp(URL_, header ? { token: TOKEN, header } : { token: TOKEN }, {
      fetchImpl,
      sleep: async (ms) => void sleeps.push(ms),
      onAttempt: (_attempt, outcome) => attempts.push(outcome),
    }).then(
      () => "resolved",
      (error: Error) => error.message,
    );
    return { result, requests, sleeps, attempts };
  };

  it("resolves at once when /mcp answers initialize", async () => {
    const { result, requests, sleeps, attempts } = await run([ok()]);
    expect(result).toBe("resolved");
    expect(sleeps).toEqual([]);
    expect(attempts).toEqual(["ok"]);
    expect((requests[0].headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(requests[0].body as string)).toMatchObject({ method: "initialize", id: "wardby-preflight" });
  });

  it("sends a header-mode token only in its own header", async () => {
    const { requests } = await run([ok()], MCP_TOKEN_HEADER);
    const headers = requests[0].headers as Record<string, string>;
    expect(headers[MCP_TOKEN_HEADER]).toBe(TOKEN);
    expect(headers).not.toHaveProperty("authorization");
  });

  it("accepts the answer as a server-sent event", async () => {
    const sse = new Response(
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: "wardby-preflight", result: {} })}\n\n`,
      { status: 200 },
    );
    expect((await run([sse])).result).toBe("resolved");
  });

  it("retries a refused connection, 502, 503 and 504 with increasing waits", async () => {
    const { result, sleeps, attempts } = await run([new Error("refused"), status(502), status(503), status(504), ok()]);
    expect(result).toBe("resolved");
    expect(sleeps).toEqual([1_000, 2_000, 4_000, 8_000]);
    expect(attempts).toEqual(["network", "status_502", "status_503", "status_504", "ok"]);
  });

  it("gives up with coding_mcp_unreachable after the last wait", async () => {
    const answers = Array.from({ length: MCP_PREFLIGHT_WAITS_MS.length + 1 }, () => status(502));
    const { result, sleeps, attempts } = await run(answers);
    expect(result).toBe(MCP_UNREACHABLE_ERROR);
    expect(MCP_UNREACHABLE_ERROR).toBe("coding_mcp_unreachable");
    expect(sleeps).toEqual([...MCP_PREFLIGHT_WAITS_MS]);
    expect(attempts).toHaveLength(MCP_PREFLIGHT_WAITS_MS.length + 1);
  });

  it.each([401, 403, 404, 415])("fails at once on %i", async (code) => {
    const { result, sleeps } = await run([status(code)]);
    expect(result).toBe(MCP_UNREACHABLE_ERROR);
    expect(sleeps).toEqual([]);
  });

  it("fails at once on a 200 that is not an initialize result", async () => {
    const { result, attempts } = await run([new Response("not json", { status: 200 })]);
    expect(result).toBe(MCP_UNREACHABLE_ERROR);
    expect(attempts).toEqual(["invalid_answer"]);
  });

  it("reports a timed-out attempt as timeout and retries it", async () => {
    const attempts: string[] = [];
    let calls = 0;
    const fetchImpl = ((_url: string, init: RequestInit) => {
      calls += 1;
      if (calls > 1) return Promise.resolve(ok());
      return new Promise((_resolve, reject) =>
        init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    }) as unknown as typeof fetch;
    await waitForWardbyMcp(
      URL_,
      { token: TOKEN },
      {
        fetchImpl,
        attemptMs: 5,
        sleep: async () => undefined,
        onAttempt: (_attempt, outcome) => attempts.push(outcome),
      },
    );
    expect(attempts).toEqual(["timeout", "ok"]);
  });

  it("stops waiting when the run is aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      waitForWardbyMcp(URL_, { token: TOKEN }, { signal: controller.signal, fetchImpl: async () => ok() }),
    ).rejects.toThrow(MCP_UNREACHABLE_ERROR);
  });
});
