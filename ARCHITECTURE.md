# Architecture of mwaeckerlin/openclaw-mcp-gateway

| Entry | Value |
| --- | --- |
| Reader | Administrators who run the server, developers who change it |
| Subject | The MCP server `mwaeckerlin/openclaw-mcp-gateway`, its image and its test stack |
| Basis | [FEATURES.md](FEATURES.md), [TESTS.md](TESTS.md), [README.md](README.md), `Dockerfile`, `src/`, `test/` |
| Date | 2026-12-01 |

Every external product is named by its function and mapped to its supplier in section 12.2.

## 1. Introduction and Goals

### 1.1 Requirements Overview

The server gives an agent in a sandbox a fixed set of tools for the [agent gateway](#agent-gateway) over [MCP](#mcp), while the gateway token and the device identity stay on the server. The user story:

1. The administrator hands the gateway token to the server as the Docker secret `openclaw_gateway_token` and registers the public key of the device identity in the agent gateway (F1, F13).
2. The agent lists the tools with `tools/list`; the tools `DISABLE_TOOLS` names are missing (F12).
3. It calls a tool; the server checks its arguments and calls the documented HTTP or WebSocket operations for that tool (F2 to F9).
4. The common response boundary filters registered credentials and recognised secret fields/patterns (F10); a failure comes back as its own MCP error (F11).

![openclaw-mcp-gateway user story](openclaw-mcp-gateway-user-story.svg)

<details>
<summary>PlantUML source</summary>

```plantuml
@startuml openclaw-mcp-gateway-user-story
hide empty description
state "Server started" as started
state "Waiting for gateway" as waiting
state "Tools listed" as listed
state "Call validated" as validated
state "Answer redacted" as answer
state "Refused" as refused
[*] --> started : gateway token and device identity
started --> waiting : gateway not reachable
waiting --> started : gateway answers /healthz
started --> listed : tools/list
listed --> validated : tool call, arguments checked
validated --> answer : HTTP or WebSocket RPC
validated --> refused : disabled tool, invalid argument,\nsensitive path
answer --> [*]
refused --> [*]
@enduml
```

</details>

### 1.2 Quality Goals

| # | Goal | Measured by |
| --- | --- | --- |
| 1 | Gateway credentials are configured on the bridge | the end-to-end client receives no Gateway token and cannot reach the agent gateway directly (F1) |
| 2 | Only operations bound to a tool run | each tool has defined gateway operations; there is no generic passthrough (F2 to F9) |
| 3 | Registered credentials are masked in responses | the common boundary filters success and error output, with explicit public-identifier and usage-counter rules (F10) |
| 4 | The container stays up while the gateway starts | `/healthz` answers `waiting for gateway`, and only a bridge that does not answer is unhealthy (F17) |

### 1.3 Stakeholders

| Who | Expects |
| --- | --- |
| Administrator | one token on one server, tools he can switch off, a health output that names the gateway state |
| Agent in a sandbox | tools with schemas, clear errors, bounded output |
| Developer | an end-to-end stack with a real agent gateway and a paired device |

## 2. Architecture Constraints

| Constraint | Consequence |
| --- | --- |
| Images of the family come from `mwaeckerlin/…` | build on `mwaeckerlin/nodejs-build`, runtime on the [headless](#headless) `mwaeckerlin/nodejs` |
| The runtime has no shell | the `HEALTHCHECK` runs `/usr/bin/node` directly |
| The agent gateway accepts WebSocket RPC only from a paired device | the server holds an Ed25519 device identity whose public key is registered in the gateway |
| Images are built and published by the [shared workflow](#shared-workflow) | the caller holds no build logic |

## 3. Context and Scope

### 3.1 Business Context

![openclaw-mcp-gateway context](openclaw-mcp-gateway-context.svg)

<details>
<summary>PlantUML source</summary>

```plantuml
@startuml openclaw-mcp-gateway-context
left to right direction
actor "Agent in a sandbox" as agent
actor "Administrator" as admin
node "openclaw-mcp-gateway" as server
node "[[#agent-gateway Agent gateway]]" as gateway
agent --> server : MCP tool calls
admin --> server : gateway token, device identity,\nDISABLE_TOOLS
server --> gateway : HTTP and WebSocket RPC\nwith the token
@enduml
```

</details>

| Partner | Exchanged |
| --- | --- |
| Agent | MCP requests over HTTP on the client network |
| Administrator | the settings in the environment, the token as a Docker secret |
| [Agent gateway](#agent-gateway) | HTTP tool calls with the Gateway token, WebSocket RPC with the token and signed device challenge, and an unauthenticated HTTP reachability probe, at `OPENCLAW_GATEWAY_URL` |

### 3.2 Technical Context

| Interface | Protocol | Default |
| --- | --- | --- |
| MCP endpoint | HTTP, streamable transport of [MCP](#mcp) | `OPENCLAW_MCP_HOST` `0.0.0.0`, `OPENCLAW_MCP_PORT` 4000 |
| Health | `GET /healthz` | `ready` or `waiting for gateway`, both with HTTP 200 |
| Upstream | HTTP and WebSocket, `http` and `https` become `ws` and `wss` | `OPENCLAW_GATEWAY_URL` `http://openclaw:18789` |
| Gateway token | Docker secret | `/run/secrets/openclaw_gateway_token` |
| Device identity | JSON | `OPENCLAW_DEVICE_IDENTITY`, else the file `OPENCLAW_DEVICE_FILE` `/run/openclaw/device.json` |

## 4. Solution Strategy

| Goal | Answer |
| --- | --- |
| Token only on the server | the agent calls tools; the server holds the token and calls the gateway itself |
| No arbitrary gateway call | tool bindings in `commands.ts`, `readonly-rpc-tools.ts`, `cron.ts` and `skills.ts` choose defined operations; unknown top-level fields are refused |
| Filtered responses | the common `redactOutput` boundary preserves JSON structure, masks credential-named fields whole and filters registered secrets and known token forms; readonly shaping applies the same public-id policy |
| Token not readable on the agent's network | the server sits on two networks, and the token travels only on the one the agent is not attached to |

## 5. Building Block View

### 5.1 Whitebox Overall System

![openclaw-mcp-gateway building blocks](openclaw-mcp-gateway-building-blocks.svg)

<details>
<summary>PlantUML source</summary>

```plantuml
@startuml openclaw-mcp-gateway-building-blocks
package "mwaeckerlin" {
  package "openclaw-mcp-gateway" {
    component "Server" as server
    component "Tool definitions" as tools
    component "Tool bindings" as bindings
    component "Gateway RPC" as rpc
    component "Device identity" as identity
  }
}
package "Agent gateway" {
  component "[[#agent-gateway HTTP and WebSocket RPC]]" as api
}
server --> tools
server --> bindings
bindings --> rpc
rpc --> identity
server --> api : HTTP
rpc --> api : WebSocket RPC
@enduml
```

</details>

| Block | Source | Responsibility |
| --- | --- | --- |
| Server | `server.ts` | HTTP, [MCP](#mcp) transport, `/healthz`, reading the token, dispatching a tool call |
| Tool definitions | `tools.ts`, `disabled-tools.ts` | the tool list and its schemas, the tools `DISABLE_TOOLS` hides and refuses |
| Tool bindings | `commands.ts`, `readonly-rpc-tools.ts`, `cron.ts`, `skills.ts` | the gateway operation of every tool, the check of its arguments, the redaction of its answer |
| Gateway RPC | `gateway-rpc.ts` | the WebSocket connection, the answer to `connect.challenge`, the RPC call and its errors |
| Device identity | `device-identity.ts` | reads the Ed25519 key pair from the environment or the file, or creates and writes one |

## 6. Runtime View

### 6.1 A WebSocket RPC Tool Call

![openclaw-mcp-gateway RPC call](openclaw-mcp-gateway-rpc-call.svg)

<details>
<summary>PlantUML source</summary>

```plantuml
@startuml openclaw-mcp-gateway-rpc-call
actor Agent
participant "Server" as server
participant "Tool bindings" as bindings
participant "Gateway RPC" as rpc
participant "[[#agent-gateway Agent gateway]]" as gateway
Agent -> server : tools/call openclaw_cron_list
server -> server : tool not disabled
server -> bindings : check the arguments
bindings -> rpc : cron.list
rpc -> gateway : open WebSocket connection
gateway -> rpc : connect.challenge
rpc -> gateway : connect, Gateway token and signed device nonce
gateway -> rpc : connect accepted
rpc -> gateway : cron.list request
gateway -> rpc : answer of cron.list
rpc -> bindings : answer or error
bindings -> server : answer
server -> Agent : filtered tool result
@enduml
```

</details>

### 6.2 Start Before the Gateway

The server starts whether or not the agent gateway answers. `/healthz` asks the gateway's own `/healthz` with a timeout of 3 seconds and reports `waiting for gateway` with the reason until it answers; the log names the start, the gateway address and every change of its reachability.

## 7. Deployment View

### 7.1 Stacks

| File | Use |
| --- | --- |
| `docker-compose.yml` | one server, published on port 4000 of every address of the host, or of `BIND_ADDRESS` where it names one |
| `test/docker-compose.yml` | the agent gateway `mwaeckerlin/openclaw:gateway` with the model `model-stub` (`test/openai-stub.cjs`), the server and a test client; `test/generate-pairing.mjs` writes the device identity and the matching pairing record before the start |

The test stack has two networks: `openclaw-mcp-gateway` connects the agent gateway, its model `model-stub` and the server and carries the token, `mcp-gateway-test-client` connects the server and the test client. A production stack keeps the same separation; where the agent reaches the server over a network of the [container engine](#container-engine), no port is published at all.

### 7.2 Build and Publishing

The [shared workflow](#shared-workflow) builds the image on every push to `master` and on a schedule when a parent image changed, runs `npm test` per architecture, and publishes it for amd64 and arm64 to the [image registry](#image-registry).

## 8. Cross-cutting Concepts

### 8.1 Security

- Token precedence is `OPENCLAW_GATEWAY_TOKEN`, the deprecated `OPENCLAW_GATEWAY_KEY`, then the first existing default secret file: `/run/secrets/openclaw_gateway_token` followed by `/run/secret/openclaw_gateway_token`. Values are trimmed; an empty or unreadable selected file stops startup. Production deployments use the secret file.
- The bridge joins separate client and Gateway networks. HTTP bearer authentication and signed WebSocket authentication use the upstream network; the test client is checked for actual inability to reach the Gateway, with a reachable MCP service as its positive control.
- URL user information supplies WebSocket Basic authentication. HTTP tool calls remove it and retain bearer authentication. The bridge's reachability probe sends no credentials and counts any HTTP response as reachable. Displayed addresses omit user information, query and fragment. Parser failures omit the submitted value.
- Registered secrets include short tokens and the actual Basic-authentication wire value. Their literal, percent-encoded and once/twice JSON-escaped representations are filtered. Credential-named JSON fields are masked as a whole; public identifiers and numeric token counters are retained. A secret shorter than six characters within a longer public identifier remains visible to preserve the identifier; an exact secret value is masked.
- `network_mode: service:openclaw` or a loopback address in `OPENCLAW_GATEWAY_URL` skip the pairing check of the gateway; the README forbids both.
- Where the server's address lies in the gateway's `trustedProxies`, the gateway answers every call with `403 proxy_attribution_required`; `OPENCLAW_TRUSTED_PROXIES_JSON` on the gateway names the real proxies only.

### 8.2 Agent Instructions

`SKILL.md` ships in the image at `/app/skills/openclaw-mcp-gateway/SKILL.md`, so an agent platform can load the instructions from the image it runs.

### 8.3 Tests

`npm test` runs documentation and Compose contracts, unit tests, ownership contracts, the image contract and the end-to-end suite against a real agent gateway. [TESTS.md](TESTS.md) maps features to assertions. The E2E runner locks its checkout before mutations, uses private project/image/env identities, checks each container's ID and owner before cleanup, and preserves foreign or uninspectable resources. A failed final cleanup fails a successful run; an earlier failure retains its status. The ownership contract runs in its own copied fixture and preserves sentinel files representing another run.

### 8.4 Model Probes and Log Formatting

`openclaw_models_status` reads `models.authStatus`; `probe: true` requests its refresh. With a provider, it additionally calls native `models.probe` once per selected profile, or once without a profile filter for an omitted/empty list. `agentId` is forwarded. Live probes can contact model providers and consume quota. The native method fixes concurrency at two, clamps per-target timeouts to 5000–60000ms and offers no token-limit option, so unsupported overrides are refused.

Each native probe call has a finite bridge deadline: `ceil(OPENCLAW_MODELS_PROBE_MAX_TARGETS / 2) × clamped timeout + OPENCLAW_MODELS_PROBE_MARGIN_MS`. Defaults are 50 targets, 20000ms per target and a 10000ms margin. The budget is configurable and must fit Node's supported timer range. Default/plain logs format time, level, subsystem and message with local timestamps; `localTime: false` selects UTC. JSON logs retain their recorded timestamps. Bounded reads reject follow mode and polling intervals.

## 9. Architecture Decisions

| # | Decision | Reason | Cost |
| --- | --- | --- | --- |
| 9.1 | Defined gateway operations per tool | an agent can only reach operations the server binds and validates | each binding needs a verified upstream method and request shape |
| 9.2 | A pre-registered device identity | the first WebSocket connect succeeds without a pairing call at run time | the public key has to be registered in the gateway before the server starts |
| 9.3 | Healthy while the gateway is unreachable | Swarm does not restart the server while the gateway starts, which takes minutes | the health state alone does not say whether the gateway answers; the health output does |
| 9.4 | Health check without a shell | the image is [headless](#headless) | `dist/healthcheck.js` shares the server's effective listening-address logic |

## 10. Quality Requirements

### 10.1 Quality Scenarios

| # | Stimulus | Expected reaction | Test |
| --- | --- | --- | --- |
| 10.1.1 | a call to a tool `DISABLE_TOOLS` names | refused with a clear error | `runAllowedToolWithArguments rejects disabled tools with clear error` |
| 10.1.2 | a cron call with an unknown top-level field | refused before the gateway is called | `cron.list rejects unknown top-level fields` |
| 10.1.3 | a string that contains a bearer token | the token is removed | `redactSensitive redacts Bearer tokens inside strings` |
| 10.1.4 | the agent gateway does not answer | `/healthz` answers `waiting for gateway` | `src/server.test.ts`, the report of `/healthz` |

## 11. Risks and Technical Debt

### 11.1 Risks

| Risk | Effect | What reduces it |
| --- | --- | --- |
| The operator token allows everything on the gateway | a server that is taken over acts with all of it | the fixed tool bindings, the headless image, the separate networks |
| The cron tools write | an agent can create, change, run and remove jobs of the gateway | `DISABLE_TOOLS` switches them off where only reading is wanted |

### 11.2 Technical Debt

- Tests live in two directories, `test/` for the end-to-end stack and `tests/` for the contracts.
- The README's [unexposed tools](README.md#unexposed-tools) list the missing upstream methods or request-shape verification required for those bindings.

## 12. Glossary

### 12.1 Terms

| Term | Meaning |
| --- | --- |
| <a id="mcp"></a>MCP | the Model Context Protocol, over which an agent lists and calls tools |
| <a id="headless"></a>Headless | an image without a shell, without busybox and without perl |
| <a id="shared-workflow"></a>Shared workflow | `mwaeckerlin/scratch/.github/workflows/docker-image.yml`, called by `.github/workflows/docker.yml`, running on the [CI service](#ci-service) |

### 12.2 Logical Designations

<table>
<thead><tr><th>Logical designation</th><th>Description</th><th>Company</th></tr></thead>
<tbody>
<tr><td><a id="agent-gateway"></a>Agent gateway</td><td>the OpenClaw Gateway, run by the image <code>mwaeckerlin/openclaw:gateway</code></td><td>OpenClaw, open-source project</td></tr>
<tr><td><a id="container-engine"></a>Container engine</td><td>Docker Engine, which runs the image and the test stack</td><td>Docker, Inc.</td></tr>
<tr><td><a id="image-registry"></a>Image registry</td><td>Docker Hub, where the image is published</td><td>Docker, Inc.</td></tr>
<tr><td><a id="ci-service"></a>CI service</td><td>GitHub Actions, which runs the shared workflow</td><td>GitHub, Inc.</td></tr>
</tbody>
</table>
