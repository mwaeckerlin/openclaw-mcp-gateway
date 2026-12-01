import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { effectiveListenAddress, healthUrl } from "./listen-address.js";

test("effectiveListenAddress: the defaults are every address on port 4000", () => {
  assert.deepEqual(effectiveListenAddress({}), { host: "0.0.0.0", port: 4000 });
});

test("effectiveListenAddress: padded values are trimmed and blank values are unset", () => {
  assert.deepEqual(effectiveListenAddress({ OPENCLAW_MCP_HOST: " ::1 ", OPENCLAW_MCP_PORT: " 4100 " }), { host: "::1", port: 4100 });
  assert.deepEqual(effectiveListenAddress({ OPENCLAW_MCP_HOST: "   ", OPENCLAW_MCP_PORT: "   " }), { host: "0.0.0.0", port: 4000 });
});

test("effectiveListenAddress: a port outside 1 to 65535 stops the start", () => {
  for (const port of ["0", "70000", "x"]) {
    assert.throws(() => effectiveListenAddress({ OPENCLAW_MCP_PORT: port }), /OPENCLAW_MCP_PORT must be an integer between 1 and 65535/);
  }
});

test("healthUrl: the defaults ask the loopback address on port 4000", () => {
  assert.equal(healthUrl({}), "http://127.0.0.1:4000/healthz");
  assert.equal(healthUrl({ OPENCLAW_MCP_HOST: "0.0.0.0", OPENCLAW_MCP_PORT: "4000" }), "http://127.0.0.1:4000/healthz");
});

test("healthUrl: another port, padded or blank values, are read as the server reads them", () => {
  assert.equal(healthUrl({ OPENCLAW_MCP_PORT: " 4100 " }), "http://127.0.0.1:4100/healthz");
  assert.equal(healthUrl({ OPENCLAW_MCP_PORT: "   " }), "http://127.0.0.1:4000/healthz");
  assert.equal(healthUrl({ OPENCLAW_MCP_HOST: "   " }), "http://127.0.0.1:4000/healthz");
});

test("healthUrl: an IPv6 host stands in brackets and the IPv6 wildcard asks the IPv6 loopback", () => {
  assert.equal(healthUrl({ OPENCLAW_MCP_HOST: " ::1 ", OPENCLAW_MCP_PORT: " 4200" }), "http://[::1]:4200/healthz");
  assert.equal(healthUrl({ OPENCLAW_MCP_HOST: "::" }), "http://[::1]:4000/healthz");
  assert.equal(healthUrl({ OPENCLAW_MCP_HOST: "[::1]" }), "http://[::1]:4000/healthz");
  assert.equal(healthUrl({ OPENCLAW_MCP_HOST: "mcp.example.org" }), "http://mcp.example.org:4000/healthz");
});

test("healthUrl: a port the server refuses is refused", () => {
  assert.throws(() => healthUrl({ OPENCLAW_MCP_PORT: "70000" }), /OPENCLAW_MCP_PORT must be an integer between 1 and 65535/);
});

test("the HEALTHCHECK of the image runs the check that shares the address rule and names no address", () => {
  const dockerfile = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
  assert.match(dockerfile, /HEALTHCHECK[^\n]*\\\n\s*CMD \["\/usr\/bin\/node", "\/app\/dist\/healthcheck\.js"\]/);
  assert.doesNotMatch(dockerfile, /127\.0\.0\.1|localhost|4000\/healthz/);
});
