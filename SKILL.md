---
name: openclaw-mcp-gateway
description: Inspect or control an OpenClaw Gateway through MCP tools. Use it to read status, logs and configuration, run explicit diagnostics or manage cron jobs. Live probes can contact providers; cron tools can execute work.
---

# OpenClaw MCP Gateway

MCP gateway with a defined set of inspection, diagnostic and cron-management tools against an OpenClaw Gateway backend. Gateway credentials are configured on the bridge, outside SSH sandbox agents.

## Local installation

Use these rules when told to install this skill locally.

- **Source file in this repository:** `<repository-root>/SKILL.md`
- **Canonical installed skill file (active location):** `~/.openclaw/workspace/skills/openclaw-mcp-gateway/SKILL.md`
- **Any other copied file path is not an installation** (for example, temporary files or copies elsewhere in the workspace do not activate the skill).

Installation procedure:

1. Ensure target directory exists: `~/.openclaw/workspace/skills/openclaw-mcp-gateway/`
2. Write this skill to exactly `~/.openclaw/workspace/skills/openclaw-mcp-gateway/SKILL.md`
3. If a file already exists at that path, **overwrite it in place**
4. Verify visibility with OpenClaw skills tooling, for example:
   - `openclaw skills list` (confirm `openclaw-mcp-gateway` appears)
   - `openclaw skills detail openclaw-mcp-gateway` (confirm the installed skill resolves)

## First step

**Always call `openclaw_gateway_status` first.** If it returns `ok: false` or throws, stop and report the connectivity error. Do not call other tools until connectivity is confirmed.

## MCP transport preflight (required)

For MCP HTTP requests, the client must send an `Accept` header that allows **both**:

- `application/json`
- `text/event-stream`

If either is missing, the gateway can reject the call with: `Not Acceptable: Client must accept both application/json and text/event-stream`.

## Selector requirements (common traps)

Use identifying selectors explicitly for these calls:

- `openclaw_session_status`: provide one of `sessionKey` or `sessionId`
- `openclaw_skills_detail`: provide one of `skillKey` or `name`
- `openclaw_cron_update`: provide one of `id` or `jobId` (plus `patch`)
- `openclaw_cron_remove`: provide one of `id` or `jobId`

## Tool selection guide

### Health and diagnostics

| Goal | Tool |
|---|---|
| Confirm gateway is reachable | `openclaw_gateway_status` |
| Full health snapshot | `openclaw_health` (add `verbose: true` for probe detail) |
| RPC layer reachability check | `openclaw_gateway_probe` |
| Read-only diagnostics (no repair) | `openclaw_doctor` (add `deep: true` for channel probes) |

### Status and usage

| Goal | Tool |
|---|---|
| Summary status | `openclaw_status` |
| Status with channel probes | `openclaw_status` with `type: "deep"` |
| Usage/cost summary | `openclaw_status` with `type: "usage"` or `openclaw_gateway_usage_cost` |
| All status families at once | `openclaw_status` with `type: "all"` |
| Current system presence | `openclaw_system_presence` |

### Logs

| Goal | Tool |
|---|---|
| Recent gateway logs | `openclaw_logs` (bounded; `follow` is rejected) |
| Logs scoped to one channel | `openclaw_channels_logs` with `channel` |

### Channels and models

| Goal | Tool |
|---|---|
| Which channels are configured | `openclaw_channels_list` |
| Are channels reachable right now | `openclaw_channels_status` (add `probe: true`) |
| Which models are available | `openclaw_models_list` |
| Inspect model authentication status | `openclaw_models_status`; `probe: true` refreshes status |
| Run a live provider check | `openclaw_models_status` with `probe: true` and `probeProvider`; this can consume provider quota or incur costs |
| Model aliases from config | `openclaw_models_aliases_list` |
| Model fallback chains from config | `openclaw_models_fallbacks_list` |

Live model checks accept `probeProfileIds`, `probeTimeoutMs` and `agentId`. An omitted or empty profile list leaves the provider unfiltered. The Gateway clamps each target timeout to 5000–60000ms. `probeConcurrency` and `probeMaxTokens` are refused because the native method fixes concurrency at two and offers no token limit. Without a provider, `probe: true` only refreshes status and returns that explanation.

`openclaw_logs` returns formatted local timestamps by default. Set `localTime: false` for UTC; JSON format keeps logged timestamps. `follow: true` and `intervalMs` are refused because a bounded MCP read does not poll.

### Config inspection

| Goal | Tool |
|---|---|
| Read a specific config value | `openclaw_config_get` with required `path` (secret paths blocked) |
| Where is the active config file | `openclaw_config_file` |
| Is the config valid | `openclaw_config_validate` |
| Full config schema | `openclaw_config_schema` |

### Approvals, devices, and nodes

| Goal | Tool |
|---|---|
| Gateway or node exec approvals | `openclaw_approvals_get` with `target: "gateway"` or `target: "node"`; `node` also requires its identifier |
| Local approvals availability | `openclaw_approvals_get` with `target: "local"` returns a notice that local approvals are unavailable over RPC |
| Paired and pending devices | `openclaw_devices_list` |
| Node list | `openclaw_nodes_list` (filter: `connectedOnly`, `lastConnected`) |
| Nodes awaiting pairing | `openclaw_nodes_pending` |
| Node status view | `openclaw_nodes_status` |

### Skills and sessions

| Goal | Tool |
|---|---|
| Are all skills ready | `openclaw_skills_check` |
| Browse skills | `openclaw_skills_list` (filter: `eligible`, `query`, paginate with `limit`/`offset`) |
| Detail for one skill | `openclaw_skills_detail`; requires one of `skillKey` or `name` |
| List active sessions | `openclaw_sessions_list` (filter: `kind`, `activeMinutes`) |
| Status of one session | `openclaw_session_status`; requires one of `sessionKey` or `sessionId` |

### Cron management

| Goal | Tool |
|---|---|
| Is the scheduler running | `openclaw_cron_status` |
| List jobs | `openclaw_cron_list` |
| Create a job | `openclaw_cron_add`; see [Cron job reference](#cron-job-reference) |
| Modify a job | `openclaw_cron_update`; requires one of `id` or `jobId`, plus `patch` |
| Delete a job | `openclaw_cron_remove`; requires one of `id` or `jobId` |
| Trigger a job now | `openclaw_cron_run`; **always follow up with `openclaw_cron_runs`**; the tool may only enqueue |
| Check run history or outcome | `openclaw_cron_runs` |

## Complete tool list

All exposed tools (use the selection guide above to pick the right one):

`openclaw_gateway_status` · `openclaw_health` · `openclaw_status` · `openclaw_logs` · `openclaw_gateway_probe` · `openclaw_gateway_usage_cost` · `openclaw_doctor` · `openclaw_system_presence` · `openclaw_channels_list` · `openclaw_channels_status` · `openclaw_channels_logs` · `openclaw_models_status` · `openclaw_models_list` · `openclaw_models_aliases_list` · `openclaw_models_fallbacks_list` · `openclaw_config_get` · `openclaw_config_file` · `openclaw_config_validate` · `openclaw_config_schema` · `openclaw_approvals_get` · `openclaw_devices_list` · `openclaw_nodes_list` · `openclaw_nodes_pending` · `openclaw_nodes_status` · `openclaw_skills_check` · `openclaw_sessions_list` · `openclaw_session_status` · `openclaw_skills_list` · `openclaw_skills_detail` · `openclaw_cron_status` · `openclaw_cron_list` · `openclaw_cron_add` · `openclaw_cron_update` · `openclaw_cron_remove` · `openclaw_cron_run` · `openclaw_cron_runs`

## Cron job reference

Use this when building arguments for `openclaw_cron_add` or `openclaw_cron_update`.

### schedule (required on add)

Pick one `kind`:

```jsonc
{ "kind": "at",    "at": "2026-06-01T10:00:00+00:00" }
{ "kind": "every", "everyMs": 3600000 }
{ "kind": "cron",  "expr": "0 9 * * 1-5", "tz": "Europe/Berlin" }
```

`cron` also accepts `staggerMs` (random jitter); `every` accepts `anchorMs`.

### payload (required on add)

Pick one `kind`:

```jsonc
{ "kind": "systemEvent", "text": "run nightly check" }
{ "kind": "agentTurn",   "message": "perform nightly analysis", "model": "gpt-4o",
  "fallbacks": ["gpt-4"], "timeoutSeconds": 300 }
```

`agentTurn` optional fields: `thinking`, `lightContext`, `toolsAllow`, `allowUnsafeExternalContent`.

### delivery (optional)

```jsonc
{ "mode": "none" }
{ "mode": "announce", "channel": "last" }
{ "mode": "webhook",  "to": "https://hooks.example.com/notify" }
```

Add `bestEffort: true` to avoid failing the job on delivery error. Use `failureDestination` for an alternate target on job failure.

### failureAlert (optional)

```jsonc
false
{ "after": 3, "channel": "last", "cooldownMs": 3600000 }
```

### state patch (openclaw_cron_update only)

Pass `patch.state` to manually correct runtime state fields: `nextRunAtMs`, `lastRunAtMs`, `lastRunStatus`, `consecutiveErrors`, `lastDeliveryStatus`, etc.

---

## Troubleshooting

| Error contains | Cause | Action |
|---|---|---|
| `Validation mismatch` | Input schema rejected before RPC | Fix argument shape |
| `Gateway auth failure` | Gateway rejected the token, device authorization or scopes | Check `OPENCLAW_GATEWAY_TOKEN`, the paired device and its approved scopes |
| `Gateway transport timeout` | Gateway unreachable or stalled | Check `OPENCLAW_GATEWAY_URL` |
| `Gateway protocol failure` | Bad RPC frame or device not paired | Check Gateway version; verify device pairing |
| `not supported by the current Gateway` | Gateway lacks the required RPC method | Upgrade Gateway |

## Safe operating rules

- Inspection tools leave Gateway configuration unchanged. Explicit live probes can contact external services and consume provider quota; use them when that check is intended.
- `openclaw_config_get` blocks secret-bearing paths; do not attempt to work around this.
- `openclaw_cron_run` may return `enqueued: true`; always follow up with `openclaw_cron_runs` to confirm the outcome.
- Do not bypass these tools with raw HTTP calls to the OpenClaw gateway.
