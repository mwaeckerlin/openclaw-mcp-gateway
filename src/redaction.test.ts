import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test, { beforeEach } from "node:test";
import { __testing as redactionTesting } from "./readonly-rpc-tools.js";
import { runAllowedToolWithArguments } from "./server.js";
import { __testing as rpcTesting } from "./gateway-rpc.js";

// Short tokens and tokens with JSON syntax characters, through the real dispatch.
// Each case registers only its own token, and checks the structure and the
// public ids, which stay whatever the token is, and that no string value keeps it.
beforeEach(() => redactionTesting.resetSecrets());

const JOB_ID = "7d444840-9dc0-4b10-9a2f-5c5d2a1b0c11";
const RUN_ID = "0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0";
const SESSION_KEY = "agent:main:session:c0ffee-session";
const TOKENS = ['"', "e", "Zq9", 'tok"en\\Zq9x'];

class FakeWebSocket extends EventEmitter {
  public readyState = 1;
  constructor(private readonly answer: (method: string) => Record<string, unknown>) {
    super();
  }
  send(data: string): void {
    const frame = JSON.parse(data) as Record<string, unknown>;
    const reply = frame.method === "connect" ? { ok: true, payload: {} } : this.answer(String(frame.method));
    queueMicrotask(() => this.emit("message", Buffer.from(JSON.stringify({ type: "res", id: frame.id, ...reply }), "utf8")));
  }
  close(): void {
    this.readyState = 3;
  }
}

async function withGateway(answer: (method: string) => Record<string, unknown>, run: () => Promise<void>): Promise<void> {
  rpcTesting.setWebSocketFactory(() => {
    const ws = new FakeWebSocket(answer);
    queueMicrotask(() => ws.emit("message", Buffer.from(JSON.stringify({ type: "event", event: "connect.challenge" }), "utf8")));
    return ws;
  });
  try {
    await run();
  } finally {
    rpcTesting.resetWebSocketFactory();
  }
}

function stringValues(value: unknown, key?: string): string[] {
  if (typeof value === "string") return key !== undefined && /^(?:id|sessionKey|[A-Za-z]*Id)$/.test(key) ? [] : [value];
  if (Array.isArray(value)) return value.flatMap((entry) => stringValues(entry, key));
  if (typeof value === "object" && value !== null) return Object.entries(value).flatMap(([name, child]) => stringValues(child, name));
  return [];
}

for (const token of TOKENS) {
  const config = { baseUrl: "http://gateway.example.invalid/", token };
  const label = JSON.stringify(token);

  test(`token ${label}: a Cron answer keeps its keys, structure and public ids and loses the token`, async () => {
    const job = {
      id: JOB_ID,
      name: `name ${token} end`,
      sessionKey: SESSION_KEY,
      payload: { kind: "systemEvent", text: `say ${token}` },
      state: { lastRunId: RUN_ID }
    };
    await withGateway(() => ({ ok: true, payload: { jobs: [job], total: 1 } }), async () => {
      const result = await runAllowedToolWithArguments("openclaw_cron_list", {}, config);
      const parsed = JSON.parse(result);
      assert.deepEqual(Object.keys(parsed), ["jobs", "total"]);
      assert.deepEqual(Object.keys(parsed.jobs[0]), ["id", "name", "sessionKey", "payload", "state"]);
      assert.deepEqual(Object.keys(parsed.jobs[0].payload), ["kind", "text"]);
      assert.equal(parsed.jobs[0].id, JOB_ID);
      assert.equal(parsed.jobs[0].sessionKey, SESSION_KEY);
      assert.equal(parsed.jobs[0].state.lastRunId, RUN_ID);
      assert.equal(parsed.total, 1);
      for (const value of stringValues(parsed)) assert.equal(value.includes(token), false, `${value} holds the token`);
      assert.match(parsed.jobs[0].name, /\[REDACTED\]/);
    });
  });

  test(`token ${label}: a sessions answer over HTTP keeps its keys and public ids`, async () => {
    const body = { ok: true, result: { details: { count: 1, sessions: [{ sessionKey: SESSION_KEY, sessionId: RUN_ID, kind: "main" }] } } };
    const saved = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    try {
      const parsed = JSON.parse(await runAllowedToolWithArguments("openclaw_sessions_list", {}, config));
      assert.deepEqual(Object.keys(parsed), ["total", "offset", "limit", "returned", "sessions"]);
      assert.equal(parsed.sessions[0].sessionKey, SESSION_KEY);
      assert.equal(parsed.sessions[0].sessionId, RUN_ID);
    } finally {
      globalThis.fetch = saved;
    }
  });

  test(`token ${label}: the probe keeps rpcOk, rpcError and configError as keys and loses the token in their values`, async () => {
    await withGateway((method) => ({ ok: false, error: { code: "boom", message: `${method} failed for ${token}` } }), async () => {
      const parsed = JSON.parse(await runAllowedToolWithArguments("openclaw_gateway_probe", { deep: true }, config));
      assert.deepEqual(Object.keys(parsed), ["timeoutMs", "noProbe", "rpcOk", "rpcError", "configError"]);
      assert.equal(parsed.rpcOk, false);
      for (const value of stringValues(parsed)) assert.equal(value.includes(token), false, `${value} holds the token`);
    });
  });
}

test("token \"e\": a readonly tool keeps the ids with an e in them and still masks a sensitive field", async () => {
  const config = { baseUrl: "http://gateway.example.invalid/", token: "e" };
  const pending = { nodeId: "node-e-17", deviceId: "device-e-9", runId: RUN_ID, requestedAt: 5, token: "pairing-secret-value", note: "needs approval" };
  await withGateway(() => ({ ok: true, payload: { pending: [pending], paired: [] } }), async () => {
    const parsed = JSON.parse(await runAllowedToolWithArguments("openclaw_nodes_pending", {}, config));
    assert.deepEqual(Object.keys(parsed.pending[0]), ["nodeId", "deviceId", "runId", "requestedAt", "token", "note"]);
    assert.equal(parsed.pending[0].nodeId, "node-e-17");
    assert.equal(parsed.pending[0].deviceId, "device-e-9");
    assert.equal(parsed.pending[0].runId, RUN_ID);
    assert.equal(parsed.pending[0].token, "[REDACTED]");
    assert.equal(parsed.pending[0].note.includes("e"), false, parsed.pending[0].note);
  });
  await withGateway(() => ({ ok: true, payload: { paired: [{ deviceId: "device-e-9", token: "device-token-value" }], pending: [] } }), async () => {
    const parsed = JSON.parse(await runAllowedToolWithArguments("openclaw_devices_list", {}, config));
    assert.equal(parsed.paired[0].deviceId, "device-e-9");
    assert.equal(parsed.paired[0].token, "[REDACTED]");
  });
});

test("a Cron answer hides credentials under credential field names, nested, and keeps public ids, counters and every entry", async () => {
  const config = { baseUrl: "http://gateway.example.invalid/", token: "gateway-token-unrelated-to-the-fields" };
  const job = (index: number) => ({
    id: `${JOB_ID.slice(0, -2)}${String(index % 100).padStart(2, "0")}`,
    sessionKey: SESSION_KEY,
    sessionId: RUN_ID,
    delivery: {
      mode: "webhook",
      to: "https://hooks.example.invalid/in",
      password: "foreign-pass-9",
      headers: { apiKey: "unpatterned-key-1", access_token: "opaque-access-2", Authorization: "opaque-auth-3" },
      nested: { client_secret: "opaque-client-4", secrets: ["opaque-5", "opaque-6"], refreshToken: "opaque-refresh-7" }
    },
    usage: { inputTokens: 11, outputTokens: 22, totalTokens: 33, cacheReadTokens: 4, requestCount: 5 },
    state: { lastRunId: RUN_ID, lastStatus: "ok" }
  });
  const jobs = Array.from({ length: 400 }, (_, index) => job(index));
  await withGateway(() => ({ ok: true, payload: { jobs, total: 400 } }), async () => {
    const result = await runAllowedToolWithArguments("openclaw_cron_list", {}, config);
    for (const secret of ["foreign-pass-9", "unpatterned-key-1", "opaque-access-2", "opaque-auth-3", "opaque-client-4", "opaque-5", "opaque-6", "opaque-refresh-7"]) {
      assert.equal(result.includes(secret), false, `${secret} stands in the answer`);
    }
    const parsed = JSON.parse(result);
    assert.equal(parsed.jobs.length, 400, "no entry is dropped");
    assert.equal(parsed.total, 400);
    const first = parsed.jobs[0];
    assert.deepEqual(Object.keys(first), ["id", "sessionKey", "sessionId", "delivery", "usage", "state"]);
    assert.deepEqual(Object.keys(first.delivery), ["mode", "to", "password", "headers", "nested"]);
    assert.equal(first.delivery.password, "[REDACTED]");
    assert.deepEqual(first.delivery.headers, { apiKey: "[REDACTED]", access_token: "[REDACTED]", Authorization: "[REDACTED]" });
    assert.deepEqual(first.delivery.nested, { client_secret: "[REDACTED]", secrets: "[REDACTED]", refreshToken: "[REDACTED]" });
    assert.equal(first.delivery.mode, "webhook");
    assert.equal(first.delivery.to, "https://hooks.example.invalid/in");
    assert.equal(first.sessionKey, SESSION_KEY);
    assert.equal(first.sessionId, RUN_ID);
    assert.equal(first.state.lastRunId, RUN_ID);
    assert.deepEqual(first.usage, { inputTokens: 11, outputTokens: 22, totalTokens: 33, cacheReadTokens: 4, requestCount: 5 });
  });
});

test("a credential field is masked whole, whatever its type, and counters and ids outside it stay", async () => {
  const config = { baseUrl: "http://gateway.example.invalid/", token: "gateway-token-unrelated-to-the-fields" };
  const payload = {
    jobs: [
      {
        id: JOB_ID,
        password: 12345678,
        pin: 4711,
        apiKey: true,
        credentials: { id: "unpatterned-private-value", sessionKey: SESSION_KEY, n: 5 },
        authorization: ["unpatterned-bearer-like-1", { nested: "unpatterned-2" }],
        secret: null,
        usage: { inputTokens: 11, outputTokens: 22, totalTokens: 33 },
        sessionKey: SESSION_KEY
      }
    ],
    total: 1
  };
  await withGateway(() => ({ ok: true, payload }), async () => {
    const result = await runAllowedToolWithArguments("openclaw_cron_list", {}, config);
    for (const hidden of ["12345678", "unpatterned-private-value", "unpatterned-bearer-like-1", "unpatterned-2"]) assert.equal(result.includes(hidden), false, hidden);
    const job = JSON.parse(result).jobs[0];
    assert.deepEqual(Object.keys(job), ["id", "password", "pin", "apiKey", "credentials", "authorization", "secret", "usage", "sessionKey"]);
    assert.equal(job.password, "[REDACTED]");
    assert.equal(job.apiKey, "[REDACTED]");
    assert.equal(job.credentials, "[REDACTED]");
    assert.equal(job.authorization, "[REDACTED]");
    assert.equal(job.secret, null);
    assert.equal(job.pin, 4711, "a field that is no credential name keeps its value");
    assert.deepEqual(job.usage, { inputTokens: 11, outputTokens: 22, totalTokens: 33 });
    assert.equal(job.id, JOB_ID);
    assert.equal(job.sessionKey, SESSION_KEY);
  });
});

test("an HTTP session status keeps its ids and its numeric token counters", async () => {
  const config = { baseUrl: "http://gateway.example.invalid/", token: "gateway-token-unrelated-to-the-fields" };
  const body = {
    ok: true,
    result: {
      details: {
        sessionKey: SESSION_KEY,
        sessionId: RUN_ID,
        status: "active",
        usage: { inputTokens: 11, outputTokens: 22, totalTokens: 33, cacheReadTokens: 4, cacheWriteTokens: 5, requestCount: 6 },
        task: { runId: RUN_ID, status: "running" }
      }
    }
  };
  const saved = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  try {
    const parsed = JSON.parse(await runAllowedToolWithArguments("openclaw_session_status", { sessionKey: SESSION_KEY }, config));
    assert.equal(parsed.sessionKey, SESSION_KEY);
    assert.equal(parsed.sessionId, RUN_ID);
    assert.deepEqual(parsed.usage, { inputTokens: 11, outputTokens: 22, totalTokens: 33, cacheReadTokens: 4, cacheWriteTokens: 5, requestCount: 6 });
    assert.equal(parsed.task.runId, RUN_ID);
  } finally {
    globalThis.fetch = saved;
  }
});

test("a text that is no JSON object is redacted as text", async () => {
  const config = { baseUrl: "http://gateway.example.invalid/", token: "plain-text-token-1" };
  const saved = globalThis.fetch;
  globalThis.fetch = async () => new Response("says plain-text-token-1", { status: 200, headers: { "Content-Type": "text/plain" } });
  try {
    assert.equal(await runAllowedToolWithArguments("openclaw_gateway_status", {}, config), "says [REDACTED]");
  } finally {
    globalThis.fetch = saved;
  }
});
