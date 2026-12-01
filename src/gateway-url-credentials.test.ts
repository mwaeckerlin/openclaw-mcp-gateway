import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { WebSocketServer } from "ws";
import { healthReport, runAllowedToolWithArguments } from "./server.js";

// A gateway address with user information, as a gateway behind a proxy with
// HTTP Basic authentication needs it: the WebSocket connection sends it as
// Basic authentication, the HTTP requests do not carry it in their address,
// and nothing that is shown repeats it. The values are synthetic.
const USER = "operator-user";
const PASSWORD = "synthetic-pass-4711";
const TOKEN = "gateway-token-for-the-test";

/** a gateway that answers the connect handshake and every method with ok; it records the authorization header of each upgrade */
async function withWebSocketGateway(run: (port: number, authorizations: Array<string | undefined>) => Promise<void>): Promise<void> {
  const authorizations: Array<string | undefined> = [];
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
  wss.on("connection", (socket, request: IncomingMessage) => {
    authorizations.push(request.headers.authorization);
    socket.send(JSON.stringify({ type: "event", event: "connect.challenge", payload: {} }));
    socket.on("message", (data) => {
      const frame = JSON.parse(data.toString("utf8")) as { id: string; method: string };
      socket.send(JSON.stringify({ type: "res", id: frame.id, ok: true, payload: frame.method === "connect" ? {} : { enabled: true, jobs: 0 } }));
    });
  });
  try {
    await run((wss.address() as AddressInfo).port, authorizations);
  } finally {
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }
}

test("the WebSocket connection sends the user information of the gateway address as Basic authentication", async () => {
  await withWebSocketGateway(async (port, authorizations) => {
    const config = { baseUrl: `http://${USER}:${PASSWORD}@127.0.0.1:${port}/`, token: TOKEN };
    const result = await runAllowedToolWithArguments("openclaw_cron_status", {}, config);
    assert.deepEqual(authorizations, [`Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString("base64")}`]);
    assert.deepEqual(JSON.parse(result), { enabled: true, jobs: 0 });
    assert.doesNotMatch(result, new RegExp(`${USER}|${PASSWORD}`));
  });
});

test("an error that repeats the Basic header the WebSocket connection sent is shown without it", async () => {
  await withWebSocketGateway(async (port, authorizations) => {
    const config = { baseUrl: `http://${USER}:${PASSWORD}@127.0.0.1:${port}/`, token: TOKEN };
    await runAllowedToolWithArguments("openclaw_cron_status", {}, config);
    const header = authorizations[0];
    assert.equal(header, `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString("base64")}`);
    const wire = String(header).slice("Basic ".length);
    const saved = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new TypeError(`proxy answered 407 to Authorization: ${header}; sent ${wire}; diagnostics: connection reset, retry in 5 s`);
    };
    try {
      await assert.rejects(runAllowedToolWithArguments("openclaw_gateway_status", {}, config), (error: Error) => {
        assert.equal(error.message.includes(wire), false, error.message);
        assert.match(error.message, /proxy answered 407 to Authorization: Basic \[REDACTED\]/);
        assert.match(error.message, /diagnostics: connection reset, retry in 5 s/);
        return true;
      });
    } finally {
      globalThis.fetch = saved;
    }
  });
});

test("a Basic header of another credential, and only that, is masked in a text", async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async () => new Response("seen Authorization: Basic dGVzdDp0ZXN0MTIz and Basic dGVzdDp0ZXN0MTIz; Basic authentication is on", { status: 200, headers: { "Content-Type": "text/plain" } });
  try {
    const result = await runAllowedToolWithArguments("openclaw_gateway_status", {}, { baseUrl: "http://gateway.example.invalid/", token: TOKEN });
    assert.equal(result, "seen Authorization: Basic [REDACTED] and Basic [REDACTED]; Basic authentication is on");
  } finally {
    globalThis.fetch = saved;
  }
});

test("an HTTP request goes to an address without user information and keeps the Bearer token", async () => {
  const asked: Array<{ url: string; authorization: string | null }> = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    asked.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization") });
    return new Response("ok", { status: 200, headers: { "Content-Type": "text/plain" } });
  };
  try {
    const config = { baseUrl: `http://${USER}:${PASSWORD}@gateway.example.invalid:18789/`, token: TOKEN };
    assert.equal(await runAllowedToolWithArguments("openclaw_gateway_status", {}, config), "ok");
    const report = await healthReport(config);
    assert.equal(report.gateway.url, "http://gateway.example.invalid:18789/");
    assert.deepEqual(asked, [
      { url: "http://gateway.example.invalid:18789/healthz", authorization: `Bearer ${TOKEN}` },
      { url: "http://gateway.example.invalid:18789/healthz", authorization: null }
    ]);
  } finally {
    globalThis.fetch = saved;
  }
});

test("an error that repeats the address with its user information is shown without it", async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError(`request to http://${USER}:${PASSWORD}@gateway.example.invalid:18789/healthz failed for user ${USER}`);
  };
  try {
    const config = { baseUrl: `http://${USER}:${PASSWORD}@gateway.example.invalid:18789/`, token: TOKEN };
    await assert.rejects(runAllowedToolWithArguments("openclaw_gateway_status", {}, config), (error: Error) => {
      assert.doesNotMatch(error.message, new RegExp(`${USER}|${PASSWORD}`));
      assert.match(error.message, /Gateway request failed/);
      return true;
    });
    const report = await healthReport(config);
    assert.doesNotMatch(JSON.stringify(report), new RegExp(`${USER}|${PASSWORD}`));
    assert.equal(report.gateway.reachable, false);
  } finally {
    globalThis.fetch = saved;
  }
});
