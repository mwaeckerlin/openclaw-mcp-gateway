import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

// The real server process, started through its entry point as the image
// starts it: what it prints, what it answers and what it reports about itself.

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TOKEN = "process-test-token-8c41d9";
// a start or a refusal takes seconds on a loaded machine; a server that neither listens nor ends within this time fails the test
const START_TIMEOUT_MS = 30_000;

async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

interface RunningServer {
  child: ChildProcess;
  output: () => string;
  ended: Promise<number | null>;
  stop: () => Promise<void>;
}

function startServer(env: Record<string, string>, deviceDirectory: string): RunningServer {
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: ROOT,
    env: { ...process.env, OPENCLAW_GATEWAY_TOKEN: TOKEN, OPENCLAW_DEVICE_FILE: join(deviceDirectory, "device.json"), ...env },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  child.stdout?.on("data", (chunk) => { output += chunk; });
  child.stderr?.on("data", (chunk) => { output += chunk; });
  const ended = new Promise<number | null>((resolve) => child.once("close", (status) => resolve(status)));
  return {
    child,
    output: () => output,
    ended,
    // the server owns this child alone, and it keeps no state that a clean end would save
    stop: async () => {
      child.kill();
      await ended;
    }
  };
}

async function waitUntil(condition: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`${description} within ${START_TIMEOUT_MS}ms`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function withServer(
  env: Record<string, string>,
  run: (server: RunningServer, port: number) => Promise<void>
): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "server-process-"));
  const port = await freePort();
  const server = startServer({ OPENCLAW_MCP_HOST: "127.0.0.1", OPENCLAW_MCP_PORT: String(port), ...env }, directory);
  try {
    await run(server, port);
  } finally {
    await server.stop();
    rmSync(directory, { recursive: true, force: true });
  }
}

/** the exit status of a server that should refuse the start, or "still running" when it started instead */
async function refusedStart(server: RunningServer): Promise<number | null | "still running"> {
  return await Promise.race([
    server.ended,
    new Promise<"still running">((resolve) => setTimeout(() => resolve("still running"), 15_000))
  ]);
}

test("the MCP server reports the version of package.json", async () => {
  const expected = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }).version;
  await withServer({ OPENCLAW_GATEWAY_URL: "http://127.0.0.1:9/" }, async (server, port) => {
    await waitUntil(() => server.output().includes("listening on"), "the server did not listen");
    const client = new Client({ name: "version-test", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/`)));
    try {
      assert.deepEqual(client.getServerVersion(), { name: "openclaw-mcp-gateway", version: expected });
    } finally {
      await client.close();
    }
  });
});

test("the health answer and the log name the gateway without its query data", async () => {
  await withServer({ OPENCLAW_GATEWAY_URL: "http://127.0.0.1:9/prefix/?key=query-secret#fragment-secret" }, async (server, port) => {
    await waitUntil(() => server.output().includes("listening on"), "the server did not listen");
    const response = await fetch(`http://127.0.0.1:${port}/healthz`);
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(text).gateway.url, "http://127.0.0.1:9/prefix/");
    await waitUntil(() => /gateway http:\/\/127\.0\.0\.1:9\/prefix\/ not reachable/.test(server.output()), "the log did not name the unreachable gateway");
    for (const shown of [text, server.output()]) {
      assert.doesNotMatch(shown, /query-secret|fragment-secret|key=/);
    }
  });
});

test("a gateway URL with user information starts the server, and neither the log nor the health answer shows it", async () => {
  await withServer({ OPENCLAW_GATEWAY_URL: "http://operator:secret-pw@127.0.0.1:9/" }, async (server, port) => {
    await waitUntil(() => server.output().includes("listening on"), "the server did not listen");
    const response = await fetch(`http://127.0.0.1:${port}/healthz`);
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(text).gateway.url, "http://127.0.0.1:9/");
    await waitUntil(() => /gateway http:\/\/127\.0\.0\.1:9\/ not reachable/.test(server.output()), "the log did not name the unreachable gateway");
    for (const shown of [text, server.output()]) {
      assert.doesNotMatch(shown, /operator|secret-pw/);
    }
  });
});

test("a gateway URL that does not parse stops the start and the output does not repeat it", async () => {
  await withServer({ OPENCLAW_GATEWAY_URL: "http://operator:secret-pw@[bad/path?key=query-secret" }, async (server) => {
    const status = await refusedStart(server);
    const output = server.output();
    assert.doesNotMatch(output, /operator|secret-pw|query-secret|bad\/path/);
    assert.notEqual(status, "still running", `the server started: ${output}`);
    assert.match(output, /OPENCLAW_GATEWAY_URL must be an http or https address/);
  });
});
