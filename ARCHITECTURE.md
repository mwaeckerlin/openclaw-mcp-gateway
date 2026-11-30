# Architecture of mwaeckerlin/openclaw-mcp-gateway

| Entry | Value |
| --- | --- |
| Reader | Administrators who run the server, developers who change it |
| Subject | The MCP server `mwaeckerlin/openclaw-mcp-gateway`, its image and its test stack |
| Basis | [FEATURES.md](FEATURES.md), [TESTS.md](TESTS.md), [README.md](README.md), `Dockerfile`, `src/`, `test/` |
| Date | 2026-11-30 |

The structure follows [arc42](https://arc42.org/). Every external product is named by its function and mapped to its supplier in section 12.2.

## 1. Introduction and Goals

### 1.1 Requirements Overview

The server gives an agent in a sandbox a fixed set of tools for the [agent gateway](#agent-gateway) over [MCP](#mcp), while the gateway token and the device identity stay on the server. The user story:

1. The administrator hands the gateway token to the server as the Docker secret `openclaw_gateway_token` and registers the public key of the device identity in the agent gateway (F1, F13).
2. The agent lists the tools with `tools/list`; the tools `DISABLE_TOOLS` names are missing (F12).
3. It calls a tool; the server checks every argument and calls the one gateway operation the tool is bound to, over HTTP or over WebSocket RPC (F2 to F9).
4. The answer comes back with every token, credential and key removed (F10); a failure comes back as its own MCP error (F11).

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
| 1 | The agent never holds the gateway token | the client of the end-to-end stack has no token and shares no network with the agent gateway (F1) |
| 2 | Only operations bound to a tool run | every tool maps to one fixed gateway operation; there is no free passthrough (F2 to F9) |
| 3 | No secret appears in an answer | the redaction of F10 runs on every answer, log lines included |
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
| [Agent gateway](#agent-gateway) | HTTP calls and WebSocket RPC calls with the gateway token and the signed device challenge, at `OPENCLAW_GATEWAY_URL` |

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
| No arbitrary gateway call | every tool is bound to one gateway operation in `commands.ts`, `readonly-rpc-tools.ts`, `cron.ts` and `skills.ts`; unknown top-level fields are refused |
| No secret in an answer | `redactSensitive` removes secret-named keys, known token forms in free text, and the server's own gateway token by its exact value |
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
rpc -> gateway : WebSocket connect with the token
gateway -> rpc : connect.challenge
rpc -> gateway : connect, nonce signed by the device key
gateway -> rpc : answer of cron.list
rpc -> bindings : answer or error
bindings -> server : answer with secrets removed
server -> Agent : tool result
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
| `test/docker-compose.yml` | the agent gateway `mwaeckerlin/openclaw:gateway`, the server and a test client; `test/generate-pairing.mjs` writes the device identity and the matching pairing record before the start |

The test stack has two networks: `openclaw-mcp-gateway` connects the agent gateway and the server and carries the token, `mcp-gateway-test-client` connects the server and the test client. A production stack keeps the same separation; where the agent reaches the server over a network of the [container engine](#container-engine), no port is published at all.

### 7.2 Build and Publishing

The [shared workflow](#shared-workflow) builds the image on every push to `master` and on a schedule when a parent image changed, runs `npm test` per architecture, and publishes it for amd64 and arm64 to the [image registry](#image-registry).

## 8. Cross-cutting Concepts

### 8.1 Security

- The gateway token is read from the Docker secret; `OPENCLAW_GATEWAY_TOKEN` and the deprecated `OPENCLAW_GATEWAY_KEY` are read where no secret is mounted.
- An agent on the same network segment as the token-carrying traffic could capture the `Authorization` header, which is why the agent and the agent gateway never share a network.
- `network_mode: service:openclaw` or a loopback address in `OPENCLAW_GATEWAY_URL` skip the pairing check of the gateway; the README forbids both.
- Where the server's address lies in the gateway's `trustedProxies`, the gateway answers every call with `403 proxy_attribution_required`; `OPENCLAW_TRUSTED_PROXIES_JSON` on the gateway names the real proxies only.

### 8.2 Agent Instructions

`SKILL.md` ships in the image at `/app/skills/openclaw-mcp-gateway/SKILL.md`, so an agent platform can load the instructions from the image it runs.

### 8.3 Tests

`npm test` runs the docs contract, the compose contract, the unit tests, the image contract and the end-to-end suite against a real agent gateway; [TESTS.md](TESTS.md) maps every test to its feature.

## 9. Architecture Decisions

| # | Decision | Reason | Cost |
| --- | --- | --- | --- |
| 9.1 | One fixed gateway operation per tool | an agent can only reach operations the server knows | a tool per operation, and a gateway method without an RPC call stays out (README «Not Implemented») |
| 9.2 | A pre-registered device identity | the first WebSocket connect succeeds without a pairing call at run time | the public key has to be registered in the gateway before the server starts |
| 9.3 | Healthy while the gateway is unreachable | Swarm does not restart the server while the gateway starts, which takes minutes | the health state alone does not say whether the gateway answers; the health output does |
| 9.4 | Health check without a shell | the image is [headless](#headless) | a `node -e` one-liner in the `Dockerfile` |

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
- The README «TODO» lists ten tools that wait for a gateway RPC method.

## 12. Glossary

### 12.1 Terms

| Term | Meaning |
| --- | --- |
| <a id="mcp"></a>MCP | the Model Context Protocol, over which an agent lists and calls tools |
| <a id="headless"></a>Headless | an image without a shell, without busybox and without perl |
| <a id="shared-workflow"></a>Shared workflow | `mwaeckerlin/scratch/.github/workflows/docker-image.yml`, called by `.github/workflows/docker.yml`, running on the [CI service](#ci-service) |

### 12.2 Logical Designations

<table>
<thead><tr><th>Logical designation</th><th>Description</th><th>Company in the UK</th><th>Company in Switzerland</th></tr></thead>
<tbody>
<tr><td><a id="agent-gateway"></a>Agent gateway</td><td>the OpenClaw Gateway, run by the image <code>mwaeckerlin/openclaw:gateway</code></td><td colspan="2">OpenClaw, open-source project</td></tr>
<tr><td><a id="container-engine"></a>Container engine</td><td>Docker Engine, which runs the image and the test stack</td><td colspan="2">Docker, Inc.</td></tr>
<tr><td><a id="image-registry"></a>Image registry</td><td>Docker Hub, where the image is published</td><td colspan="2">Docker, Inc.</td></tr>
<tr><td><a id="ci-service"></a>CI service</td><td>GitHub Actions, which runs the shared workflow</td><td colspan="2">GitHub, Inc.</td></tr>
</tbody>
</table>
