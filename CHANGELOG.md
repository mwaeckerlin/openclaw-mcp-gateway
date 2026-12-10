- 2026-12-10 **1.1.9**
    - The end-to-end stack gives the OpenClaw gateway a model: the service `model-stub` answers in the place of LiteLLM (`LITELLM_BASE_URL`, `OPENCLAW_PRIMARY_MODEL=litellm/stub-model`). The current OpenClaw release ends a Cron run without a configured model with «No model is configured», so the Cron test of the scheduled pipeline failed.
    - The end-to-end run checks the volumes and networks of its stack the way it checks its containers: a volume or network without the run's owner label, or one that cannot be listed, keeps the stack, and the message names the resource. The networks of the test stack carry the owner label.
    - An image check ended by INT or TERM removes its private tag before it exits, with the status of the signal; a second signal during the removal does not cut it short.
    - `ws` 8.23.2 replaces 8.21.3, which carries the high advisory GHSA-37g9-w4hg-h9qr (memory exhaustion through unbounded automatic pong answers); `ws` requires at least 8.23.2. `cross-spawn` 7.1.2 replaces 7.0.6 (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f). `npm audit` reports no vulnerability.

- 2026-12-01 **1.1.8**
    - Image checks read the correct local package version when invoked through a relative or absolute script path.

- 2026-12-01 **1.1.7**
    - Runtime and development dependencies are updated within their supported version ranges to resolve the reported security advisories.
    - The health probe shares the server's effective host/port settings, and the MCP server reports its package version.
    - Success and error responses share credential filtering that preserves JSON structure, public identifiers and usage counters. Short/escaped tokens, credential-valued fields and Basic authentication are covered.
    - WebSocket Basic authentication from the Gateway URL remains supported; displayed URLs and invalid-address diagnostics omit credentials.
    - Model status supports native provider/profile probes and agent selection with bounded deadlines. Logs apply their documented format and time options; unsupported overrides are refused explicitly.
    - E2E projects, images and pairing files belong to their invocation, with ownership checks and cleanup failure propagation. Image contracts check private builds and remove only containers they created.
    - End-to-end assertions verify direct-network isolation and the completed outcome of the triggered Cron run.
    - The README separates tool usage, client setup, administration and internals, and explains that running a scheduled job starts a real execution.

- 2026-11-30 **1.1.6**
    - `BIND_ADDRESS` limits the port that the sample stack publishes to one address of the host, `127.0.0.1` for the local machine alone; without it the port stays on every address, IPv4 and IPv6, as before
    - The architecture of the server is documented in `ARCHITECTURE.md`, with diagrams

- 2026-10-18 **1.1.5**
    - The container turns healthy in Docker Swarm: the image's health check needed a shell, which the image does not carry, so the task stayed in «Starting»; it now runs without one
    - `/healthz` says whether the OpenClaw gateway behind the bridge answers: `ready`, or `waiting for gateway` with the reason, such as `not reachable: ECONNREFUSED`; the health check shows that answer, and a bridge that does not answer at all is unhealthy
    - The log names the start, the gateway address and every change of the gateway's reachability

- 2026-10-15 **1.1.4**
    - The gateway token is read from the Docker secret `openclaw_gateway_token` again: the server looked for it at `/run/secret/openclaw_gateway_token`, while Docker mounts secrets under `/run/secrets/`, so in Docker Swarm it found no token and stopped at the start; a secret mounted at `/run/secret/openclaw_gateway_token`, as the README described before, is still read
    - The start error without a token names the Docker secret path beside the variables
    - The development commands in the README can be copied as they stand, without a `$ ` prompt

- 2026-09-28 **1.1.3**
    - Tokens are also removed from free text such as gateway log lines: a Telegram bot token, Slack, GitHub, Discord, Google and Notion tokens, API keys, JWTs, private keys, passwords in URLs and the bridge's own gateway token no longer reach the sandbox; before, only bearer strings and `sk-` keys were removed there

- 2026-09-26 **1.1.2**
    - Works with OpenClaw Gateways before 2026.9 as well: the gateway offers protocols 3 to 4, and each Gateway picks the one it speaks

- 2026-09-26 **1.1.1**
    - Works with OpenClaw 2026.9: the gateway connects with protocol 4, which OpenClaw now requires; before, every tool except the HTTP ones failed with «protocol mismatch»
    - The image is published for amd64 and arm64 under one tag, built, tested and published automatically on every change and every week
    - Every tool is tested end to end against a local OpenClaw Gateway, and a tool the gateway does not answer fails the test
    - The README explains the `403 proxy_attribution_required` answer of OpenClaw 2026.9 when the gateway trusts the network of the MCP gateway as a proxy, and how to configure `trustedProxies`
    - The test environment's device pairing no longer enters the image build
    - The package is named `@mwaeckerlin/openclaw-mcp-gateway`, and the npm scripts follow the family: `npm run build` builds the image, `npm run build:ts` compiles TypeScript
    - Image build no longer emits warnings (modernized instruction format)
    - The image build keeps the downloaded npm packages between builds and fetches only what is new

- 2026-07-16 **1.1.0**
    - The shipped image is verified to contain no shell, busybox or perl
