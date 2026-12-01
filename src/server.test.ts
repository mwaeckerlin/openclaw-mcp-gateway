import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { EventEmitter } from "node:events";
import { modelsProbeDeadlineMs } from "./readonly-rpc-tools.js";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { healthReport, runAllowedToolWithArguments } from "./server.js";
import { __testing as rpcTesting } from "./gateway-rpc.js";

const TEST_CONFIG = {
  baseUrl: "http://gateway.example.invalid/",
  token: "test-token"
};

// ---------------------------------------------------------- FakeWebSocket

class FakeWebSocket extends EventEmitter {
  public readonly sent: string[] = [];
  public readyState = 1;

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  emitOpen(): void {
    this.emit("open");
  }

  emitMessage(payload: unknown): void {
    const text = typeof payload === "string" ? payload : JSON.stringify(payload);
    this.emit("message", Buffer.from(text, "utf8"));
  }
}

function parseFrame(raw: string): Record<string, unknown> {
  return JSON.parse(raw) as Record<string, unknown>;
}

// ---------------------------------------------------------- fetch mock

async function withFetch(
  mock: typeof globalThis.fetch,
  run: () => Promise<void>
): Promise<void> {
  const saved = globalThis.fetch;
  globalThis.fetch = mock;
  try {
    await run();
  } finally {
    globalThis.fetch = saved;
  }
}

function statusTextFor(status: number): string {
  const map: Record<number, string> = {
    200: "OK",
    401: "Unauthorized",
    403: "Forbidden",
    404: "Not Found",
    500: "Internal Server Error",
    501: "Not Implemented"
  };
  return map[status] ?? "Unknown";
}

function makeResponse(status: number, body: string, contentType = "text/plain"): Response {
  return new Response(body, {
    status,
    statusText: statusTextFor(status),
    headers: { "Content-Type": contentType }
  });
}

function makeJsonResponse(status: number, body: unknown): Response {
  return makeResponse(status, JSON.stringify(body), "application/json; charset=utf-8");
}

// ---------------------------------------------------------- health report

test("healthReport is ready when the OpenClaw gateway answers its /healthz", async () => {
  const asked: string[] = [];
  await withFetch(async (input) => {
    asked.push(String(input));
    return makeJsonResponse(200, { ok: true });
  }, async () => {
    const report = await healthReport(TEST_CONFIG);
    assert.equal(report.status, "ready");
    assert.equal(report.gateway.reachable, true);
    assert.equal(report.gateway.detail, "HTTP 200");
  });
  assert.deepEqual(asked, ["http://gateway.example.invalid/healthz"]);
});

test("healthReport waits for the gateway and names why it is not reachable", async () => {
  await withFetch(async () => {
    throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
  }, async () => {
    const report = await healthReport(TEST_CONFIG);
    assert.equal(report.status, "waiting for gateway");
    assert.equal(report.gateway.reachable, false);
    assert.match(report.gateway.detail, /not reachable: ECONNREFUSED/);
  });
});

test("healthReport counts any HTTP answer of the gateway as reachable", async () => {
  await withFetch(async () => makeResponse(503, "starting"), async () => {
    const report = await healthReport(TEST_CONFIG);
    assert.equal(report.gateway.reachable, true);
    assert.equal(report.gateway.detail, "HTTP 503");
  });
});

// ---------------------------------------------------------- HTTP tool tests

test("runAllowedToolWithArguments returns text body for openclaw_gateway_status on 200", async () => {
  await withFetch(async () => makeResponse(200, "ok"), async () => {
    const result = await runAllowedToolWithArguments("openclaw_gateway_status", {}, TEST_CONFIG);
    assert.equal(result.trim(), "ok");
  });
});

test("runAllowedToolWithArguments returns (no output) for empty 200 body", async () => {
  await withFetch(async () => makeResponse(200, "   "), async () => {
    const result = await runAllowedToolWithArguments("openclaw_gateway_status", {}, TEST_CONFIG);
    assert.equal(result, "(no output)");
  });
});

test("runAllowedToolWithArguments returns formatted JSON for openclaw_sessions_list on 200", async () => {
  const body = {
    ok: true,
    result: {
      details: {
        count: 2,
        sessions: [
          { sessionKey: "main", kind: "main", model: "gpt-5.4", filePath: "/hidden" },
          { sessionKey: "child", kind: "cron" }
        ]
      }
    }
  };
  await withFetch(async () => makeJsonResponse(200, body), async () => {
    const result = await runAllowedToolWithArguments("openclaw_sessions_list", {}, TEST_CONFIG);
    const parsed = JSON.parse(result);
    assert.equal(parsed.total, 2);
    assert.equal(parsed.returned, 2);
    assert.equal(parsed.sessions[0].sessionKey, "main");
    assert.equal(Object.hasOwn(parsed.sessions[0], "filePath"), false);
  });
});

test("runAllowedToolWithArguments validates openclaw_sessions_list pagination input", async () => {
  await assert.rejects(
    runAllowedToolWithArguments("openclaw_sessions_list", { limit: 0 }, TEST_CONFIG),
    (error: unknown) =>
      error instanceof McpError &&
      error.code === ErrorCode.InvalidParams &&
      /validation mismatch/i.test(error.message)
  );
});

test("runAllowedToolWithArguments returns curated openclaw_session_status fields", async () => {
  const body = {
    ok: true,
    result: {
      details: {
        sessionKey: "main",
        status: "active",
        model: "gpt-5.4",
        usage: { totalTokens: 100, internalDebug: "drop" },
        task: { runId: "run-1", status: "running", secretPath: "/tmp/secret" }
      }
    }
  };
  await withFetch(async () => makeJsonResponse(200, body), async () => {
    const result = await runAllowedToolWithArguments("openclaw_session_status", { sessionKey: "main" }, TEST_CONFIG);
    const parsed = JSON.parse(result);
    assert.equal(parsed.sessionKey, "main");
    assert.equal(parsed.usage.totalTokens, 100);
    assert.equal(Object.hasOwn(parsed.usage, "internalDebug"), false);
    assert.equal(Object.hasOwn(parsed.task, "secretPath"), false);
  });
});

test("runAllowedToolWithArguments throws capability McpError on gateway 404", async () => {
  await withFetch(async () => makeResponse(404, "not found"), async () => {
    await assert.rejects(
      runAllowedToolWithArguments("openclaw_gateway_status", {}, TEST_CONFIG),
      (error: unknown) =>
        error instanceof McpError &&
        error.code === ErrorCode.InternalError &&
        /not supported/.test(error.message)
    );
  });
});

test("runAllowedToolWithArguments throws capability McpError on gateway 501", async () => {
  await withFetch(async () => makeResponse(501, "not implemented"), async () => {
    await assert.rejects(
      runAllowedToolWithArguments("openclaw_gateway_status", {}, TEST_CONFIG),
      (error: unknown) =>
        error instanceof McpError &&
        error.code === ErrorCode.InternalError &&
        /not supported/.test(error.message)
    );
  });
});

test("runAllowedToolWithArguments throws McpError on gateway 500", async () => {
  await withFetch(async () => makeResponse(500, "server error"), async () => {
    await assert.rejects(
      runAllowedToolWithArguments("openclaw_gateway_status", {}, TEST_CONFIG),
      (error: unknown) =>
        error instanceof McpError &&
        error.code === ErrorCode.InternalError &&
        /500/.test(error.message)
    );
  });
});

test("runAllowedToolWithArguments throws capability McpError when 200 body contains endpoint_disabled", async () => {
  const body = { error: { code: "endpoint_disabled", message: "endpoint_disabled" } };
  await withFetch(async () => makeJsonResponse(200, body), async () => {
    await assert.rejects(
      runAllowedToolWithArguments("openclaw_gateway_status", {}, TEST_CONFIG),
      (error: unknown) =>
        error instanceof McpError &&
        error.code === ErrorCode.InternalError &&
        /not supported/.test(error.message)
    );
  });
});

test("runAllowedToolWithArguments throws timeout McpError on AbortError from fetch", async () => {
  await withFetch(async () => {
    const err = new Error("The operation was aborted.");
    err.name = "AbortError";
    throw err;
  }, async () => {
    await assert.rejects(
      runAllowedToolWithArguments("openclaw_gateway_status", {}, TEST_CONFIG),
      (error: unknown) =>
        error instanceof McpError &&
        error.code === ErrorCode.InternalError &&
        /timed out/.test(error.message)
    );
  });
});

test("runAllowedToolWithArguments throws McpError on fetch network failure", async () => {
  await withFetch(async () => {
    throw new Error("ECONNREFUSED");
  }, async () => {
    await assert.rejects(
      runAllowedToolWithArguments("openclaw_gateway_status", {}, TEST_CONFIG),
      (error: unknown) =>
        error instanceof McpError &&
        error.code === ErrorCode.InternalError &&
        /ECONNREFUSED/.test(error.message)
    );
  });
});

test("runAllowedToolWithArguments throws InvalidParams McpError for unknown tool", async () => {
  await assert.rejects(
    runAllowedToolWithArguments("not_a_real_tool", {}, TEST_CONFIG),
    (error: unknown) =>
      error instanceof McpError &&
      error.code === ErrorCode.InvalidParams &&
      /unknown tool/i.test(error.message)
  );
});

test("runAllowedToolWithArguments rejects disabled tools with clear error", async () => {
  await assert.rejects(
    runAllowedToolWithArguments("openclaw_gateway_status", {}, TEST_CONFIG, new Set(["openclaw_gateway_status"])),
    (error: unknown) =>
      error instanceof McpError &&
      error.code === ErrorCode.InvalidParams &&
      /disabled by DISABLE_TOOLS/i.test(error.message)
  );
});

test("runAllowedToolWithArguments includes error details from JSON gateway error body", async () => {
  const body = { error: { code: "RATE_LIMITED", message: "too many requests" } };
  await withFetch(async () => makeJsonResponse(429, body), async () => {
    await assert.rejects(
      runAllowedToolWithArguments("openclaw_gateway_status", {}, TEST_CONFIG),
      (error: unknown) =>
        error instanceof McpError &&
        error.code === ErrorCode.InternalError &&
        /RATE_LIMITED|too many/.test(error.message)
    );
  });
});

test("runAllowedToolWithArguments dispatches openclaw_status via status RPC family", async () => {
  const ws = new FakeWebSocket();
  rpcTesting.setWebSocketFactory(() => ws);

  const promise = runAllowedToolWithArguments("openclaw_status", { type: "default" }, TEST_CONFIG);

  ws.emitOpen();
  ws.emitMessage({ type: "event", event: "connect.challenge" });
  const connectFrame = parseFrame(ws.sent[0]!);
  ws.emitMessage({ type: "res", id: connectFrame.id, ok: true, payload: {} });
  const methodFrame = parseFrame(ws.sent[1]!);
  assert.equal(methodFrame.method, "status");
  ws.emitMessage({
    type: "res",
    id: methodFrame.id,
    ok: true,
    payload: { runtimeVersion: "2026.4.15", sessions: { total: 0 } }
  });

  const parsed = JSON.parse(await promise);
  assert.equal(parsed.type, "default");
  assert.equal(parsed.status.runtimeVersion, "2026.4.15");
  rpcTesting.resetWebSocketFactory();
});

test("runAllowedToolWithArguments rejects openclaw_logs follow mode", async () => {
  await assert.rejects(
    runAllowedToolWithArguments("openclaw_logs", { follow: true }, TEST_CONFIG),
    (error: unknown) =>
      error instanceof McpError &&
      error.code === ErrorCode.InvalidParams &&
      /follow mode is not supported/i.test(error.message)
  );
});

test("runAllowedToolWithArguments blocks sensitive config_get path", async () => {
  await assert.rejects(
      runAllowedToolWithArguments("openclaw_config_get", { path: "channels.telegram.token" }, TEST_CONFIG),
      (error: unknown) =>
        error instanceof McpError &&
        error.code === ErrorCode.InvalidParams &&
        /secret-bearing config paths are blocked/i.test(error.message)
  );
});

// ---------------------------------------------------------- skills RPC tool tests

test("runAllowedToolWithArguments dispatches openclaw_skills_list via skills.status RPC", async () => {
  const ws = new FakeWebSocket();
  rpcTesting.setWebSocketFactory(() => ws);

  const promise = runAllowedToolWithArguments("openclaw_skills_list", { limit: 1 }, TEST_CONFIG);

  ws.emitOpen();
  ws.emitMessage({ type: "event", event: "connect.challenge" });
  const connectFrame = parseFrame(ws.sent[0]!);
  ws.emitMessage({ type: "res", id: connectFrame.id, ok: true, payload: {} });
  const methodFrame = parseFrame(ws.sent[1]!);
  assert.equal(methodFrame.method, "skills.status");
  ws.emitMessage({
    type: "res",
    id: methodFrame.id,
    ok: true,
    payload: {
      skills: [
        { name: "weather", skillKey: "weather", description: "Weather", eligible: true, filePath: "/secret" }
      ]
    }
  });

  const result = JSON.parse(await promise);
  assert.equal(result.total, 1);
  assert.equal(result.returned, 1);
  assert.equal(result.skills[0].name, "weather");
  assert.equal(Object.hasOwn(result.skills[0], "filePath"), false);
  rpcTesting.resetWebSocketFactory();
});

test("runAllowedToolWithArguments returns selected skill detail", async () => {
  const ws = new FakeWebSocket();
  rpcTesting.setWebSocketFactory(() => ws);

  const promise = runAllowedToolWithArguments("openclaw_skills_detail", { skillKey: "weather" }, TEST_CONFIG);

  ws.emitOpen();
  ws.emitMessage({ type: "event", event: "connect.challenge" });
  const connectFrame = parseFrame(ws.sent[0]!);
  ws.emitMessage({ type: "res", id: connectFrame.id, ok: true, payload: {} });
  const methodFrame = parseFrame(ws.sent[1]!);
  ws.emitMessage({
    type: "res",
    id: methodFrame.id,
    ok: true,
    payload: {
      skills: [
        { name: "calendar", skillKey: "calendar", description: "Calendar" },
        { name: "weather", skillKey: "weather", description: "Weather" }
      ]
    }
  });

  const result = JSON.parse(await promise);
  assert.equal(methodFrame.method, "skills.status");
  assert.equal(result.skillKey, "weather");
  rpcTesting.resetWebSocketFactory();
});

// ---------------------------------------------------------- cron RPC tool tests

test("runAllowedToolWithArguments dispatches cron.status via RPC and returns payload", async () => {
  const ws = new FakeWebSocket();
  rpcTesting.setWebSocketFactory(() => ws);

  const promise = runAllowedToolWithArguments("openclaw_cron_status", {}, TEST_CONFIG);

  ws.emitOpen();
  ws.emitMessage({ type: "event", event: "connect.challenge" });
  const connectFrame = parseFrame(ws.sent[0]!);
  ws.emitMessage({ type: "res", id: connectFrame.id, ok: true, payload: {} });
  const methodFrame = parseFrame(ws.sent[1]!);
  assert.equal(methodFrame.method, "cron.status");
  ws.emitMessage({
    type: "res",
    id: methodFrame.id,
    ok: true,
    payload: { enabled: true, jobCount: 3 }
  });

  const result = await promise;
  assert.ok(result.includes("enabled"));
  rpcTesting.resetWebSocketFactory();
});

test("runAllowedToolWithArguments dispatches cron.list via RPC and returns job list", async () => {
  const ws = new FakeWebSocket();
  rpcTesting.setWebSocketFactory(() => ws);

  const promise = runAllowedToolWithArguments("openclaw_cron_list", { limit: 5 }, TEST_CONFIG);

  ws.emitOpen();
  ws.emitMessage({ type: "event", event: "connect.challenge" });
  const connectFrame = parseFrame(ws.sent[0]!);
  ws.emitMessage({ type: "res", id: connectFrame.id, ok: true, payload: {} });
  const methodFrame = parseFrame(ws.sent[1]!);
  assert.equal(methodFrame.method, "cron.list");
  assert.deepEqual((methodFrame.params as Record<string, unknown>).limit, 5);
  ws.emitMessage({
    type: "res",
    id: methodFrame.id,
    ok: true,
    payload: { jobs: [], total: 0 }
  });

  const result = await promise;
  assert.ok(result.includes("jobs"));
  rpcTesting.resetWebSocketFactory();
});

test("runAllowedToolWithArguments throws InvalidParams McpError on cron validation failure", async () => {
  await assert.rejects(
    runAllowedToolWithArguments("openclaw_cron_add", { name: "" }, TEST_CONFIG),
    (error: unknown) =>
      error instanceof McpError &&
      error.code === ErrorCode.InvalidParams &&
      /validation mismatch/i.test(error.message)
  );
});

test("runAllowedToolWithArguments throws McpError with auth on cron RPC auth failure", async () => {
  const ws = new FakeWebSocket();
  rpcTesting.setWebSocketFactory(() => ws);

  const promise = runAllowedToolWithArguments("openclaw_cron_list", {}, TEST_CONFIG);

  ws.emitOpen();
  ws.emitMessage({ type: "event", event: "connect.challenge" });
  const connectFrame = parseFrame(ws.sent[0]!);
  ws.emitMessage({
    type: "res",
    id: connectFrame.id,
    ok: false,
    error: { code: "auth_failed", message: "unauthorized token" }
  });

  await assert.rejects(
    promise,
    (error: unknown) =>
      error instanceof McpError &&
      error.code === ErrorCode.InternalError &&
      /auth/i.test(error.message)
  );
  rpcTesting.resetWebSocketFactory();
});

test("runAllowedToolWithArguments throws McpError with capability on cron RPC not-supported response", async () => {
  const ws = new FakeWebSocket();
  rpcTesting.setWebSocketFactory(() => ws);

  const promise = runAllowedToolWithArguments("openclaw_cron_status", {}, TEST_CONFIG);

  ws.emitOpen();
  ws.emitMessage({ type: "event", event: "connect.challenge" });
  const connectFrame = parseFrame(ws.sent[0]!);
  ws.emitMessage({ type: "res", id: connectFrame.id, ok: true, payload: {} });
  const methodFrame = parseFrame(ws.sent[1]!);
  ws.emitMessage({
    type: "res",
    id: methodFrame.id,
    ok: false,
    error: { code: "method_not_found", message: "not supported" }
  });

  await assert.rejects(
    promise,
    (error: unknown) =>
      error instanceof McpError &&
      error.code === ErrorCode.InternalError &&
      /not supported.*capability/i.test(error.message)
  );
  rpcTesting.resetWebSocketFactory();
});

test("runAllowedToolWithArguments throws McpError with protocol on cron RPC generic failure", async () => {
  const ws = new FakeWebSocket();
  rpcTesting.setWebSocketFactory(() => ws);

  const promise = runAllowedToolWithArguments("openclaw_cron_remove", { id: "job-1" }, TEST_CONFIG);

  ws.emitOpen();
  ws.emitMessage({ type: "event", event: "connect.challenge" });
  const connectFrame = parseFrame(ws.sent[0]!);
  ws.emitMessage({ type: "res", id: connectFrame.id, ok: true, payload: {} });
  const methodFrame = parseFrame(ws.sent[1]!);
  assert.equal(methodFrame.method, "cron.remove");
  ws.emitMessage({
    type: "res",
    id: methodFrame.id,
    ok: false,
    error: { code: "not_found", message: "job not found" }
  });

  await assert.rejects(
    promise,
    (error: unknown) =>
      error instanceof McpError &&
      error.code === ErrorCode.InternalError
  );
  rpcTesting.resetWebSocketFactory();
});

test("runAllowedToolWithArguments passes correct params to cron.update RPC call", async () => {
  const ws = new FakeWebSocket();
  rpcTesting.setWebSocketFactory(() => ws);

  const promise = runAllowedToolWithArguments(
    "openclaw_cron_update",
    { id: "job-99", patch: { enabled: false } },
    TEST_CONFIG
  );

  ws.emitOpen();
  ws.emitMessage({ type: "event", event: "connect.challenge" });
  const connectFrame = parseFrame(ws.sent[0]!);
  ws.emitMessage({ type: "res", id: connectFrame.id, ok: true, payload: {} });
  const methodFrame = parseFrame(ws.sent[1]!);
  assert.equal(methodFrame.method, "cron.update");
  const params = methodFrame.params as Record<string, unknown>;
  assert.equal(params.id, "job-99");
  assert.deepEqual(params.patch, { enabled: false });

  ws.emitMessage({ type: "res", id: methodFrame.id, ok: true, payload: { ok: true } });
  await promise;
  rpcTesting.resetWebSocketFactory();
});

// ---------------------------------------------------------- helpers for per-tool RPC dispatch tests

// Drives a single-RPC-call tool through the full FakeWebSocket handshake.
// Returns { parsed, methodFrame } where parsed is the JSON-decoded result.
async function driveSimpleRpc(
  toolName: string,
  toolArgs: Record<string, unknown>,
  expectedMethod: string,
  responsePayload: unknown
): Promise<{ parsed: Record<string, unknown>; methodFrame: Record<string, unknown> }> {
  const ws = new FakeWebSocket();
  rpcTesting.setWebSocketFactory(() => ws);

  const promise = runAllowedToolWithArguments(toolName, toolArgs, TEST_CONFIG);

  ws.emitOpen();
  ws.emitMessage({ type: "event", event: "connect.challenge" });
  const connectFrame = parseFrame(ws.sent[0]!);
  ws.emitMessage({ type: "res", id: connectFrame.id, ok: true, payload: {} });
  const methodFrame = parseFrame(ws.sent[1]!);
  assert.equal(methodFrame.method, expectedMethod, `${toolName} should call ${expectedMethod}`);

  ws.emitMessage({ type: "res", id: methodFrame.id, ok: true, payload: responsePayload });

  const result = await promise;
  rpcTesting.resetWebSocketFactory();
  return { parsed: JSON.parse(result) as Record<string, unknown>, methodFrame };
}

// ---------------------------------------------------------- new readonly RPC tool dispatch tests

test("openclaw_health dispatches to health RPC with probe param", async () => {
  const { parsed, methodFrame } = await driveSimpleRpc(
    "openclaw_health", { verbose: true },
    "health",
    { ok: true, durationMs: 12, version: "1.0" }
  );
  const mp = methodFrame.params as Record<string, unknown>;
  assert.equal(mp.probe, true, "verbose=true should send probe=true");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.durationMs, 12);
});

test("openclaw_health dispatches to health RPC without probe when verbose is false", async () => {
  const { methodFrame } = await driveSimpleRpc(
    "openclaw_health", {},
    "health",
    { ok: true, durationMs: 5 }
  );
  const mp = methodFrame.params as Record<string, unknown>;
  assert.equal(mp.probe, false, "verbose omitted should send probe=false");
});

test("openclaw_logs dispatches to logs.tail RPC", async () => {
  const { methodFrame, parsed } = await driveSimpleRpc(
    "openclaw_logs", { limit: 50 },
    "logs.tail",
    { lines: ["line1", "line2"] }
  );
  const mp = methodFrame.params as Record<string, unknown>;
  assert.equal(mp.limit, 50);
  assert.ok(Array.isArray(parsed.lines));
});

test("openclaw_gateway_usage_cost dispatches to usage.cost with days param", async () => {
  const { methodFrame, parsed } = await driveSimpleRpc(
    "openclaw_gateway_usage_cost", { days: 7 },
    "usage.cost",
    { totalCost: 0.5, sessions: 10 }
  );
  const mp = methodFrame.params as Record<string, unknown>;
  assert.equal(mp.days, 7);
  assert.equal(parsed.totalCost, 0.5);
});

test("openclaw_gateway_usage_cost uses default 30 days when not specified", async () => {
  const { methodFrame } = await driveSimpleRpc(
    "openclaw_gateway_usage_cost", {},
    "usage.cost",
    { totalCost: 0 }
  );
  const mp = methodFrame.params as Record<string, unknown>;
  assert.equal(mp.days, 30);
});

test("openclaw_channels_status dispatches to channels.status with probe param", async () => {
  const { methodFrame } = await driveSimpleRpc(
    "openclaw_channels_status", { probe: true },
    "channels.status",
    { channels: [] }
  );
  const mp = methodFrame.params as Record<string, unknown>;
  assert.equal(mp.probe, true);
});

test("openclaw_channels_list dispatches to config.get and extracts channels", async () => {
  const { parsed } = await driveSimpleRpc(
    "openclaw_channels_list", {},
    "config.get",
    { parsed: { channels: { telegram: { botUsername: "mybot" } } } }
  );
  assert.equal(parsed.total, 1);
  assert.ok("telegram" in (parsed.channels as Record<string, unknown>));
});

test("openclaw_channels_logs dispatches to logs.tail and filters by channel", async () => {
  const { methodFrame, parsed } = await driveSimpleRpc(
    "openclaw_channels_logs", { channel: "telegram", lines: 5 },
    "logs.tail",
    { lines: [
      "2026-04-01 gateway/channels/telegram: msg1",
      "2026-04-01 gateway/channels/discord: msg2",
      "2026-04-01 gateway/channels/telegram: msg3"
    ]}
  );
  assert.ok((methodFrame.params as Record<string, unknown>).limit !== undefined);
  assert.equal(parsed.channel, "telegram");
  // Only telegram lines should be in the result
  const lines = parsed.lines as string[];
  assert.ok(lines.every((l) => l.includes("telegram")));
  assert.equal(lines.length, 2);
});

test("openclaw_models_status dispatches to models.authStatus", async () => {
  const { methodFrame, parsed } = await driveSimpleRpc(
    "openclaw_models_status", { probe: false },
    "models.authStatus",
    { providers: [{ name: "openai", status: "ok" }] }
  );
  const mp = methodFrame.params as Record<string, unknown>;
  assert.equal(mp.refresh, false);
  assert.ok(parsed.status !== undefined);
});

test("openclaw_models_status check=true adds check result", async () => {
  const { parsed } = await driveSimpleRpc(
    "openclaw_models_status", { check: true },
    "models.authStatus",
    { providers: [{ name: "openai", status: "ok" }, { name: "bad", status: "missing" }] }
  );
  const check = parsed.check as Record<string, unknown>;
  assert.equal(check.ok, false);
  assert.equal(check.failingProviders, 1);
});

test("openclaw_models_list dispatches to models.list", async () => {
  await driveSimpleRpc("openclaw_models_list", {}, "models.list", { models: ["gpt-5.4"] });
});

test("openclaw_models_aliases_list dispatches to config.get and returns aliases", async () => {
  const { parsed } = await driveSimpleRpc(
    "openclaw_models_aliases_list", {},
    "config.get",
    { parsed: { models: { aliases: { fast: "gpt-5-mini" }, fallbacks: {} } } }
  );
  assert.deepEqual(parsed, { fast: "gpt-5-mini" });
});

test("openclaw_models_fallbacks_list dispatches to config.get and returns fallbacks", async () => {
  const { parsed } = await driveSimpleRpc(
    "openclaw_models_fallbacks_list", {},
    "config.get",
    { parsed: { models: { fallbacks: ["gpt-5.4", "gpt-5-mini"] } } }
  );
  assert.deepEqual(parsed, ["gpt-5.4", "gpt-5-mini"]);
});

test("openclaw_config_get dispatches to config.get and extracts path value", async () => {
  const { methodFrame, parsed } = await driveSimpleRpc(
    "openclaw_config_get", { path: "server.port" },
    "config.get",
    { parsed: { server: { port: 18789 } }, valid: true }
  );
  assert.equal(methodFrame.method, "config.get");
  assert.equal(parsed.path, "server.port");
  assert.equal(parsed.exists, true);
  assert.equal(parsed.value, 18789);
});

test("openclaw_config_get returns exists=false for missing path", async () => {
  const { parsed } = await driveSimpleRpc(
    "openclaw_config_get", { path: "nonexistent.key" },
    "config.get",
    { parsed: { server: {} }, valid: true }
  );
  assert.equal(parsed.exists, false);
  assert.equal(parsed.value, null);
});

test("openclaw_config_file dispatches to config.get and returns path/exists", async () => {
  const { parsed } = await driveSimpleRpc(
    "openclaw_config_file", {},
    "config.get",
    { path: "/etc/openclaw/config.yml", exists: true }
  );
  assert.equal(parsed.path, "/etc/openclaw/config.yml");
  assert.equal(parsed.exists, true);
});

test("openclaw_config_validate dispatches to config.get and returns valid/issues/warnings", async () => {
  const { parsed } = await driveSimpleRpc(
    "openclaw_config_validate", {},
    "config.get",
    { valid: true, issues: [], warnings: ["deprecated field x"] }
  );
  assert.equal(parsed.valid, true);
  assert.deepEqual(parsed.issues, []);
  assert.deepEqual(parsed.warnings, ["deprecated field x"]);
});

test("openclaw_config_schema dispatches to config.schema", async () => {
  const { methodFrame } = await driveSimpleRpc(
    "openclaw_config_schema", {},
    "config.schema",
    { schema: { type: "object" } }
  );
  assert.equal(methodFrame.method, "config.schema");
});

test("openclaw_approvals_get target=local returns local-only note without RPC", async () => {
  // No WebSocket interaction expected for target=local (returns static note)
  const result = await runAllowedToolWithArguments("openclaw_approvals_get", { target: "local" }, TEST_CONFIG);
  const parsed = JSON.parse(result) as Record<string, unknown>;
  assert.equal(parsed.target, "local");
  assert.ok(typeof parsed.note === "string");
});

test("openclaw_approvals_get target=gateway dispatches to exec.approvals.get", async () => {
  const { methodFrame } = await driveSimpleRpc(
    "openclaw_approvals_get", { target: "gateway" },
    "exec.approvals.get",
    { policy: "strict" }
  );
  assert.equal(methodFrame.method, "exec.approvals.get");
});

test("openclaw_approvals_get target=node dispatches to exec.approvals.node.get with nodeId", async () => {
  const { methodFrame } = await driveSimpleRpc(
    "openclaw_approvals_get", { target: "node", node: "node-abc" },
    "exec.approvals.node.get",
    { nodeId: "node-abc", policy: "allow" }
  );
  assert.equal((methodFrame.params as Record<string, unknown>).nodeId, "node-abc");
});

test("openclaw_devices_list dispatches to device.pair.list and redacts tokens", async () => {
  const { methodFrame, parsed } = await driveSimpleRpc(
    "openclaw_devices_list", {},
    "device.pair.list",
    { paired: [{ deviceId: "d1", token: "secret-tok" }], pending: [] }
  );
  assert.equal(methodFrame.method, "device.pair.list");
  const paired = (parsed.paired as Record<string, unknown>[])[0];
  assert.equal(paired.token, "[REDACTED]");
});

test("openclaw_nodes_pending dispatches to node.pair.list and returns pending only", async () => {
  const { methodFrame, parsed } = await driveSimpleRpc(
    "openclaw_nodes_pending", {},
    "node.pair.list",
    { pending: [{ nodeId: "n1", requestedAt: 123 }], paired: [] }
  );
  assert.equal(methodFrame.method, "node.pair.list");
  assert.ok(Array.isArray(parsed.pending));
  assert.equal((parsed.pending as unknown[]).length, 1);
  // paired should not appear in nodes_pending response
  assert.ok(!("paired" in parsed));
});

test("openclaw_skills_check dispatches to skills.status and counts eligible", async () => {
  const { methodFrame, parsed } = await driveSimpleRpc(
    "openclaw_skills_check", {},
    "skills.status",
    { skills: [
      { skillKey: "weather", eligible: true },
      { skillKey: "calendar", eligible: false }
    ]}
  );
  assert.equal(methodFrame.method, "skills.status");
  assert.equal(parsed.ready, 1);
  assert.equal(parsed.total, 2);
});

test("openclaw_system_presence dispatches to system-presence", async () => {
  const { methodFrame, parsed } = await driveSimpleRpc(
    "openclaw_system_presence", {},
    "system-presence",
    [{ type: "gateway", id: "gw1" }]
  );
  assert.equal(methodFrame.method, "system-presence");
  assert.ok(Array.isArray(parsed) || typeof parsed === "object");
});

// ---------------------------------------------------------- scripted gateway

type ScriptedAnswer = { ok: true; payload: unknown } | { ok: false; error: { code: string; message: string } };

// Every RPC call opens its own connection; this gateway answers the connect and
// then each method frame with what `answer` returns, and records the frames.
async function withScriptedGateway(
  answer: (method: string, params: Record<string, unknown>) => ScriptedAnswer,
  run: (frames: Array<{ method: string; params: Record<string, unknown> }>) => Promise<void>,
  // a method named here answers after this many milliseconds of the (mocked) clock
  delays: Record<string, number> = {}
): Promise<void> {
  const frames: Array<{ method: string; params: Record<string, unknown> }> = [];
  class ScriptedWebSocket extends FakeWebSocket {
    override send(data: string): void {
      super.send(data);
      const frame = parseFrame(data);
      if (frame.method === "connect") {
        queueMicrotask(() => this.emitMessage({ type: "res", id: frame.id, ok: true, payload: {} }));
        return;
      }
      const params = (frame.params ?? {}) as Record<string, unknown>;
      frames.push({ method: String(frame.method), params });
      const reply = answer(String(frame.method), params);
      const delay = delays[String(frame.method)];
      if (delay === undefined) queueMicrotask(() => this.emitMessage({ type: "res", id: frame.id, ...reply }));
      else setTimeout(() => this.emitMessage({ type: "res", id: frame.id, ...reply }), delay);
    }
  }
  rpcTesting.setWebSocketFactory(() => {
    const ws = new ScriptedWebSocket();
    queueMicrotask(() => ws.emitMessage({ type: "event", event: "connect.challenge" }));
    return ws;
  });
  try {
    await run(frames);
  } finally {
    rpcTesting.resetWebSocketFactory();
  }
}

// ---------------------------------------------------------- parameters of the readonly tools

test("openclaw_models_status forwards agentId and refresh to models.authStatus", async () => {
  await withScriptedGateway(() => ({ ok: true, payload: { providers: [] } }), async (frames) => {
    await runAllowedToolWithArguments("openclaw_models_status", { agentId: "agent-7", probe: true }, TEST_CONFIG);
    await runAllowedToolWithArguments("openclaw_models_status", {}, TEST_CONFIG);
    assert.deepEqual(frames, [
      { method: "models.authStatus", params: { refresh: true, agentId: "agent-7" } },
      { method: "models.authStatus", params: { refresh: false } }
    ]);
  });
});

test("openclaw_models_status with probe and probeProvider calls models.probe with the mapped fields", async () => {
  const answer = { provider: "openai", status: "ok", latencyMs: 120, results: [{ label: "openai/gpt", status: "ok" }] };
  await withScriptedGateway((method) => ({ ok: true, payload: method === "models.probe" ? answer : { providers: [] } }), async (frames) => {
    const parsed = JSON.parse(
      await runAllowedToolWithArguments(
        "openclaw_models_status",
        { probe: true, probeProvider: "openai", probeTimeoutMs: 30000, agentId: "agent-7" },
        TEST_CONFIG
      )
    );
    assert.deepEqual(frames, [
      { method: "models.authStatus", params: { refresh: true, agentId: "agent-7" } },
      { method: "models.probe", params: { provider: "openai", timeoutMs: 30000, agentId: "agent-7" } }
    ]);
    assert.deepEqual(parsed.probe, { provider: "openai", probes: [answer] });
    assert.ok(parsed.status);
  });
});

test("openclaw_models_status probes one call per profile id and combines the answers", async () => {
  await withScriptedGateway(
    (method, params) => ({ ok: true, payload: method === "models.probe" ? { provider: "openai", status: params.profileId === "p2" ? "auth" : "ok", results: [] } : {} }),
    async (frames) => {
      const parsed = JSON.parse(
        await runAllowedToolWithArguments("openclaw_models_status", { probe: true, probeProvider: "openai", probeProfileIds: ["p1", "p2"] }, TEST_CONFIG)
      );
      assert.deepEqual(
        frames.filter((frame) => frame.method === "models.probe").map((frame) => frame.params),
        [
          { provider: "openai", profileId: "p1" },
          { provider: "openai", profileId: "p2" }
        ]
      );
      assert.deepEqual(parsed.probe.probes.map((entry: Record<string, unknown>) => [entry.profileId, entry.status]), [["p1", "ok"], ["p2", "auth"]]);
    }
  );
});

test("openclaw_models_status with an empty probeProfileIds list sends one provider-wide models.probe call", async () => {
  await withScriptedGateway((method) => ({ ok: true, payload: method === "models.probe" ? { provider: "openai", status: "ok", results: [] } : {} }), async (frames) => {
    const parsed = JSON.parse(
      await runAllowedToolWithArguments("openclaw_models_status", { probe: true, probeProvider: "openai", probeProfileIds: [] }, TEST_CONFIG)
    );
    assert.deepEqual(frames.filter((frame) => frame.method === "models.probe").map((frame) => frame.params), [{ provider: "openai" }]);
    assert.equal(parsed.probe.probes.length, 1);
    assert.equal("profileId" in parsed.probe.probes[0], false);
  });
});

test("modelsProbeDeadlineMs: ceil(targets / 2) batches of the clamped timeout of a target plus the margin", () => {
  assert.equal(modelsProbeDeadlineMs(undefined, {}), 25 * 20_000 + 10_000);
  assert.equal(modelsProbeDeadlineMs(30_000, {}), 25 * 30_000 + 10_000);
  assert.equal(modelsProbeDeadlineMs(1_000, {}), 25 * 5_000 + 10_000, "the gateway raises a timeout below 5000 ms");
  assert.equal(modelsProbeDeadlineMs(100_000, {}), 25 * 60_000 + 10_000, "the gateway lowers a timeout above 60000 ms");
  assert.equal(modelsProbeDeadlineMs(30_000, { OPENCLAW_MODELS_PROBE_MAX_TARGETS: "5", OPENCLAW_MODELS_PROBE_MARGIN_MS: "200" }), 3 * 30_000 + 200);
  // a large budget that still fits the longest timer of Node.js is valid; one beyond it is refused with the settings to lower
  assert.equal(modelsProbeDeadlineMs(100_000, { OPENCLAW_MODELS_PROBE_MAX_TARGETS: "70000" }), 35_000 * 60_000 + 10_000);
  for (const settings of [{ OPENCLAW_MODELS_PROBE_MAX_TARGETS: "80000" }, { OPENCLAW_MODELS_PROBE_MARGIN_MS: "2147483647" }, { OPENCLAW_MODELS_PROBE_MAX_TARGETS: "9007199254740991" }]) {
    assert.throws(
      () => modelsProbeDeadlineMs(100_000, settings),
      /is beyond the longest timer of 2147483647 ms; lower OPENCLAW_MODELS_PROBE_MAX_TARGETS \(\d+\) or OPENCLAW_MODELS_PROBE_MARGIN_MS \(\d+\)/,
      JSON.stringify(settings)
    );
  }
  assert.throws(() => modelsProbeDeadlineMs(undefined, { OPENCLAW_MODELS_PROBE_MAX_TARGETS: "0" }), /OPENCLAW_MODELS_PROBE_MAX_TARGETS must be a positive integer/);
  assert.throws(() => modelsProbeDeadlineMs(undefined, { OPENCLAW_MODELS_PROBE_MARGIN_MS: "x" }), /OPENCLAW_MODELS_PROBE_MARGIN_MS must be a positive integer/);
});

// six targets at two at a time are three batches of 30 s: the deadline of the call is 100 s, the one of a single target plus the margin was 40 s
async function settle(): Promise<void> {
  for (let turn = 0; turn < 30; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function probeWithDelay(answerAfterMs: number, tickMs: number): Promise<Promise<string>> {
  process.env.OPENCLAW_MODELS_PROBE_MAX_TARGETS = "6";
  let pending: Promise<string> | undefined;
  await withScriptedGateway(
    (method) => ({ ok: true, payload: method === "models.probe" ? { provider: "openai", status: "ok", results: [{ label: "a", status: "ok" }] } : {} }),
    async () => {
      pending = runAllowedToolWithArguments("openclaw_models_status", { probe: true, probeProvider: "openai", probeTimeoutMs: 30_000 }, TEST_CONFIG);
      pending.catch(() => undefined);
      await settle();
      mock.timers.tick(tickMs);
      await settle();
    },
    { "models.probe": answerAfterMs }
  );
  return pending as Promise<string>;
}

test("a multi-target models.probe answer after 90 s, beyond the old deadline of 40 s, is returned within the deadline of 100 s", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const parsed = JSON.parse(await probeWithDelay(90_000, 90_000));
    assert.equal(parsed.probe.probes[0].status, "ok");
  } finally {
    mock.timers.reset();
    delete process.env.OPENCLAW_MODELS_PROBE_MAX_TARGETS;
  }
});

test("a models.probe answer after 120 s, beyond the deadline of 100 s, ends with a message that names the deadline and its settings", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await assert.rejects(probeWithDelay(120_000, 101_000).then((pending) => pending), (error: unknown) => {
      assert.ok(error instanceof McpError);
      assert.match(error.message, /models\.probe did not answer within 100000 ms/);
      assert.match(error.message, /OPENCLAW_MODELS_PROBE_MAX_TARGETS and OPENCLAW_MODELS_PROBE_MARGIN_MS/);
      return true;
    });
  } finally {
    mock.timers.reset();
    delete process.env.OPENCLAW_MODELS_PROBE_MAX_TARGETS;
  }
});

test("openclaw_models_status with probe but without probeProvider only refreshes and says that a probe needs a provider", async () => {
  await withScriptedGateway(() => ({ ok: true, payload: { providers: [] } }), async (frames) => {
    const parsed = JSON.parse(await runAllowedToolWithArguments("openclaw_models_status", { probe: true }, TEST_CONFIG));
    assert.deepEqual(frames, [{ method: "models.authStatus", params: { refresh: true } }]);
    assert.match(parsed.probe.note, /needs probeProvider/);
  });
  await withScriptedGateway(() => ({ ok: true, payload: { providers: [] } }), async (frames) => {
    const parsed = JSON.parse(await runAllowedToolWithArguments("openclaw_models_status", {}, TEST_CONFIG));
    assert.deepEqual(frames, [{ method: "models.authStatus", params: { refresh: false } }]);
    assert.equal(parsed.probe, undefined);
  });
});

test("openclaw_models_status refuses the probe options that models.probe does not take", async () => {
  await withScriptedGateway(() => ({ ok: true, payload: {} }), async (frames) => {
    for (const probeOptions of [{ probeConcurrency: 2 }, { probeMaxTokens: 10 }]) {
      await assert.rejects(
        runAllowedToolWithArguments("openclaw_models_status", { probe: true, ...probeOptions }, TEST_CONFIG),
        (error: unknown) => error instanceof McpError && error.code === ErrorCode.InvalidParams && /is not supported/.test(error.message)
      );
    }
    assert.deepEqual(frames, [], "a refused call sends nothing to the gateway");
  });
});

test("openclaw_models_list forwards agentId to models.list", async () => {
  await withScriptedGateway(() => ({ ok: true, payload: { models: [] } }), async (frames) => {
    await runAllowedToolWithArguments("openclaw_models_list", { agentId: "agent-7" }, TEST_CONFIG);
    await runAllowedToolWithArguments("openclaw_models_list", {}, TEST_CONFIG);
    assert.deepEqual(frames, [
      { method: "models.list", params: { agentId: "agent-7" } },
      { method: "models.list", params: {} }
    ]);
  });
});

const LOG_LINES = [
  JSON.stringify({ "0": "connected", _meta: { logLevelName: "INFO", date: "2026-12-01T00:30:00.000Z", name: '{"subsystem":"gateway/channels/telegram"}' } }),
  JSON.stringify({ time: "2026-12-01T00:31:00.000Z", level: "warn", subsystem: "gateway", message: "slow" }),
  "not a json line"
];

async function withTimeZone(zone: string, run: () => Promise<void>): Promise<void> {
  const previous = process.env.TZ;
  process.env.TZ = zone;
  try {
    await run();
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
}

// `openclaw logs` without a terminal prints time, level, subsystem and message, the time in the local time zone
test("openclaw_logs prints the lines as the CLI does by default and with format default or plain, in local time", async () => {
  await withTimeZone("Europe/Zurich", async () => {
    await withScriptedGateway(() => ({ ok: true, payload: { file: "gateway.log", cursor: 3, lines: LOG_LINES } }), async () => {
      for (const args of [{}, { format: "default" }, { format: "plain" }, { localTime: true }]) {
        const parsed = JSON.parse(await runAllowedToolWithArguments("openclaw_logs", args, TEST_CONFIG));
        assert.deepEqual(parsed.lines, [
          "2026-12-01T01:30:00.000+01:00 info gateway/channels/telegram connected",
          "2026-12-01T01:31:00.000+01:00 warn gateway slow",
          "not a json line"
        ]);
        assert.equal(parsed.file, "gateway.log");
      }
    });
  });
});

test("openclaw_logs format json turns each line into a record and keeps a line that is no record as raw", async () => {
  await withScriptedGateway(() => ({ ok: true, payload: { file: "gateway.log", cursor: 3, lines: LOG_LINES } }), async () => {
    const parsed = JSON.parse(await runAllowedToolWithArguments("openclaw_logs", { format: "json" }, TEST_CONFIG));
    assert.equal(parsed.lines[0].type, "log");
    assert.equal(parsed.lines[0].level, "info");
    assert.equal(parsed.lines[0].subsystem, "gateway/channels/telegram");
    assert.equal(parsed.lines[0].message, "connected");
    assert.equal(parsed.lines[0].time, "2026-12-01T00:30:00.000Z");
    assert.deepEqual(parsed.lines[2], { type: "raw", raw: "not a json line" });
  });
});

test("openclaw_logs localTime false prints the time in UTC, as the CLI does with --utc", async () => {
  await withTimeZone("Europe/Zurich", async () => {
    await withScriptedGateway(() => ({ ok: true, payload: { lines: [LOG_LINES[1]] } }), async () => {
      const utc = JSON.parse(await runAllowedToolWithArguments("openclaw_logs", { localTime: false }, TEST_CONFIG));
      assert.deepEqual(utc.lines, ["2026-12-01T00:31:00.000Z warn gateway slow"]);
    });
  });
});

test("openclaw_logs refuses intervalMs because the polling interval belongs to the unsupported follow mode", async () => {
  await withScriptedGateway(() => ({ ok: true, payload: { lines: [] } }), async (frames) => {
    await assert.rejects(
      runAllowedToolWithArguments("openclaw_logs", { intervalMs: 500 }, TEST_CONFIG),
      (error: unknown) => error instanceof McpError && error.code === ErrorCode.InvalidParams && /intervalMs/.test(error.message)
    );
    assert.deepEqual(frames, []);
  });
});

// ---------------------------------------------------------- the output boundary

const SECRET_CONFIG = { baseUrl: "http://gateway.example.invalid/", token: "synthetic/gateway+token=9f3a1c" };
const ENCODED_SECRET = encodeURIComponent(SECRET_CONFIG.token);
const JOB_ID = "7d444840-9dc0-4b10-9a2f-5c5d2a1b0c11";
const RUN_ID = "0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0";
const SESSION_KEY = "agent:main:session:c0ffee-session";

function assertNoSecret(text: string): void {
  assert.equal(text.includes(SECRET_CONFIG.token), false, `the token stands in: ${text}`);
  assert.equal(text.includes(ENCODED_SECRET), false, `the encoded token stands in: ${text}`);
}

test("an HTTP error of the gateway that quotes the token reaches the caller without it", async () => {
  const body = { error: { code: "auth_failed", message: `rejected ${SECRET_CONFIG.token}, retry with ${ENCODED_SECRET}` } };
  await withFetch(async () => makeJsonResponse(401, body), async () => {
    await assert.rejects(runAllowedToolWithArguments("openclaw_gateway_status", {}, SECRET_CONFIG), (error: unknown) => {
      assert.ok(error instanceof McpError);
      assertNoSecret(error.message);
      assert.match(error.message, /401/);
      assert.match(error.message, /\[REDACTED\]/);
      return true;
    });
  });
});

test("an HTTP answer of the gateway that quotes the token reaches the caller without it", async () => {
  await withFetch(async () => makeResponse(200, `gateway says ${SECRET_CONFIG.token}`), async () => {
    const result = await runAllowedToolWithArguments("openclaw_gateway_status", {}, SECRET_CONFIG);
    assertNoSecret(result);
    assert.match(result, /gateway says \[REDACTED\]/);
  });
});

test("an RPC error of a readonly tool that quotes the token reaches the caller without it", async () => {
  await withScriptedGateway(() => ({ ok: false, error: { code: "boom", message: `failed for ${SECRET_CONFIG.token}` } }), async () => {
    await assert.rejects(runAllowedToolWithArguments("openclaw_health", {}, SECRET_CONFIG), (error: unknown) => {
      assert.ok(error instanceof McpError);
      assertNoSecret(error.message);
      assert.match(error.message, /Gateway (auth|RPC) failure for openclaw_health: boom: failed for \[REDACTED\]/);
      return true;
    });
  });
});

test("openclaw_gateway_probe keeps rpcError and configError free of the token", async () => {
  await withScriptedGateway(
    (method) => ({ ok: false, error: { code: "boom", message: `${method} failed for ${SECRET_CONFIG.token}` } }),
    async () => {
      const result = await runAllowedToolWithArguments("openclaw_gateway_probe", { deep: true }, SECRET_CONFIG);
      assertNoSecret(result);
      const parsed = JSON.parse(result);
      assert.equal(parsed.rpcOk, false);
      assert.match(parsed.rpcError, /health failed for \[REDACTED\]/);
      assert.match(parsed.configError, /config\.get failed for \[REDACTED\]/);
    }
  );
});

test("a Cron answer that carries the token is redacted and keeps the job, run and session ids", async () => {
  const job = {
    id: JOB_ID,
    name: `nightly ${SECRET_CONFIG.token}`,
    sessionKey: SESSION_KEY,
    payload: { kind: "systemEvent", text: `deploy with token=${SECRET_CONFIG.token} and ${ENCODED_SECRET}` },
    state: { lastRunId: RUN_ID }
  };
  await withScriptedGateway(() => ({ ok: true, payload: { jobs: [job], total: 1 } }), async () => {
    const result = await runAllowedToolWithArguments("openclaw_cron_list", {}, SECRET_CONFIG);
    assertNoSecret(result);
    const parsed = JSON.parse(result);
    assert.equal(parsed.jobs[0].id, JOB_ID);
    assert.equal(parsed.jobs[0].sessionKey, SESSION_KEY);
    assert.equal(parsed.jobs[0].state.lastRunId, RUN_ID);
    assert.match(parsed.jobs[0].name, /^nightly \[REDACTED\]$/);
  });
});

test("a Cron error that quotes the token reaches the caller without it", async () => {
  await withScriptedGateway(() => ({ ok: false, error: { code: "not_found", message: `job ${JOB_ID} unknown for ${SECRET_CONFIG.token}` } }), async () => {
    await assert.rejects(runAllowedToolWithArguments("openclaw_cron_remove", { id: JOB_ID }, SECRET_CONFIG), (error: unknown) => {
      assert.ok(error instanceof McpError);
      assertNoSecret(error.message);
      assert.ok(error.message.includes(JOB_ID), "the public job id stays");
      return true;
    });
  });
});

// tokens that the configuration accepts: a short one, and one with a quote and a backslash
const SHORT_CONFIG = { baseUrl: "http://gateway.example.invalid/", token: "Zq9" };
const ESCAPED_CONFIG = { baseUrl: "http://gateway.example.invalid/", token: 'tok"en\\Zq9x' };

test("a short token in an HTTP answer and in an HTTP error is redacted", async () => {
  await withFetch(async () => makeResponse(200, "gateway says Zq9 twice: Zq9"), async () => {
    const result = await runAllowedToolWithArguments("openclaw_gateway_status", {}, SHORT_CONFIG);
    assert.equal(result, "gateway says [REDACTED] twice: [REDACTED]");
  });
  await withFetch(async () => makeJsonResponse(500, { error: { message: "rejected Zq9" } }), async () => {
    await assert.rejects(runAllowedToolWithArguments("openclaw_gateway_status", {}, SHORT_CONFIG), (error: unknown) => {
      assert.ok(error instanceof McpError);
      assert.equal(error.message.includes("Zq9"), false, error.message);
      return true;
    });
  });
});

test("a token with a quote and a backslash is redacted in the JSON of a Cron answer and of the probe", async () => {
  const token = ESCAPED_CONFIG.token;
  const job = { id: JOB_ID, name: `job ${token}`, payload: { kind: "systemEvent", text: `say ${token}` }, nested: JSON.stringify({ text: token }) };
  await withScriptedGateway(() => ({ ok: true, payload: { jobs: [job] } }), async () => {
    const result = await runAllowedToolWithArguments("openclaw_cron_list", {}, ESCAPED_CONFIG);
    for (const form of [token, JSON.stringify(token).slice(1, -1), JSON.stringify(JSON.stringify(token).slice(1, -1)).slice(1, -1)]) {
      assert.equal(result.includes(form), false, `${form} stands in ${result}`);
    }
    assert.equal(JSON.parse(result).jobs[0].id, JOB_ID);
  });
  await withScriptedGateway((method) => ({ ok: false, error: { code: "boom", message: `${method} failed for ${token}` } }), async () => {
    const result = await runAllowedToolWithArguments("openclaw_gateway_probe", { deep: true }, ESCAPED_CONFIG);
    assert.equal(result.includes(token), false);
    assert.equal(result.includes(JSON.stringify(token).slice(1, -1)), false);
    assert.equal(JSON.parse(result).rpcOk, false);
  });
});

test("a short token in a Cron answer is redacted and the public ids stay", async () => {
  await withScriptedGateway(() => ({ ok: true, payload: { jobs: [{ id: JOB_ID, name: "nightly Zq9", sessionKey: SESSION_KEY }] } }), async () => {
    const parsed = JSON.parse(await runAllowedToolWithArguments("openclaw_cron_list", {}, SHORT_CONFIG));
    assert.equal(parsed.jobs[0].name, "nightly [REDACTED]");
    assert.equal(parsed.jobs[0].id, JOB_ID);
    assert.equal(parsed.jobs[0].sessionKey, SESSION_KEY);
  });
});

test("the sessions answer keeps public session ids", async () => {
  const body = { ok: true, result: { details: { count: 1, sessions: [{ sessionKey: SESSION_KEY, sessionId: RUN_ID, kind: "main" }] } } };
  await withFetch(async () => makeJsonResponse(200, body), async () => {
    const parsed = JSON.parse(await runAllowedToolWithArguments("openclaw_sessions_list", {}, SECRET_CONFIG));
    assert.equal(parsed.sessions[0].sessionKey, SESSION_KEY);
    assert.equal(parsed.sessions[0].sessionId, RUN_ID);
  });
});
