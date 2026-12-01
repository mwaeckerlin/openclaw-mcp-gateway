import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { GatewayConfig } from "./commands.js";
import { callGatewayRpc, DeviceIdentity, GatewayRpcError } from "./gateway-rpc.js";
import { jsonLogLine, plainLogLine } from "./log-lines.js";

type JsonObject = Record<string, unknown>;

export type ReadonlyRpcToolName =
  | "openclaw_health"
  | "openclaw_status"
  | "openclaw_logs"
  | "openclaw_gateway_probe"
  | "openclaw_gateway_usage_cost"
  | "openclaw_doctor"
  | "openclaw_channels_list"
  | "openclaw_channels_status"
  | "openclaw_channels_logs"
  | "openclaw_models_status"
  | "openclaw_models_list"
  | "openclaw_models_aliases_list"
  | "openclaw_models_fallbacks_list"
  | "openclaw_config_get"
  | "openclaw_config_file"
  | "openclaw_config_validate"
  | "openclaw_config_schema"
  | "openclaw_approvals_get"
  | "openclaw_devices_list"
  | "openclaw_nodes_list"
  | "openclaw_nodes_pending"
  | "openclaw_nodes_status"
  | "openclaw_skills_check"
  | "openclaw_system_presence";

const TOOL_NAMES: ReadonlyRpcToolName[] = [
  "openclaw_health",
  "openclaw_status",
  "openclaw_logs",
  "openclaw_gateway_probe",
  "openclaw_gateway_usage_cost",
  "openclaw_doctor",
  "openclaw_channels_list",
  "openclaw_channels_status",
  "openclaw_channels_logs",
  "openclaw_models_status",
  "openclaw_models_list",
  "openclaw_models_aliases_list",
  "openclaw_models_fallbacks_list",
  "openclaw_config_get",
  "openclaw_config_file",
  "openclaw_config_validate",
  "openclaw_config_schema",
  "openclaw_approvals_get",
  "openclaw_devices_list",
  "openclaw_nodes_list",
  "openclaw_nodes_pending",
  "openclaw_nodes_status",
  "openclaw_skills_check",
  "openclaw_system_presence"
];

const SECRET_KEY_RE =
  /(token|secret|password|authorization|api[_-]?key|private[_-]?key|signature|cookie|session[_-]?key|credential|access[_-]?key|client[_-]?secret|refresh[_-]?token)/i;
const MAX_ARRAY_ELEMENTS_FOR_REDACTION = 300;
const CHANNEL_LOGS_FETCH_OVERSAMPLING_FACTOR = 4;
const CHANNEL_LOGS_BYTES_PER_LINE_ESTIMATE = 4_000;
// options of `openclaw models status --probe` that the gateway method models.probe does not take
const UNSUPPORTED_MODELS_STATUS_PROBE_OPTIONS: Record<string, string> = {
  probeConcurrency: "the gateway method models.probe fixes the concurrency at 2",
  probeMaxTokens: "the gateway method models.probe takes no token limit"
};
const NO_PROBE_PROVIDER_NOTE = "A live probe needs probeProvider; this call only refreshed the model authentication status (models.authStatus).";
// models.probe clamps the timeout of each target to 5000..60000 ms (default 20000) and runs two targets at a time
const MODELS_PROBE_MIN_TIMEOUT_MS = 5_000;
const MODELS_PROBE_MAX_TIMEOUT_MS = 60_000;
const MODELS_PROBE_DEFAULT_TIMEOUT_MS = 20_000;
const MODELS_PROBE_CONCURRENCY = 2;
// the number of targets of a call is not known beforehand: this many are assumed, and the setting raises or lowers it
const MODELS_PROBE_DEFAULT_MAX_TARGETS = 50;
// time for the gateway to prepare the targets and to answer, after the last target ended
const MODELS_PROBE_DEFAULT_MARGIN_MS = 10_000;
// the longest delay of setTimeout in Node.js
const MAX_TIMER_MS = 2_147_483_647;

function positiveIntegerSetting(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
}

/**
 * How long one models.probe call may take: the gateway runs the targets of a
 * call two at a time, each with its own timeout, so the targets need
 * ceil(targets / 2) batches of that timeout, plus a margin. The number of
 * targets is not known beforehand; OPENCLAW_MODELS_PROBE_MAX_TARGETS (default
 * 50) says how many are allowed for, OPENCLAW_MODELS_PROBE_MARGIN_MS (default
 * 10000) the margin.
 */
export function modelsProbeDeadlineMs(probeTimeoutMs: number | undefined, env: NodeJS.ProcessEnv = process.env): number {
  const timeoutMs = Math.min(MODELS_PROBE_MAX_TIMEOUT_MS, Math.max(MODELS_PROBE_MIN_TIMEOUT_MS, probeTimeoutMs ?? MODELS_PROBE_DEFAULT_TIMEOUT_MS));
  const targets = positiveIntegerSetting(env, "OPENCLAW_MODELS_PROBE_MAX_TARGETS", MODELS_PROBE_DEFAULT_MAX_TARGETS);
  const margin = positiveIntegerSetting(env, "OPENCLAW_MODELS_PROBE_MARGIN_MS", MODELS_PROBE_DEFAULT_MARGIN_MS);
  const deadline = Math.ceil(targets / MODELS_PROBE_CONCURRENCY) * timeoutMs + margin;
  // a timer longer than this fires after 1 ms
  if (!Number.isSafeInteger(deadline) || deadline > MAX_TIMER_MS) {
    throw new Error(
      `the deadline of models.probe, ${deadline} ms, is beyond the longest timer of ${MAX_TIMER_MS} ms; lower OPENCLAW_MODELS_PROBE_MAX_TARGETS (${targets}) or OPENCLAW_MODELS_PROBE_MARGIN_MS (${margin})`
    );
  }
  return deadline;
}

export const READONLY_RPC_TOOL_DEFINITIONS: Array<{
  name: ReadonlyRpcToolName;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    additionalProperties: false;
    required?: string[];
  };
}> = [
  { name: "openclaw_health", description: "Gateway health snapshot (read-only).", inputSchema: { type: "object", properties: { verbose: { type: "boolean" }, timeoutMs: { type: "integer", minimum: 1000, maximum: 120000 } }, additionalProperties: false } },
  { name: "openclaw_status", description: "OpenClaw status family summary.", inputSchema: { type: "object", properties: { type: { enum: ["default", "deep", "usage", "all"] } }, additionalProperties: false } },
  { name: "openclaw_logs", description: "Bounded gateway logs with redaction.", inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 5000 }, maxBytes: { type: "integer", minimum: 1, maximum: 1000000 }, follow: { type: "boolean" }, intervalMs: { type: "integer", minimum: 100, maximum: 60000 }, format: { enum: ["default", "json", "plain"] }, localTime: { type: "boolean" } }, additionalProperties: false } },
  { name: "openclaw_gateway_probe", description: "Gateway reachability and RPC probe diagnostics.", inputSchema: { type: "object", properties: { requireRpc: { type: "boolean" }, deep: { type: "boolean" }, noProbe: { type: "boolean" }, timeoutMs: { type: "integer", minimum: 500, maximum: 120000 } }, additionalProperties: false } },
  { name: "openclaw_gateway_usage_cost", description: "Usage-cost summaries from session logs.", inputSchema: { type: "object", properties: { days: { type: "integer", minimum: 1, maximum: 3650 } }, additionalProperties: false } },
  { name: "openclaw_doctor", description: "Read-only diagnostics summary (no repair).", inputSchema: { type: "object", properties: { deep: { type: "boolean" }, noWorkspaceSuggestions: { type: "boolean" } }, additionalProperties: false } },
  { name: "openclaw_channels_list", description: "Configured channel accounts.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "openclaw_channels_status", description: "Channel runtime status, optionally with probes. Uses gateway RPC method channels.status.", inputSchema: { type: "object", properties: { probe: { type: "boolean" }, timeoutMs: { type: "integer", minimum: 500, maximum: 120000 } }, additionalProperties: false } },
  { name: "openclaw_channels_logs", description: "Bounded filtered channel logs with redaction. Uses gateway RPC method logs.tail filtered by channel.", inputSchema: { type: "object", properties: { channel: { type: "string", minLength: 1 }, lines: { type: "integer", minimum: 1, maximum: 5000 } }, additionalProperties: false } },
  { name: "openclaw_models_status", description: "Model/provider auth status (gateway RPC method models.authStatus; probe=true refreshes it). With probe=true and probeProvider it also runs a live connection check through models.probe, one call per entry of probeProfileIds (none: the provider without a profile), probeTimeoutMs becomes its timeout (the gateway clamps it to 5000..60000 ms). Without probeProvider, probe=true only refreshes and the result says that a live probe needs probeProvider. probeConcurrency and probeMaxTokens are refused: the gateway fixes the concurrency at 2 and takes no token limit.", inputSchema: { type: "object", properties: { check: { type: "boolean" }, probe: { type: "boolean" }, probeProvider: { type: "string", minLength: 1 }, probeProfileIds: { type: "array", items: { type: "string" }, maxItems: 50 }, probeTimeoutMs: { type: "integer", minimum: 1000, maximum: 120000 }, probeConcurrency: { type: "integer", minimum: 1, maximum: 32 }, probeMaxTokens: { type: "integer", minimum: 1, maximum: 32000 }, agentId: { type: "string", minLength: 1 } }, additionalProperties: false } },
  { name: "openclaw_models_list", description: "List available models. Uses gateway RPC method models.list.", inputSchema: { type: "object", properties: { agentId: { type: "string", minLength: 1 } }, additionalProperties: false } },
  { name: "openclaw_models_aliases_list", description: "List model aliases derived from config.get.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "openclaw_models_fallbacks_list", description: "List model fallbacks derived from config.get.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "openclaw_config_get", description: "Read one config path (secret paths blocked). Uses gateway RPC method config.get.", inputSchema: { type: "object", properties: { path: { type: "string", minLength: 1 } }, required: ["path"], additionalProperties: false } },
  { name: "openclaw_config_file", description: "Active config file path derived from config.get.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "openclaw_config_validate", description: "Read-only config validation result derived from config.get.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "openclaw_config_schema", description: "Full config schema. Uses gateway RPC method config.schema.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "openclaw_approvals_get", description: "Effective exec approvals snapshot. Uses gateway RPC methods exec.approvals.get / exec.approvals.node.get.", inputSchema: { type: "object", properties: { target: { enum: ["local", "gateway", "node"] }, node: { type: "string", minLength: 1 } }, additionalProperties: false } },
  { name: "openclaw_devices_list", description: "Pending and paired devices (tokens redacted). Uses gateway RPC method device.pair.list.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "openclaw_nodes_list", description: "Node list with optional filters. Uses gateway RPC methods node.list and node.pair.list.", inputSchema: { type: "object", properties: { connectedOnly: { type: "boolean" }, lastConnected: { type: "string", minLength: 1 } }, additionalProperties: false } },
  { name: "openclaw_nodes_pending", description: "Pending node pairing requests. Uses gateway RPC method node.pair.list.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "openclaw_nodes_status", description: "Node status view with optional filters. Uses gateway RPC methods node.list and node.pair.list.", inputSchema: { type: "object", properties: { connectedOnly: { type: "boolean" }, lastConnected: { type: "string", minLength: 1 } }, additionalProperties: false } },
  { name: "openclaw_skills_check", description: "Skill readiness check derived from skills.status RPC.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "openclaw_system_presence", description: "Current gateway system presence entries. Uses gateway RPC method system-presence.", inputSchema: { type: "object", properties: {}, additionalProperties: false } }
];

function asObject(value: unknown): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : {};
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readBoolean(args: JsonObject, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error(`arguments.${key} must be a boolean`);
  return value;
}

function readString(args: JsonObject, key: string, required = false): string | undefined {
  const value = args[key];
  if (value === undefined) {
    if (required) throw new Error(`arguments.${key} is required`);
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`arguments.${key} must be a non-empty string`);
  }
  return value;
}

function readInteger(args: JsonObject, key: string, min: number, max: number): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value)) throw new Error(`arguments.${key} must be an integer`);
  if (value < min || value > max) throw new Error(`arguments.${key} must be between ${min} and ${max}`);
  return value;
}

function readStringArray(args: JsonObject, key: string, maxItems: number): string[] | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new Error(`arguments.${key} must be an array of strings`);
  }
  if (value.length > maxItems) throw new Error(`arguments.${key} must contain at most ${maxItems} entries`);
  return value as string[];
}

function parseDurationMs(raw?: string): number | undefined {
  if (!raw) return undefined;
  const match = raw.trim().match(/^(\d+)(ms|s|m|h|d)$/i);
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const factor = unit === "ms" ? 1 : unit === "s" ? 1_000 : unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000;
  return amount * factor;
}

function isNodeConnected(entry: JsonObject): boolean {
  // Different gateway/runtime versions expose connectivity as connected/online/status.
  return entry.connected === true || entry.online === true || entry.status === "connected";
}

// Credential shapes a log line or a free-text field can carry. The sandbox
// reads gateway logs and config text through this bridge, so every token
// format of a service the gateway talks to is removed from free text, not
// only under a secret-named key. Measured 2026-09-28: the former rule caught
// only Bearer and sk- values, and a Telegram token (digits:secret) passed.
const TOKEN_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  // Telegram bot token, also inside api.telegram.org/bot<token>/ URLs
  /\d{6,12}:[A-Za-z0-9_-]{30,}/g,
  // Slack bot, user, app and configuration tokens
  /\bx(?:ox[abposre]|app)-[A-Za-z0-9-]{10,}/g,
  // GitHub classic and fine-grained tokens
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
  // Discord bot token: base64 user id, timestamp, HMAC
  /\b[MNO][A-Za-z0-9_-]{17,30}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{27,}/g,
  // JSON Web Tokens
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  // Google API keys
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  // Notion integration tokens
  /\b(?:secret|ntn)_[A-Za-z0-9]{30,}/g,
  // OpenAI, Anthropic, OpenRouter and similar sk- keys
  /\bsk-[A-Za-z0-9_-]{12,}/g
];
// a value after a secret-named key in text: botToken=…, "apiKey":"…", password: …
const KEY_VALUE_PATTERN =
  /((?:token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|credential)["']?\s*[:=]\s*["']?)([^\s"',;&}]{6,})/gi;
// user:password@ in URLs
const URL_CREDENTIAL_PATTERN = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s/@]+@/gi;

// exact values this process holds itself (the gateway token); they are
// removed whatever their shape
const SECRET_VALUES = new Set<string>();

// the representations in which a value reaches a text: as it is, percent-encoded
// in an address, and escaped for a JSON string once and twice (a JSON text
// inside a JSON string field); the longest is replaced first, so that the
// escaped form is removed whole and no backslash of it stays behind
function secretRepresentations(secret: string): string[] {
  const escapeOnce = JSON.stringify(secret).slice(1, -1);
  const escapeTwice = JSON.stringify(escapeOnce).slice(1, -1);
  return [secret, encodeURIComponent(secret), escapeOnce, escapeTwice];
}

// one pass over the text, so that a replacement is never searched again
let secretPattern: RegExp | undefined;
let secretForms: string[] = [];

/** every value that is registered is removed whatever its length: the gateway token has no minimum length */
export function registerSecretValue(value: string | undefined): void {
  if (!value || value.trim().length === 0 || SECRET_VALUES.has(value)) return;
  SECRET_VALUES.add(value);
  const texts = [...new Set([...SECRET_VALUES].flatMap(secretRepresentations))].filter((text) => text.length > 0).sort((a, b) => b.length - a.length);
  secretForms = texts;
  secretPattern = new RegExp(texts.map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
}

export const __testing = {
  /** a test registers its own secrets; none of an earlier test stays */
  resetSecrets(): void {
    SECRET_VALUES.clear();
    secretPattern = undefined;
    secretForms = [];
  }
};

function redactString(value: string): string {
  let out = value;
  if (secretPattern) out = out.replace(secretPattern, "[REDACTED]");
  out = out.replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, "Bearer [REDACTED]");
  // Basic authentication: the value after an Authorization header, or any base64-looking word (with a digit, +, / or =) after «Basic»
  out = out.replace(/(authorization["']?\s*[:=]\s*["']?)Basic\s+[^\s"',;}]+/gi, "$1Basic [REDACTED]");
  out = out.replace(/\bBasic\s+(?=[A-Za-z0-9+/_-]*[0-9+/=])[A-Za-z0-9+/_=-]{6,}/g, "Basic [REDACTED]");
  out = out.replace(URL_CREDENTIAL_PATTERN, "$1[REDACTED]@");
  out = out.replace(KEY_VALUE_PATTERN, (match, prefix: string, secret: string) => (secret === "[REDACTED]" ? match : `${prefix}[REDACTED]`));
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, "[REDACTED]");
  return out;
}

/** the text with every secret value and credential shape removed */
export function redactText(value: string): string {
  return redactString(value);
}

// the values under these keys are the public ids of jobs, runs, sessions and devices
const PUBLIC_ID_KEY = /^(?:id|sessionKey|[A-Za-z]*Id)$/;

/**
 * A public id stays unless it is a registered secret as a whole or contains a
 * secret of six or more characters. A shorter secret, such as one character,
 * would otherwise destroy every id that happens to contain it.
 */
function redactPublicId(value: string): string {
  const hit = secretForms.some((form) => (form.length >= 6 ? value.includes(form) : value === form));
  return hit ? redactString(value) : value;
}

/**
 * A field name that holds a credential: password, api key, secret, access or
 * refresh token and the like. A counter such as inputTokens or totalTokens is no
 * credential, so it is no name here; SECRET_KEY_RE, which matches any «token»,
 * serves the readonly tools, whose answers it masks whole.
 */
function isCredentialKey(key: string): boolean {
  const name = key.toLowerCase().replace(/[_-]/g, "");
  return (
    /(?:password|passwd|passphrase|secret|apikey|accesskey|privatekey|credential|cookie)s?$/.test(name) ||
    /(?:authorization|bearer|signature)$/.test(name) ||
    name.endsWith("token")
  );
}

/**
 * A JSON value without secrets. The whole value of a credential field, of
 * whatever type and depth, is masked (only null stays); in any other field the
 * string values are redacted, a public id by the id rule. Keys, numbers
 * outside credential fields and the structure stay.
 */
function redactJsonValues(value: unknown, key?: string): unknown {
  if (key !== undefined && isCredentialKey(key) && value !== null) return "[REDACTED]";
  if (typeof value === "string") return key !== undefined && PUBLIC_ID_KEY.test(key) ? redactPublicId(value) : redactString(value);
  if (Array.isArray(value)) return value.map((entry) => redactJsonValues(entry, key));
  if (isObject(value)) {
    const out: JsonObject = {};
    for (const [name, child] of Object.entries(value)) out[name] = redactJsonValues(child, name);
    return out;
  }
  return value;
}

/**
 * The text of a tool answer without secrets. A JSON object or array is
 * decoded, a credential-named field is masked whole whatever its type, the
 * string values of every other field are redacted, and it is serialised again,
 * so that no secret, whatever its length, can change a key or the structure.
 * Any other text is redacted as text.
 */
export function redactOutput(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return redactString(text);
  }
  if (typeof parsed !== "object" || parsed === null) return redactString(text);
  return JSON.stringify(redactJsonValues(parsed), null, 2);
}

/** a value under a secret-named key is masked; a string under the key of a public id keeps its id unless it holds a secret as the id rule says */
export function redactSensitive(value: unknown, key?: string): unknown {
  if (typeof value === "string") return key !== undefined && PUBLIC_ID_KEY.test(key) ? redactPublicId(value) : redactString(value);
  // Arrays are bounded intentionally to prevent unbounded payload growth in diagnostics responses.
  if (Array.isArray(value)) return value.slice(0, MAX_ARRAY_ELEMENTS_FOR_REDACTION).map((entry) => redactSensitive(entry, key));
  if (isObject(value)) {
    const out: JsonObject = {};
    for (const [name, child] of Object.entries(value)) {
      out[name] = SECRET_KEY_RE.test(name) ? "[REDACTED]" : redactSensitive(child, name);
    }
    return out;
  }
  return value;
}

export function isReadonlyRpcToolName(value: string): value is ReadonlyRpcToolName {
  return TOOL_NAMES.includes(value as ReadonlyRpcToolName);
}

export function validateReadonlyRpcToolArguments(toolName: ReadonlyRpcToolName, rawArguments: unknown): JsonObject {
  const args = asObject(rawArguments);
  switch (toolName) {
    case "openclaw_health":
      readBoolean(args, "verbose");
      readInteger(args, "timeoutMs", 1_000, 120_000);
      break;
    case "openclaw_status": {
      const type = readString(args, "type");
      if (type && !["default", "deep", "usage", "all"].includes(type)) {
        throw new Error("arguments.type must be one of: default, deep, usage, all");
      }
      break;
    }
    case "openclaw_logs": {
      readInteger(args, "limit", 1, 5_000);
      readInteger(args, "maxBytes", 1, 1_000_000);
      readBoolean(args, "follow");
      if (readInteger(args, "intervalMs", 100, 60_000) !== undefined) {
        throw new Error("arguments.intervalMs sets the polling interval of follow mode, which this gateway does not support over MCP");
      }
      const format = readString(args, "format");
      if (format && !["default", "json", "plain"].includes(format)) {
        throw new Error("arguments.format must be one of: default, json, plain");
      }
      readBoolean(args, "localTime");
      break;
    }
    case "openclaw_gateway_probe":
      readBoolean(args, "requireRpc");
      readBoolean(args, "deep");
      readBoolean(args, "noProbe");
      readInteger(args, "timeoutMs", 500, 120_000);
      break;
    case "openclaw_gateway_usage_cost":
      readInteger(args, "days", 1, 3650);
      break;
    case "openclaw_doctor":
      readBoolean(args, "deep");
      readBoolean(args, "noWorkspaceSuggestions");
      break;
    case "openclaw_channels_status":
      readBoolean(args, "probe");
      readInteger(args, "timeoutMs", 500, 120_000);
      break;
    case "openclaw_channels_logs":
      readString(args, "channel");
      readInteger(args, "lines", 1, 5000);
      break;
    case "openclaw_models_status":
      readBoolean(args, "check");
      readBoolean(args, "probe");
      readString(args, "probeProvider");
      readStringArray(args, "probeProfileIds", 50);
      readInteger(args, "probeTimeoutMs", 1_000, 120_000);
      readInteger(args, "probeConcurrency", 1, 32);
      readInteger(args, "probeMaxTokens", 1, 32_000);
      readString(args, "agentId");
      for (const [key, reason] of Object.entries(UNSUPPORTED_MODELS_STATUS_PROBE_OPTIONS)) {
        if (args[key] !== undefined) {
          throw new Error(`arguments.${key} is not supported: ${reason}`);
        }
      }
      if ((args.probeProfileIds as string[] | undefined)?.some((id) => id.trim().length === 0)) {
        throw new Error("arguments.probeProfileIds must not contain a blank entry");
      }
      for (const key of ["probeProvider", "probeProfileIds", "probeTimeoutMs"] as const) {
        if (args[key] !== undefined && args.probe !== true) {
          throw new Error(`arguments.${key} takes effect only with probe=true`);
        }
      }
      for (const key of ["probeProfileIds", "probeTimeoutMs"] as const) {
        if (args[key] !== undefined && args.probeProvider === undefined) {
          throw new Error(`arguments.${key} needs arguments.probeProvider`);
        }
      }
      break;
    case "openclaw_models_list":
      readString(args, "agentId");
      break;
    case "openclaw_config_get":
      readString(args, "path", true);
      break;
    case "openclaw_approvals_get": {
      const target = readString(args, "target");
      if (target && !["local", "gateway", "node"].includes(target)) {
        throw new Error("arguments.target must be one of: local, gateway, node");
      }
      if (target === "node") readString(args, "node", true);
      break;
    }
    case "openclaw_nodes_list":
    case "openclaw_nodes_status":
      readBoolean(args, "connectedOnly");
      readString(args, "lastConnected");
      break;
    default:
      break;
  }
  return args;
}

function mapGatewayError(toolName: string, error: unknown): never {
  if (error instanceof GatewayRpcError) {
    if (error.kind === "capability") throw new McpError(ErrorCode.InternalError, `${toolName} is not supported by the current gateway capability`);
    if (error.kind === "timeout") throw new McpError(ErrorCode.InternalError, `Gateway timeout for ${toolName}: ${error.message}`);
    if (error.kind === "auth") throw new McpError(ErrorCode.InternalError, `Gateway auth failure for ${toolName}: ${error.message}`);
    throw new McpError(ErrorCode.InternalError, `Gateway RPC failure for ${toolName}: ${error.message}`);
  }
  throw new McpError(ErrorCode.InternalError, error instanceof Error ? error.message : String(error));
}

async function rpc(gatewayConfig: GatewayConfig, toolName: string, method: string, params: JsonObject, timeoutMs: number, deviceIdentity?: DeviceIdentity): Promise<unknown> {
  try {
    return await callGatewayRpc(gatewayConfig, method, params, timeoutMs, deviceIdentity);
  } catch (error) {
    mapGatewayError(toolName, error);
  }
}

function getPathValue(root: unknown, path: string): unknown {
  const parts = path.replace(/\[(\d+)\]/g, ".$1").split(".").map((part) => part.trim()).filter(Boolean);
  let current: unknown = root;
  for (const part of parts) {
    if (/^\d+$/.test(part)) {
      const index = Number(part);
      if (!Array.isArray(current) || index < 0 || index >= current.length) return undefined;
      current = current[index];
      continue;
    }
    if (!isObject(current)) return undefined;
    current = current[part];
  }
  return current;
}

/**
 * logs.tail returns the lines of the log file; `openclaw logs` formats them
 * itself, so they are formatted here the way it does without a terminal: the
 * default and `plain` print each line as time, level, subsystem and message,
 * `json` turns each into a record. The time is in the local time zone unless
 * localTime is false, which is the CLI's --utc.
 */
function formatLogTail(payload: unknown, format: string | undefined, localTime: boolean): unknown {
  if (!isObject(payload) || !Array.isArray(payload.lines)) return payload;
  if (format === "json") return { ...payload, lines: payload.lines.map((line) => jsonLogLine(String(line))) };
  return { ...payload, lines: payload.lines.map((line) => plainLogLine(String(line), localTime)) };
}

function ensureSafeConfigPath(path: string): void {
  const sensitive = path
    .split(/[.\[\]]+/)
    .filter(Boolean)
    .some((part) => SECRET_KEY_RE.test(part));
  if (sensitive) throw new McpError(ErrorCode.InvalidParams, "Secret-bearing config paths are blocked");
}

export async function runReadonlyRpcToolWithArguments(
  toolName: ReadonlyRpcToolName,
  args: JsonObject,
  gatewayConfig: GatewayConfig,
  deviceIdentity?: DeviceIdentity
): Promise<string> {
  try {
    switch (toolName) {
      case "openclaw_health": {
        const payload = await rpc(gatewayConfig, toolName, "health", { probe: args.verbose === true }, (args.timeoutMs as number | undefined) ?? 12_000, deviceIdentity);
        return JSON.stringify(redactSensitive(payload), null, 2);
      }
      case "openclaw_status": {
        const type = (args.type as string | undefined) ?? "default";
        const status = await rpc(gatewayConfig, toolName, "status", {}, 15_000, deviceIdentity);
        const result: JsonObject = { type, status: redactSensitive(status) };
        if (type === "deep" || type === "all") {
          result.channels = redactSensitive(await rpc(gatewayConfig, toolName, "channels.status", { probe: true, timeoutMs: 10_000 }, 20_000, deviceIdentity));
        }
        if (type === "usage" || type === "all") {
          result.usage = redactSensitive(await rpc(gatewayConfig, toolName, "usage.status", {}, 20_000, deviceIdentity));
        }
        return JSON.stringify(result, null, 2);
      }
      case "openclaw_logs": {
        if (args.follow === true) {
          throw new McpError(ErrorCode.InvalidParams, "openclaw_logs follow mode is not supported over MCP in this gateway");
        }
        const payload = await rpc(
          gatewayConfig,
          toolName,
          "logs.tail",
          { limit: (args.limit as number | undefined) ?? 200, maxBytes: (args.maxBytes as number | undefined) ?? 250_000 },
          12_000,
          deviceIdentity
        );
        return JSON.stringify(redactSensitive(formatLogTail(payload, args.format as string | undefined, args.localTime !== false)), null, 2);
      }
      case "openclaw_gateway_probe": {
        const timeoutMs = (args.timeoutMs as number | undefined) ?? 10_000;
        const noProbe = args.noProbe === true;
        const result: JsonObject = { timeoutMs, noProbe };
        if (!noProbe) {
          try {
            result.health = redactSensitive(await rpc(gatewayConfig, toolName, "health", {}, timeoutMs, deviceIdentity));
            result.status = redactSensitive(await rpc(gatewayConfig, toolName, "status", {}, timeoutMs, deviceIdentity));
            result.rpcOk = true;
          } catch (error) {
            result.rpcOk = false;
            result.rpcError = error instanceof Error ? error.message : String(error);
            if (args.requireRpc === true) throw error;
          }
        }
        if (args.deep === true) {
          try {
            result.config = redactSensitive(await rpc(gatewayConfig, toolName, "config.get", {}, timeoutMs, deviceIdentity));
          } catch (error) {
            result.configError = error instanceof Error ? error.message : String(error);
          }
        }
        return JSON.stringify(result, null, 2);
      }
      case "openclaw_gateway_usage_cost":
        return JSON.stringify(redactSensitive(await rpc(gatewayConfig, toolName, "usage.cost", { days: (args.days as number | undefined) ?? 30 }, 20_000, deviceIdentity)), null, 2);
      case "openclaw_doctor": {
        const result: JsonObject = {
          health: redactSensitive(await rpc(gatewayConfig, toolName, "health", { probe: true }, 15_000, deviceIdentity)),
          status: redactSensitive(await rpc(gatewayConfig, toolName, "status", {}, 15_000, deviceIdentity))
        };
        if (args.deep === true) {
          result.channels = redactSensitive(await rpc(gatewayConfig, toolName, "channels.status", { probe: true, timeoutMs: 10_000 }, 20_000, deviceIdentity));
        }
        return JSON.stringify(result, null, 2);
      }
      case "openclaw_channels_list": {
        const config = asObject(await rpc(gatewayConfig, toolName, "config.get", {}, 12_000, deviceIdentity));
        const parsed = asObject(config.parsed);
        const channels = asObject(parsed.channels);
        return JSON.stringify(
          redactSensitive({
            total: Object.keys(channels).length,
            channels
          }),
          null,
          2
        );
      }
      case "openclaw_channels_status":
        return JSON.stringify(
          redactSensitive(
            await rpc(
              gatewayConfig,
              toolName,
              "channels.status",
              { probe: args.probe === true, timeoutMs: (args.timeoutMs as number | undefined) ?? 10_000 },
              20_000,
              deviceIdentity
            )
          ),
          null,
          2
        );
      case "openclaw_channels_logs": {
        const linesLimit = (args.lines as number | undefined) ?? 200;
        const fetchLimit = Math.min(5000, Math.max(200, linesLimit * CHANNEL_LOGS_FETCH_OVERSAMPLING_FACTOR));
        const fetchMaxBytes = Math.min(
          1_000_000,
          Math.max(100_000, linesLimit * CHANNEL_LOGS_FETCH_OVERSAMPLING_FACTOR * CHANNEL_LOGS_BYTES_PER_LINE_ESTIMATE)
        );
        const payload = asObject(await rpc(gatewayConfig, toolName, "logs.tail", { limit: fetchLimit, maxBytes: fetchMaxBytes }, 12_000, deviceIdentity));
        const channel = typeof args.channel === "string" ? args.channel : "all";
        const lines = Array.isArray(payload.lines) ? payload.lines : [];
        const filtered = lines
          .map((line) => String(line))
          .filter((line) => channel === "all" || line.includes(`gateway/channels/${channel}`))
          .slice(-linesLimit);
        return JSON.stringify(redactSensitive({ channel, lines: filtered, returned: filtered.length }), null, 2);
      }
      case "openclaw_models_status": {
        const status = await rpc(
          gatewayConfig,
          toolName,
          "models.authStatus",
          { refresh: args.probe === true, ...(typeof args.agentId === "string" ? { agentId: args.agentId } : {}) },
          20_000,
          deviceIdentity
        );
        const result: JsonObject = { status: redactSensitive(status) };
        if (args.probe === true) {
          if (typeof args.probeProvider !== "string") {
            result.probe = { note: NO_PROBE_PROVIDER_NOTE };
          } else {
            // models.probe checks one provider, and one profile at most, per call
            // no list, or an empty one, is no profile filter: one call for the provider
            const listed = (args.probeProfileIds as string[] | undefined) ?? [];
            const profileIds: Array<string | undefined> = listed.length > 0 ? listed : [undefined];
            const timeoutMs = args.probeTimeoutMs as number | undefined;
            const probes: JsonObject[] = [];
            const deadlineMs = modelsProbeDeadlineMs(timeoutMs);
            for (const profileId of profileIds) {
              let answer: unknown;
              try {
                answer = await callGatewayRpc(
                  gatewayConfig,
                  "models.probe",
                  {
                    provider: args.probeProvider,
                    ...(profileId !== undefined ? { profileId } : {}),
                    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
                    ...(typeof args.agentId === "string" ? { agentId: args.agentId } : {})
                  },
                  deadlineMs,
                  deviceIdentity
                );
              } catch (error) {
                if (error instanceof GatewayRpcError && error.kind === "timeout") {
                  throw new McpError(
                    ErrorCode.InternalError,
                    `models.probe did not answer within ${deadlineMs} ms: probeTimeoutMs is the timeout of each target and the gateway checks two targets at a time; ` +
                      "OPENCLAW_MODELS_PROBE_MAX_TARGETS and OPENCLAW_MODELS_PROBE_MARGIN_MS set the deadline of the call"
                  );
                }
                mapGatewayError(toolName, error);
              }
              probes.push({ ...(profileId !== undefined ? { profileId } : {}), ...asObject(redactSensitive(answer)) });
            }
            result.probe = { provider: args.probeProvider, probes };
          }
        }
        if (args.check === true) {
          const providers = Array.isArray((status as JsonObject).providers) ? ((status as JsonObject).providers as unknown[]) : [];
          const bad = providers.filter((entry) => {
            const p = asObject(entry);
            const s = p.status;
            return s === "missing" || s === "expired";
          }).length;
          result.check = { ok: bad === 0, failingProviders: bad };
        }
        return JSON.stringify(result, null, 2);
      }
      case "openclaw_models_list":
        return JSON.stringify(
          redactSensitive(
            await rpc(gatewayConfig, toolName, "models.list", typeof args.agentId === "string" ? { agentId: args.agentId } : {}, 35_000, deviceIdentity)
          ),
          null,
          2
        );
      case "openclaw_models_aliases_list":
      case "openclaw_models_fallbacks_list": {
        const config = asObject(await rpc(gatewayConfig, toolName, "config.get", {}, 12_000, deviceIdentity));
        const parsed = asObject(config.parsed);
        const models = asObject(parsed.models);
        const value = toolName === "openclaw_models_aliases_list" ? models.aliases : models.fallbacks;
        return JSON.stringify(redactSensitive(value ?? (toolName === "openclaw_models_aliases_list" ? {} : [])), null, 2);
      }
      case "openclaw_config_get": {
        const path = String(args.path);
        ensureSafeConfigPath(path);
        const payload = asObject(await rpc(gatewayConfig, toolName, "config.get", {}, 12_000, deviceIdentity));
        const parsed = payload.parsed;
        const value = getPathValue(parsed, path);
        return JSON.stringify(redactSensitive({ path, exists: value !== undefined, value: value ?? null }), null, 2);
      }
      case "openclaw_config_file": {
        const payload = asObject(await rpc(gatewayConfig, toolName, "config.get", {}, 12_000, deviceIdentity));
        return JSON.stringify({ path: payload.path ?? null, exists: payload.exists === true }, null, 2);
      }
      case "openclaw_config_validate": {
        const payload = asObject(await rpc(gatewayConfig, toolName, "config.get", {}, 12_000, deviceIdentity));
        return JSON.stringify(redactSensitive({ valid: payload.valid === true, issues: payload.issues ?? [], warnings: payload.warnings ?? [] }), null, 2);
      }
      case "openclaw_config_schema":
        return JSON.stringify(redactSensitive(await rpc(gatewayConfig, toolName, "config.schema", {}, 15_000, deviceIdentity)), null, 2);
      case "openclaw_approvals_get": {
        const target = (args.target as string | undefined) ?? "local";
        if (target === "node") {
          return JSON.stringify(redactSensitive(await rpc(gatewayConfig, toolName, "exec.approvals.node.get", { nodeId: args.node }, 20_000, deviceIdentity)), null, 2);
        }
        if (target === "gateway") {
          return JSON.stringify(redactSensitive(await rpc(gatewayConfig, toolName, "exec.approvals.get", {}, 20_000, deviceIdentity)), null, 2);
        }
        return JSON.stringify({ target: "local", note: "Local approvals are not available through gateway RPC; use target=gateway or target=node." }, null, 2);
      }
      case "openclaw_devices_list":
        return JSON.stringify(redactSensitive(await rpc(gatewayConfig, toolName, "device.pair.list", {}, 15_000, deviceIdentity)), null, 2);
      case "openclaw_nodes_pending": {
        const payload = asObject(await rpc(gatewayConfig, toolName, "node.pair.list", {}, 15_000, deviceIdentity));
        return JSON.stringify(redactSensitive({ pending: payload.pending ?? [] }), null, 2);
      }
      case "openclaw_nodes_list":
      case "openclaw_nodes_status": {
        const connectedOnly = args.connectedOnly === true;
        const sinceMs = parseDurationMs(typeof args.lastConnected === "string" ? args.lastConnected : undefined);
        const now = Date.now();
        const listPayload = asObject(await rpc(gatewayConfig, toolName, "node.list", {}, 15_000, deviceIdentity));
        const pairPayload = asObject(await rpc(gatewayConfig, toolName, "node.pair.list", {}, 15_000, deviceIdentity));
        const nodes = Array.isArray(listPayload.nodes) ? listPayload.nodes.map((entry) => asObject(entry)) : [];
        const paired = Array.isArray(pairPayload.paired) ? pairPayload.paired.map((entry) => asObject(entry)) : [];
        const connectedMap = new Map(nodes.map((entry) => [String(entry.nodeId ?? ""), entry]));
        const pairedByNodeId = new Map(paired.map((entry) => [String(entry.nodeId ?? ""), entry]));
        const filteredPaired = paired.filter((entry) => {
          const nodeId = String(entry.nodeId ?? "");
          const connected = connectedMap.get(nodeId);
          if (connectedOnly && !connected) return false;
          if (sinceMs !== undefined) {
            const last = typeof entry.lastConnectedAt === "number" ? entry.lastConnectedAt : undefined;
            if (last === undefined || now - last > sinceMs) return false;
          }
          return true;
        });
        if (toolName === "openclaw_nodes_status") {
          const filteredNodes = nodes.filter((entry) => {
            const nodeId = String(entry.nodeId ?? "");
            const connected = isNodeConnected(entry);
            if (connectedOnly && !connected) return false;
            if (sinceMs !== undefined) {
              const pairedEntry = pairedByNodeId.get(nodeId);
              const nodeLastConnected =
                typeof entry.lastConnectedAt === "number"
                  ? entry.lastConnectedAt
                  : typeof entry.lastSeenAt === "number"
                    ? entry.lastSeenAt
                    : typeof pairedEntry?.lastConnectedAt === "number"
                      ? pairedEntry.lastConnectedAt
                      : undefined;
              if (nodeLastConnected === undefined || now - nodeLastConnected > sinceMs) return false;
            }
            return true;
          });
          return JSON.stringify(redactSensitive({ ts: listPayload.ts ?? Date.now(), nodes: filteredNodes }), null, 2);
        }
        return JSON.stringify(redactSensitive({ pending: pairPayload.pending ?? [], paired: filteredPaired }), null, 2);
      }
      case "openclaw_skills_check": {
        const payload = asObject(await rpc(gatewayConfig, toolName, "skills.status", {}, 20_000, deviceIdentity));
        const skills = Array.isArray(payload.skills) ? payload.skills.map((entry) => asObject(entry)) : [];
        const ready = skills.filter((entry) => entry.eligible === true).length;
        return JSON.stringify(redactSensitive({ ready, total: skills.length, skills }), null, 2);
      }
      case "openclaw_system_presence":
        return JSON.stringify(redactSensitive(await rpc(gatewayConfig, toolName, "system-presence", {}, 12_000, deviceIdentity)), null, 2);
      default:
        return JSON.stringify({ error: "unsupported tool" }, null, 2);
    }
  } catch (error) {
    if (error instanceof McpError) throw error;
    mapGatewayError(toolName, error);
  }
}
