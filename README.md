# OpenClaw MCP Gateway

Inspect OpenClaw and manage scheduled jobs from a sandboxed agent.

This MCP server gives SSH-sandboxed agents a defined set of OpenClaw tools while the bridge holds the privileged Gateway token and device identity. Agents can read status, logs, configuration, sessions and skills, or manage cron jobs. Each tool maps to defined Gateway operations; the server offers no generic RPC or command-execution endpoint.

[Usage](#usage) · [Administration](#administration) · [Development](#development) · [Internals](#internals)

![OpenClaw sandbox and MCP gateway](doc/architecture.svg)

<details>
<summary>PlantUML source</summary>

```plantuml
@startuml architecture
node "mwaeckerlin/openclaw:gateway" {
  [OpenClaw-Gateway] as gateway
}
node "mwaeckerlin/openclaw:sandbox" {
  [SSH-Sandbox] as sandbox
}
node "mwaeckerlin/openclaw-mcp-gateway" {
  [OpenClaw-MCP-Gateway] as mcp
}

gateway --right--> sandbox : ssh (agent executes commands)
sandbox -down-> mcp    : MCP tool calls
mcp -up-> gateway    : forward verified calls
:AI-Agent: .down.> sandbox
@enduml
```

</details>

## Usage

### Available tools

- **`openclaw_gateway_status`:** curated health from `GET /healthz`.
- **`openclaw_health` / `openclaw_status` / `openclaw_logs` / `openclaw_gateway_probe` / `openclaw_gateway_usage_cost` / `openclaw_doctor`:** gateway health, status, logs, probe and usage diagnostics.
- **`openclaw_channels_list` / `openclaw_channels_status` / `openclaw_channels_logs`:** channel visibility.
- **`openclaw_models_status` / `openclaw_models_list` / `openclaw_models_aliases_list` / `openclaw_models_fallbacks_list`:** model and provider status.
- **`openclaw_config_get` / `openclaw_config_file` / `openclaw_config_validate` / `openclaw_config_schema`:** config inspection (secret-bearing paths blocked).
- **`openclaw_approvals_get`:** effective exec approvals snapshot.
- **`openclaw_devices_list` / `openclaw_nodes_list` / `openclaw_nodes_pending` / `openclaw_nodes_status`:** device and node visibility.
- **`openclaw_skills_check` / `openclaw_system_presence`:** skill readiness and system presence.
- **`openclaw_sessions_list` / `openclaw_session_status`:** read-only session visibility with explicit validation and bounded output.
- **`openclaw_skills_list` / `openclaw_skills_detail`:** read-only skill visibility with curated metadata only.
- **`openclaw_cron_status` / `openclaw_cron_list`:** inspect the cron scheduler and its jobs.
- **`openclaw_cron_add` / `openclaw_cron_update` / `openclaw_cron_remove`:** manage `cron` and `at` jobs: set up jobs to be executed once or repeatedly at a specific time. For example, instruct your agent:
   > "Send me a daily weather report from my location **every day at 8 am** in Telegram chat."
- **`openclaw_cron_run` / `openclaw_cron_runs`:** trigger a job on demand and inspect its execution history.

### Scheduled reminders

For a scheduled reminder:
1. `openclaw_cron_add` to schedule.
2. `openclaw_cron_list` to confirm the job.
3. Use `openclaw_cron_run` only when an immediate execution is intended. It runs the job or enqueues it; it is not a dry run.
4. Read `openclaw_cron_runs` to confirm the actual execution outcome.

### MCP client

Register the bridge's address in an MCP client that supports Streamable HTTP. The MCP endpoint has no authentication of its own; network access controls which clients can use it. The privileged OpenClaw token belongs on the bridge only.

```json
{
  "mcpServers": {
    "openclaw-gateway": {
      "transport": "streamable-http",
      "url": "http://127.0.0.1:4000"
    }
  }
}
```

The example uses the port published on the client's own host. A client container uses the server's DNS name on its client network, such as `http://mcp-gateway:4000`.

An HTTP client sends an `Accept` header permitting both `application/json` and `text/event-stream`.


### Agent skill

This repository ships an OpenClaw skill at:

- `SKILL.md` (root directory)
- `/app/skills/openclaw-mcp-gateway/SKILL.md` (inside the production container image)

OpenClaw skills are authored as a `SKILL.md` file with YAML frontmatter (`name`, `description`) plus markdown body instructions; OpenClaw discovers skills from the workspace skills directory:

- `~/.openclaw/workspace/skills/<skill-name>/SKILL.md`

#### Installation

Upload `SKILL.md` or paste its contents into the agent's chat, then give this instruction:
> Install this skill as a local OpenClaw skill in `~/.openclaw/workspace/skills/openclaw-mcp-gateway/SKILL.md`

When installing this skill, use these exact locations:

- **Source file in this repository:** `<repository-root>/SKILL.md`
- **Canonical installed (active) skill file:** `~/.openclaw/workspace/skills/openclaw-mcp-gateway/SKILL.md`
- Other workspace copies do not activate this skill.

Installation procedure:

1. Ensure the target directory exists.
2. Copy/write the repository `SKILL.md` to exactly `~/.openclaw/workspace/skills/openclaw-mcp-gateway/SKILL.md`.
3. If the target file already exists, **overwrite it in place**.
4. Verify the skill is visible after install.

```bash
mkdir -p ~/.openclaw/workspace/skills/openclaw-mcp-gateway
cp SKILL.md ~/.openclaw/workspace/skills/openclaw-mcp-gateway/SKILL.md
openclaw skills list
openclaw skills detail openclaw-mcp-gateway
```

#### Use

- Ask OpenClaw for tasks related to MCP gateway setup, cron tool usage, or gateway troubleshooting.
- The skill guides:
  - configuration and health checks
  - cron tool semantics (`openclaw_cron_run` enqueue vs `openclaw_cron_runs` final status)
  - common auth/transport/protocol/validation error handling

### Tool mapping

| MCP Tool | Transport | Gateway Method/Endpoint | Description |
|---|---|---|---|
| `tools/list` | MCP | (no) | Lists all available MCP tools |
| `openclaw_health` | WebSocket RPC | `health` | Real gateway health snapshot (`probe` when `verbose=true`) |
| `openclaw_status` | WebSocket RPC | `status` (+ optional `channels.status` / `usage.status`) | Real status family: `default` \| `deep` \| `usage` \| `all` |
| `openclaw_logs` | WebSocket RPC | `logs.tail` | Bounded log read with redaction (`follow=true` rejected in MCP) |
| `openclaw_gateway_probe` | WebSocket RPC | `health` + `status` (+ optional `config.get`) | Structured reachability / RPC diagnosis |
| `openclaw_gateway_usage_cost` | WebSocket RPC | `usage.cost` | Usage-cost summaries |
| `openclaw_doctor` | WebSocket RPC | `health` + `status` (+ optional `channels.status`) | Read-only diagnostics only |
| `openclaw_gateway_status` | HTTP | `GET /healthz` | Curated gateway health/status fields |
| `openclaw_channels_list` | WebSocket RPC | `config.get` (derived) | Configured channel accounts |
| `openclaw_channels_status` | WebSocket RPC | `channels.status` | Channel runtime status with optional probes |
| `openclaw_channels_logs` | WebSocket RPC | `logs.tail` (filtered) | Bounded channel logs with redaction |
| `openclaw_models_status` / `openclaw_models_list` | WebSocket RPC | `models.authStatus`, optional `models.probe` / `models.list` | Model/auth/provider status, explicit live probes and model list |
| `openclaw_models_aliases_list` / `openclaw_models_fallbacks_list` | WebSocket RPC | `config.get` (derived) | Aliases/fallbacks from active config |
| `openclaw_config_get` / `openclaw_config_file` / `openclaw_config_validate` | WebSocket RPC | `config.get` | Config path read (sensitive paths blocked), file path, validation summary |
| `openclaw_config_schema` | WebSocket RPC | `config.schema` | Full config schema |
| `openclaw_approvals_get` | WebSocket RPC | `exec.approvals.get` / `exec.approvals.node.get` | Effective exec approvals snapshot |
| `openclaw_devices_list` | WebSocket RPC | `device.pair.list` | Pending + paired devices (tokens redacted) |
| `openclaw_nodes_list` / `openclaw_nodes_pending` / `openclaw_nodes_status` | WebSocket RPC | `node.pair.list` / `node.list` | Node list/pending/status views with optional filters |
| `openclaw_skills_check` | WebSocket RPC | `skills.status` (derived) | Skill readiness summary |
| `openclaw_system_presence` | WebSocket RPC | `system-presence` | Current system presence entries |
| `openclaw_sessions_list` | HTTP | `POST /tools/invoke` (tool: `sessions_list`) | Read-only session list with strict local validation and bounded paging |
| `openclaw_session_status` | HTTP | `POST /tools/invoke` (tool: `session_status`) | Read-only status for one explicitly targeted session |
| `openclaw_skills_list` | WebSocket RPC | `skills.status` | Read-only curated skill inventory with local filtering/paging |
| `openclaw_skills_detail` | WebSocket RPC | `skills.status` | Read-only curated detail for one visible skill (`skillKey` or `name`) |
| `openclaw_cron_status` | WebSocket RPC | `cron.status` | Returns cron scheduler status |
| `openclaw_cron_list` | WebSocket RPC | `cron.list` | Lists jobs with paging/filter/sort |
| `openclaw_cron_add` | WebSocket RPC | `cron.add` | Creates cron jobs (`at`, `every`, `cron`) with full payload/delivery options |
| `openclaw_cron_update` | WebSocket RPC | `cron.update` | Patches jobs via `id` or `jobId` |
| `openclaw_cron_remove` | WebSocket RPC | `cron.remove` | Removes jobs via `id` or `jobId` |
| `openclaw_cron_run` | WebSocket RPC | `cron.run` | Triggers a job (may only enqueue) |
| `openclaw_cron_runs` | WebSocket RPC | `cron.runs` | Inspects actual run outcomes/history |

### Parameters

#### `openclaw_health`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `verbose` | boolean | Include probe details in response |
| `timeoutMs` | integer 1000–120000 | Call timeout in ms |

#### `openclaw_status`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `type` | `"default"` \| `"deep"` \| `"usage"` \| `"all"` | Status depth: `deep` and `all` run active probes |

#### `openclaw_logs`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `limit` | integer 1–5000 | Max log lines to return |
| `maxBytes` | integer 1–1000000 | Max response bytes |
| `follow` | boolean | Streaming follow: rejected in MCP, must be omitted or `false` |
| `intervalMs` | integer 100–60000 | Rejected: bounded MCP reads have no polling loop |
| `format` | `"default"` \| `"json"` \| `"plain"` | `default` and `plain` produce formatted time, level, subsystem and message; `json` retains structured records and logged timestamps |
| `localTime` | boolean | Local timestamps by default; `false` selects UTC for formatted output |

#### `openclaw_gateway_probe`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `requireRpc` | boolean | Fail if RPC layer is unavailable |
| `deep` | boolean | Run deeper probes |
| `noProbe` | boolean | Skip active probing |
| `timeoutMs` | integer 500–120000 | Probe timeout in ms |

#### `openclaw_gateway_usage_cost`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `days` | integer 1–3650 | Look-back window in days |

#### `openclaw_doctor`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `deep` | boolean | Run deeper diagnostics |
| `noWorkspaceSuggestions` | boolean | Omit workspace suggestions from output |

#### `openclaw_gateway_status`

No parameters.

Returns a curated allowlist of safe fields such as `ok`, `status`, version/build info, uptime, enabled plugin/channel names, and booleans like `authConfigured` / `cronEnabled`.

#### `openclaw_channels_list`

No parameters.

#### `openclaw_channels_status`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `probe` | boolean | Run active channel probes |
| `timeoutMs` | integer 500–120000 | Probe timeout in ms |

#### `openclaw_channels_logs`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `channel` | string | Channel name filter |
| `lines` | integer 1–5000 | Max log lines |

#### `openclaw_models_status`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `check` | boolean | Include auth/config checks |
| `probe` | boolean | Refresh authentication status; with `probeProvider`, also run a live provider probe |
| `probeProvider` | string | Provider for a native `models.probe` call; requires `probe: true` |
| `probeProfileIds` | string[] (≤50 items) | Optional profile selection; omitted or empty means no profile filter. Requires `probe: true` and a provider |
| `probeTimeoutMs` | integer 1000–120000 | Requested timeout per target; the Gateway clamps it to 5000–60000ms, default 20000ms. Requires `probe: true` and a provider |
| `probeConcurrency` | integer 1–32 | Rejected: the native Gateway probe fixes concurrency at 2 |
| `probeMaxTokens` | integer 1–32000 | Rejected: the native Gateway probe offers no token-limit setting |
| `agentId` | string | Target agent workspace |

Live probes make model-provider requests and can consume quota or incur costs. With `probe: true` and no provider, the result explains that a live probe needs `probeProvider`; the authentication-status refresh still runs. The bridge's finite total RPC deadline allows batches of two targets; its [configuration](#configuration) sets the assumed target count and margin.

#### `openclaw_models_list`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `agentId` | string | Target agent workspace |

#### `openclaw_models_aliases_list`

No parameters.

#### `openclaw_models_fallbacks_list`

No parameters.

#### `openclaw_config_get`

| Parameter | Type | Required | Description |
|---|---|---|---|
| `path` | string | **yes** | Config path to read; secret-bearing paths are blocked |

#### `openclaw_config_file`

No parameters. Returns the active config file path.

#### `openclaw_config_validate`

No parameters. Returns a config validation summary.

#### `openclaw_config_schema`

No parameters. Returns the full config schema.

#### `openclaw_approvals_get`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `target` | `"local"` \| `"gateway"` \| `"node"` | `gateway` and `node` read remote approvals; `local` returns an availability notice |
| `node` | string | Required node identifier with `target: "node"` |

#### `openclaw_devices_list`

No parameters. Returns pending and paired devices with tokens redacted.

#### `openclaw_nodes_list`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `connectedOnly` | boolean | Return only currently connected nodes |
| `lastConnected` | string | Duration filter, e.g. `"24h"` |

#### `openclaw_nodes_pending`

No parameters.

#### `openclaw_nodes_status`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `connectedOnly` | boolean | Return only currently connected nodes |
| `lastConnected` | string | Duration filter, e.g. `"24h"` |

#### `openclaw_skills_check`

No parameters. Returns skill readiness summary.

#### `openclaw_system_presence`

No parameters. Returns current system presence entries.

#### `openclaw_sessions_list`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `kind` | `"main"` \| `"group"` \| `"cron"` \| `"hook"` \| `"node"` | Filter by session kind |
| `activeMinutes` | integer 1–10080 | Filter to recently active sessions |
| `limit` | integer 1–100 | Max sessions to return (local bounded paging) |
| `offset` | integer 0–1000 | Paging offset |

#### `openclaw_session_status`

Exactly one of `sessionKey` or `sessionId` is required:

| Parameter | Type | Required | Description |
|---|---|---|---|
| `sessionKey` | string | one-of | Session key to inspect |
| `sessionId` | string | one-of | Session ID to inspect |

#### `openclaw_skills_list`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `agentId` | string | Optional agent workspace selector |
| `limit` | integer 1–100 | Max skills to return |
| `offset` | integer 0–1000 | Paging offset |
| `eligible` | boolean | Return only currently eligible skills |
| `query` | string | Case-insensitive filter on skill name/key/description |

#### `openclaw_skills_detail`

Exactly one of `skillKey` or `name` is required:

| Parameter | Type | Required | Description |
|---|---|---|---|
| `agentId` | string | no | Optional agent workspace selector |
| `skillKey` | string | one-of | Skill key to inspect |
| `name` | string | one-of | Skill name to inspect |

#### `openclaw_cron_status`

No parameters. Returns cron scheduler status.

#### `openclaw_cron_list`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `limit` | integer 1–200 | Max jobs to return |
| `offset` | integer ≥0 | Pagination offset |
| `query` | string | Filter by name/description |
| `enabled` | `"all"` \| `"enabled"` \| `"disabled"` | Filter by enabled state |
| `includeDisabled` | boolean | Include disabled jobs |
| `sortBy` | `"nextRunAtMs"` \| `"updatedAtMs"` \| `"name"` | Sort field |
| `sortDir` | `"asc"` \| `"desc"` | Sort direction |

#### `openclaw_cron_add`

| Parameter | Type | Required | Description |
|---|---|---|---|
| `name` | string | **yes** | Job name |
| `schedule` | object | **yes** | Schedule: see [Schedule](#schedule) |
| `sessionTarget` | string | **yes** | `"main"` \| `"isolated"` \| `"current"` \| `"session:<id>"` |
| `wakeMode` | string | **yes** | `"now"` \| `"next-heartbeat"` |
| `payload` | object | **yes** | What to deliver: see [Payload](#payload) |
| `description` | string | no | Human-readable description |
| `enabled` | boolean | no | Start enabled (default true) |
| `deleteAfterRun` | boolean | no | Remove job after first successful run |
| `agentId` | string \| null | no | Target agent override |
| `sessionKey` | string \| null | no | Session key override |
| `delivery` | object | no | How to notify: see [Delivery](#delivery) |
| `failureAlert` | `false` \| object | no | Alert after repeated failures: see [FailureAlert](#failurealert) |

#### `openclaw_cron_update`

Exactly one of `id` or `jobId` is required, plus `patch`:

| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | string | one-of | Internal job UUID |
| `jobId` | string | one-of | Job identifier, as an alternative to `id` |
| `patch` | object | **yes** | Fields to update (all optional, same fields as `openclaw_cron_add` plus `state`: see [State Patch](#state-patch)) |

#### `openclaw_cron_remove`

Exactly one of `id` or `jobId` is required:

| Parameter | Type | Description |
|---|---|---|
| `id` | string | Internal job UUID |
| `jobId` | string | Job identifier, as an alternative to `id` |

#### `openclaw_cron_run`

Exactly one of `id` or `jobId` is required:

| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | string | one-of | Internal job UUID |
| `jobId` | string | one-of | Job identifier, as an alternative to `id` |
| `mode` | `"due"` \| `"force"` | no | `force` ignores schedule; `due` runs only if due |

`openclaw_cron_run` can return `enqueued: true` before execution completes. Use `openclaw_cron_runs` to inspect the outcome.

#### `openclaw_cron_runs`

All parameters are optional.

| Parameter | Type | Description |
|---|---|---|
| `scope` | `"job"` \| `"all"` | Scope to a specific job or all jobs |
| `id` | string | Filter by internal job UUID |
| `jobId` | string | Job identifier, as an alternative to `id` |
| `limit` | integer 1–200 | Max runs to return |
| `offset` | integer ≥0 | Pagination offset |
| `statuses` | string[] (1–3) | One or more of `"ok"`, `"error"`, `"skipped"` |
| `status` | `"all"` \| `"ok"` \| `"error"` \| `"skipped"` | Single-value status filter |
| `deliveryStatuses` | string[] (1–4) | One or more delivery status values |
| `deliveryStatus` | `"delivered"` \| `"not-delivered"` \| `"unknown"` \| `"not-requested"` | Single-value delivery filter |
| `query` | string | Text filter |
| `sortDir` | `"asc"` \| `"desc"` | Sort direction |

---

#### Schedule

One of three kinds:

```jsonc
// Run once at a specific time (ISO 8601)
{ "kind": "at", "at": "2026-06-01T10:00:00+00:00" }

// Repeat every N milliseconds
{ "kind": "every", "everyMs": 3600000, "anchorMs": 0 }

// Cron expression
{ "kind": "cron", "expr": "0 9 * * 1-5", "tz": "Europe/Berlin", "staggerMs": 0 }
```

| Field | Type | Required for | Description |
|---|---|---|---|
| `kind` | `"at"` \| `"every"` \| `"cron"` | all | Schedule type |
| `at` | string (ISO 8601) | `at` | Run-once timestamp |
| `everyMs` | integer ≥1 | `every` | Interval in milliseconds |
| `anchorMs` | integer ≥0 | `every` | Epoch anchor offset in ms |
| `expr` | string | `cron` | Cron expression |
| `tz` | string | `cron` | IANA timezone; defaults to the Gateway host timezone |
| `staggerMs` | integer ≥0 | `cron` | Random jitter up to N ms |

#### Payload

One of two kinds:

```jsonc
// System event
{ "kind": "systemEvent", "text": "run nightly check" }

// Agent turn (trigger an AI agent)
{
  "kind": "agentTurn",
  "message": "perform nightly analysis",
  "model": "gpt-4o",
  "fallbacks": ["gpt-4"],
  "toolsAllow": ["search"],
  "timeoutSeconds": 300
}
```

| Field | Type | Required for | Description |
|---|---|---|---|
| `kind` | `"systemEvent"` \| `"agentTurn"` | all | Payload type |
| `text` | string | `systemEvent` | Event text |
| `message` | string | `agentTurn` | Prompt for the agent |
| `model` | string | `agentTurn`, optional | Model override |
| `fallbacks` | string[] | `agentTurn`, optional | Fallback model list |
| `thinking` | string | `agentTurn`, optional | Thinking mode hint |
| `timeoutSeconds` | number ≥0 | `agentTurn`, optional | Agent turn timeout in seconds |
| `allowUnsafeExternalContent` | boolean | `agentTurn`, optional | Allow fetching external content |
| `lightContext` | boolean | `agentTurn`, optional | Use minimal context window |
| `toolsAllow` | string[] | `agentTurn`, optional | Allowed tool names for this turn |

#### Delivery

```jsonc
{ "mode": "none" }
{ "mode": "announce", "channel": "last" }
{ "mode": "webhook", "to": "https://hooks.example.com/notify" }
```

| Field | Type | Required | Description |
|---|---|---|---|
| `mode` | `"none"` \| `"announce"` \| `"webhook"` | **yes** (on add) | Delivery mode |
| `to` | string | **yes** for `webhook` | Webhook URL |
| `channel` | `"last"` \| string | no | Channel name; `"last"` = most recent channel |
| `accountId` | string | no | Account ID override |
| `bestEffort` | boolean | no | Do not fail job on delivery error |
| `failureDestination` | object | no | Alternative delivery on job failure: `{ channel?, to?, accountId?, mode? }` |

#### FailureAlert

```jsonc
false                                            // disable
{ "after": 3, "channel": "last", "cooldownMs": 3600000 }
```

| Field | Type | Description |
|---|---|---|
| `after` | integer ≥1 | Consecutive failures before alerting |
| `channel` | `"last"` \| string | Alert channel |
| `to` | string | Alert webhook or destination |
| `cooldownMs` | integer ≥0 | Minimum ms between repeated alerts |
| `mode` | `"announce"` \| `"webhook"` | Alert delivery mode |
| `accountId` | string | Account ID for alert |

#### State Patch

Available only inside `openclaw_cron_update`'s `patch.state`. Used to manually correct job runtime state:

| Field | Type | Description |
|---|---|---|
| `nextRunAtMs` | integer ≥0 | Override next scheduled run (epoch ms) |
| `runningAtMs` | integer ≥0 | Mark as currently running since (epoch ms) |
| `lastRunAtMs` | integer ≥0 | Override last run timestamp (epoch ms) |
| `lastRunStatus` | `"ok"` \| `"error"` \| `"skipped"` | Override last run status |
| `lastStatus` | `"ok"` \| `"error"` \| `"skipped"` | Override overall job status |
| `lastError` | string | Last error message |
| `lastErrorReason` | `"auth"` \| `"format"` \| `"rate_limit"` \| `"billing"` \| `"timeout"` \| `"model_not_found"` \| `"unknown"` | Structured error code |
| `lastDurationMs` | integer ≥0 | Last run duration in ms |
| `consecutiveErrors` | integer ≥0 | Override consecutive error counter |
| `lastDelivered` | boolean | Override delivery success flag |
| `lastDeliveryStatus` | `"delivered"` \| `"not-delivered"` \| `"unknown"` \| `"not-requested"` | Override delivery status |
| `lastDeliveryError` | string | Last delivery error message |
| `lastFailureAlertAtMs` | integer ≥0 | Last failure alert timestamp (epoch ms) |

## Administration

### Deployment

The bridge needs an existing OpenClaw Gateway, its operator token, a stable device identity and the matching public pairing record on OpenClaw. The integrated [mwaeckerlin/openclaw](https://github.com/mwaeckerlin/openclaw) stack includes the bridge and separates its Gateway and sandbox networks. For a separate deployment, configure these prerequisites and the networks before starting this repository's Compose service.

The repository commands use Docker Engine, Compose and npm. `npm start` builds and starts the bridge; `npm run stop` stops that Compose stack. The [pairing](#gateway-device-pairing), [network](#network-segregation-and-token-security) and [token settings](#configuration) below describe the required setup.

### Configuration

In production, supply the Docker secret `openclaw_gateway_token` at `/run/secrets/openclaw_gateway_token`. Environment values are visible to container inspection and may reach child processes or diagnostic output.

These variables configure the MCP server process. The client uses `OPENCLAW_MCP_GATEWAY_URL` on the sandbox or agent container, as described in [MCP client environment](#mcp-client-environment).

| Variable | Required | Description |
|---|---|---|
| `OPENCLAW_GATEWAY_URL` | no | Base URL of the OpenClaw Gateway (default: `http://openclaw:18789`). URL user information supplies WebSocket Basic authentication; HTTP tool calls strip it and use the Gateway bearer token |
| `OPENCLAW_GATEWAY_TOKEN` | yes* | Bearer token for Gateway authentication |
| `OPENCLAW_GATEWAY_KEY` | no | Deprecated alias for `OPENCLAW_GATEWAY_TOKEN` |
| `OPENCLAW_MCP_HOST` | no | Host to bind (default: `0.0.0.0`) |
| `OPENCLAW_MCP_PORT` | no | Port to listen on (default: `4000`) |
| `OPENCLAW_DEVICE_IDENTITY` | no | Valid JSON-encoded `DeviceIdentity` object; otherwise the server falls back to `OPENCLAW_DEVICE_FILE` |
| `OPENCLAW_DEVICE_FILE` | no | Path to the persistent device identity file (default: `/run/openclaw/device.json`) |
| `DISABLE_TOOLS` | no | Disable specific MCP tools by exact name (comma and/or whitespace separated) |
| `OPENCLAW_MODELS_PROBE_MAX_TARGETS` | no | Target-count budget for the total model-probe RPC deadline; default 50 |
| `OPENCLAW_MODELS_PROBE_MARGIN_MS` | no | Additional time for the total model-probe RPC deadline; default 10000ms |

\* In production, hand the token over as the Docker secret `openclaw_gateway_token`; the server reads it from `/run/secrets/openclaw_gateway_token` when neither variable is set, and from `/run/secret/openclaw_gateway_token` where a deployment mounts it there, for compatibility with existing deployments.

Cron and Skills MCP tools use Gateway WebSocket RPC on the same Gateway base URL (`OPENCLAW_GATEWAY_URL`), converted internally from `http(s)` to `ws(s)`.

The deadline for each native model-probe call is `ceil(target count / 2) × clamped per-target timeout + margin`. Both deadline settings must be positive integers, and the calculated deadline must fit Node's timer limit of 2147483647ms. The count is a configured budget because the bridge does not know the actual target count beforehand; more targets can require increasing it. The per-target timeout remains a separate tool parameter.

#### Ports

The server listens on port `4000`. [docker-compose.yml](docker-compose.yml) publishes it on every address of the host, IPv4 and IPv6, as long as `BIND_ADDRESS` is unset or empty. `BIND_ADDRESS` limits it to one address of the host: `127.0.0.1` serves the local machine alone, an IPv6 address stands in brackets, such as `[::1]`. `0.0.0.0` publishes on every IPv4 address and on no IPv6 address. Where the sandbox reaches the server over a Docker network, publish no port at all.

Trade-off: the default of every address exposes the gateway operations, the cron write tools (`openclaw_cron_add`, `openclaw_cron_update`, `openclaw_cron_remove`, `openclaw_cron_run`) included, to everyone who reaches the host, because the server has no authentication of its own. Where that is more than the installation wants, set `BIND_ADDRESS` to the address the sandbox uses, or to `127.0.0.1`, or publish no port.

#### Gateway device pairing

WebSocket RPC tools authenticate to the OpenClaw Gateway using an **Ed25519 device identity** during the `connect.challenge` handshake.  The flow is:

1. **Device identity**: the MCP gateway holds a stable Ed25519 key pair.  At startup it reads it from:
   - `OPENCLAW_DEVICE_IDENTITY` env var (JSON string `{"deviceId":"…","publicKeyRaw":"…","privateKeyPem":"…"}`), or
   - the file at `OPENCLAW_DEVICE_FILE` (default `/run/openclaw/device.json`). If neither supplies a valid identity, the server generates a new key pair and tries to persist it at that path. A write failure leaves the process with an ephemeral identity and logs a warning; provide a writable persistent location or a provisioned identity to retain the pairing across restarts.

2. **Pre-provisioned pairing**: before starting the MCP gateway, the same device public key must be registered in the OpenClaw Gateway via the `OPENCLAW_DEVICE_PAIRING` env var on the Gateway side.  The value must be a JSON object **keyed by `deviceId`** and contain the full paired-device record, including `role`, `roles`, `approvedScopes`, and a non-revoked `tokens.operator` entry.  A record containing only `deviceId` + `publicKey` is **rejected** by the gateway because `listEffectivePairedDeviceRoles` returns `[]` when `tokens` is absent.
   ```json
   {
     "<deviceId>": {
       "deviceId": "<deviceId>",
       "publicKey": "<base64url-ed25519-public-key>",
       "role": "operator",
       "roles": ["operator"],
       "scopes": ["operator.admin", "operator.read"],
       "approvedScopes": ["operator.admin", "operator.read"],
       "tokens": {
         "operator": {
           "token": "<random-token>",
           "role": "operator",
           "scopes": ["operator.admin", "operator.read"],
           "createdAtMs": 1234567890000
         }
       },
       "createdAtMs": 1234567890000,
       "approvedAtMs": 1234567890000
     }
   }
   ```
   This tells the Gateway to trust connections that present a valid signature from the matching private key and grant the `operator` role with the listed scopes.  The `test/generate-pairing.mjs` helper generates this complete record automatically for E2E tests.

3. **WS connect**: when a WebSocket RPC call is needed the MCP gateway opens a WS connection, receives a `connect.challenge` event from the Gateway, signs the challenge nonce with its private key, and includes the `device` field in the `connect` request frame.  The Gateway verifies the signature against the pre-registered public key and grants the connection.

The gateway makes no HTTP pairing call at run time: the first WS connect succeeds directly as long as the device public key was pre-registered.

> ⚠️ **Pairing is incompatible with loopback shortcuts.**
> Do not use `network_mode: service:openclaw` or point `OPENCLAW_GATEWAY_URL` at `127.0.0.1` / `localhost`.  Those tricks rely on `skipLocalBackendSelfPairing` inside the OpenClaw Gateway and bypass the pairing check entirely.  Use a stable device identity and `OPENCLAW_DEVICE_PAIRING` over separate bridge or overlay networks in real deployments.

#### Network segregation and token security

> ⚠️ **Security: the MCP client and the OpenClaw Gateway must not share a network segment.**

Use **two separate bridge (or overlay) networks**:

```text
[openclaw] ←—openclaw-mcp-gateway—→ [mcp-gateway] ←—mcp-gateway-test-client—→ [AI-agent / client]
```

- `openclaw-mcp-gateway`: carries the privileged operator token.  Only `openclaw` and `mcp-gateway` are attached.
- `mcp-gateway-test-client` (or your production equivalent): carries MCP tool-call traffic only.  Only `mcp-gateway` and the AI-agent container are attached.

Separate networks keep the Gateway's direct address and the bridge's upstream authentication traffic off the client network. HTTP tool calls use the Gateway bearer token; WebSocket RPC authenticates in its signed connection handshake. Protect that upstream network and use encrypted transport where traffic crosses an untrusted network.

#### Trusted proxies of the Gateway

The MCP gateway connects to the OpenClaw Gateway directly. When the address of the MCP gateway lies in the Gateway's `trustedProxies`, OpenClaw treats it as a reverse proxy, demands forwarded client headers, and answers every call with `403 proxy_attribution_required`. The current `mwaeckerlin/openclaw` configuration defaults `OPENCLAW_TRUSTED_PROXIES_JSON` to `[]`. Set `OPENCLAW_TRUSTED_PROXIES_JSON` on the Gateway to the addresses of the real reverse proxies only (for example the Traefik container), or to `[]` where no proxy stands in front of it.

#### MCP client environment

The sandbox or agent container needs to know where to reach this MCP gateway. Set the following variable on the **client side** (sandbox/agent container), not on the MCP gateway server:

| Variable | Required | Description |
|---|---|---|
| `OPENCLAW_MCP_GATEWAY_URL` | yes | URL where MCP clients reach this gateway (e.g. `http://mcp-gateway:4000`) |

In [mwaeckerlin/openclaw](https://github.com/mwaeckerlin/openclaw)'s `docker-compose.yml` this is pre-configured on the sandbox service and written to `/etc/environment` so SSH sessions inherit it automatically.

#### Configuration layers

- **MCP gateway server configuration** (the variables in the [Configuration](#configuration) table above: `OPENCLAW_GATEWAY_URL`, auth token, `DISABLE_TOOLS`, etc.) controls how the gateway server process is started and what tools are exposed.
- **MCP client environment** (`OPENCLAW_MCP_GATEWAY_URL`, set on the sandbox/agent container) tells the agent where to connect. It is not read by the gateway server at all.
- **Tool-call parameters** are the validated per-call `arguments` sent by MCP clients when invoking a tool.
- Tool-call parameters cannot override disabled tools or bypass the allowlist/validation logic.

#### `DISABLE_TOOLS` behavior

- Accepts comma-separated and/or whitespace-separated MCP tool names.
- Matching is exact by tool name.
- Disabled tools are hidden from `tools/list`.
- Calls to disabled tools are rejected with a clear disabled/not-allowed error.

#### Health check

`GET /healthz` of the bridge asks the OpenClaw gateway's own `/healthz` (3s timeout) and answers HTTP `200` in both cases:

- the gateway answers: `{"ok":true,"status":"ready","gateway":{"url":"http://openclaw:18789/","reachable":true,"detail":"HTTP 200"}}`
- the gateway does not answer: `"status":"waiting for gateway"` with `"detail":"not reachable: ECONNREFUSED"`, or `no answer within 3000ms`

This reachability probe sends no credentials and counts any HTTP response as reachable, including an authentication error. Tool calls authenticate separately.

The image carries a `HEALTHCHECK` that prints this answer and runs `/usr/bin/node` directly, because the image has no shell. The container stays healthy while the gateway starts, so Swarm does not restart it; it turns unhealthy only when the bridge itself does not answer. `docker inspect --format '{{json .State.Health}}' <container>` shows the last answers, and the log names the start, the gateway address and every change of its reachability.

### Security

The bridge limits a client to the published tools and their validated arguments. It maps each tool to defined OpenClaw HTTP or WebSocket operations. `DISABLE_TOOLS` hides selected tools and rejects calls to them. Cron creation, updates, removal and execution change Gateway state; installations that permit only inspection disable these tools.

Keep the client and OpenClaw on separate networks, with the bridge joining both. The OpenClaw token travels on the upstream network; the client uses the other network to call MCP. The token and private device key remain on the bridge. Protect access to its MCP endpoint because the endpoint has no client authentication.

The production image uses [mwaeckerlin/nodejs](https://github.com/mwaeckerlin/nodejs), runs as an unprivileged user and contains no shell, busybox or Perl. Node.js still executes the server and can make network requests. The operator token grants the bridge privileged access to OpenClaw, so a compromised bridge process has those privileges. The response filtering and its required coverage are described in [ARCHITECTURE.md](ARCHITECTURE.md).

The shared response filter masks registered credentials in success and error output, including literal, percent-encoded, once/twice JSON-escaped and actual Basic-authentication wire values. Credential-named JSON fields are masked as a whole. Public identifiers and numeric token-usage counters remain usable; a secret shorter than six characters embedded within a longer public identifier is deliberately retained to avoid destroying that identifier. Inspection tools preserve configuration, while explicit live probes can contact providers and cron tools can execute work.


## Development

The end-to-end stack in `test/` runs this server against a local OpenClaw Gateway. Docker is the supported runtime; local TypeScript commands support development.

The npm scripts are defined in `package.json`:

```bash
npm install
npm run build:ts    # compiles TypeScript to dist/
npm run build       # builds the Docker image
npm test            # docs, Compose, unit, ownership, image and real Gateway E2E checks
npm run deploy      # pushes the image
```

The architecture is described in [ARCHITECTURE.md](ARCHITECTURE.md); `npm run build:doc` renders its diagrams with PlantUML.

The image is built, tested and published for `linux/amd64` and `linux/arm64` by the reusable workflow of [mwaeckerlin/scratch](https://github.com/mwaeckerlin/scratch#publishing-on-docker-hub).

## Internals

### Unexposed tools

The bridge exposes none of the tools in this table. Their addition requires an upstream RPC method and a verified request shape; `config.schema.lookup` already has an upstream method whose request shape still needs verification for this bridge.

| Intended MCP Tool | Would-be Gateway RPC | Functionality |
|---|---|---|
| `openclaw_channels_capabilities` | `channels.capabilities` | Channel capability hints and permissions |
| `openclaw_channels_resolve` | `channels.resolve` | Resolve `#channel` names or `@user` mentions to canonical IDs |
| `openclaw_plugins_list` | `plugins.list` | Plugin inventory with enable/disable state |
| `openclaw_plugins_inspect` | `plugins.inspect` | Configuration and state of a single plugin |
| `openclaw_plugins_doctor` | `plugins.doctor` | Read-only plugin health diagnostics |
| `openclaw_security_audit` | `security.audit` | Read-only security audit of gateway configuration (no repair) |
| `openclaw_secrets_audit` | `secrets.audit` | Read-only audit of configured secret references (values redacted) |
| `openclaw_sandbox_explain` | `sandbox.explain` | Effective sandbox policy for a session or agent |
| `openclaw_sandbox_list` | `sandbox.list` | Available sandbox runtimes and their capabilities |
| `openclaw_config_schema_lookup` | `config.schema.lookup` | Schema metadata for a specific config path (Gateway RPC exists but correct request shape needs verification) |

When the Gateway adds RPC support for these methods, or when the request shape for `config.schema.lookup` is confirmed, the corresponding MCP tools can be re-added here.

### Pending tools

The existing implementation notes record the method, arguments and verification needed for each unexposed tool.

- [ ] **`openclaw_channels_capabilities`** requires Gateway RPC `channels.capabilities`. It would return capability hints and permissions for a channel account, such as supported message types, file attachments and reactions. Parameters: `channel?`, `account?`, `target?`.

- [ ] **`openclaw_channels_resolve`** requires Gateway RPC `channels.resolve`. It would resolve a list of `#channel` names or `@user` mentions to their canonical IDs. Parameters: `entries: string[1..50]`, `channel?`, `account?`, `kind?: "auto" | "user" | "group"`.

- [ ] **`openclaw_plugins_list`** requires Gateway RPC `plugins.list`. It would return the installed plugin inventory with enable/disable state and version information. Parameters: `enabledOnly?`, `verbose?`.

- [ ] **`openclaw_plugins_inspect`** requires Gateway RPC `plugins.inspect`. It would inspect the configuration and runtime state of a single plugin by ID. Parameters: `id: string`.

- [ ] **`openclaw_plugins_doctor`** requires Gateway RPC `plugins.doctor`. It would report health issues for all installed plugins without applying a fix.

- [ ] **`openclaw_security_audit`** requires Gateway RPC `security.audit`. It would audit the Gateway's permissions, TLS and authentication settings without applying repairs. Parameters: `deep?`.

- [ ] **`openclaw_secrets_audit`** requires Gateway RPC `secrets.audit`. It would audit configured secret references and redact secret values in the response. Parameters: `check?`, `allowExec?`.

- [ ] **`openclaw_sandbox_explain`** requires Gateway RPC `sandbox.explain`. It would explain the allowed syscalls, network rules and filesystem mounts for a given session or agent. Parameters: `sessionKey?`, `agentId?`.

- [ ] **`openclaw_sandbox_list`** requires Gateway RPC `sandbox.list`. It would list available sandbox runtimes and their capabilities. Parameters: `browserOnly?`.

- [ ] **`openclaw_config_schema_lookup`** requires verification of the request shape for the existing Gateway RPC `config.schema.lookup`. It would look up the type, description and allowed values for a specific config path. The Gateway RPC method exists and is confirmed supported; the implementation was removed when the parameter name and path format could not be verified against a live Gateway response. Restore once the correct shape is confirmed. Parameters: `path: string`.
