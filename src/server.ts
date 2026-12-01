import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError
} from "@modelcontextprotocol/sdk/types.js";
import {
  ALLOWED_HTTP_GATEWAY_OPERATIONS,
  buildHttpInvokePayload,
  GatewayConfig,
  gatewayUrlCredentials,
  httpGatewayUrl,
  isHttpToolName,
  publicGatewayUrl,
  shapeHttpToolResponse,
  validateHttpToolArguments,
  loadGatewayConfig
} from "./commands.js";
import { CRON_RPC_OPERATIONS, isCronToolName, validateCronToolArguments } from "./cron.js";
import { callGatewayRpc, GatewayRpcError } from "./gateway-rpc.js";
import { DeviceIdentity, loadDeviceIdentityFromEnv, loadOrCreateDeviceIdentity } from "./device-identity.js";
import { getToolDefinitions } from "./tools.js";
import {
  buildSkillsRpcParams,
  isSkillsToolName,
  SKILLS_RPC_OPERATIONS,
  shapeSkillsToolResponse,
  validateSkillsToolArguments
} from "./skills.js";
import {
  isReadonlyRpcToolName,
  redactOutput,
  redactText,
  registerSecretValue,
  runReadonlyRpcToolWithArguments,
  validateReadonlyRpcToolArguments
} from "./readonly-rpc-tools.js";
import { isToolDisabled, loadDisabledToolsFromEnv } from "./disabled-tools.js";
import { effectiveListenAddress } from "./listen-address.js";
import { packageVersion } from "./package-version.js";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";

function formatErrorBody(bodyText: string): string {
  const trimmed = bodyText.trim();
  if (!trimmed) {
    return "";
  }

  const maxLength = 500;
  return trimmed.length <= maxLength ? trimmed : `${trimmed.slice(0, maxLength)}...`;
}

function normalizeUnknownResponseBody(body: unknown): string {
  if (body === null || body === undefined) {
    return "(no output)";
  }
  if (typeof body === "string") {
    return body.trim() ? body : "(no output)";
  }
  return JSON.stringify(body, null, 2);
}

function messageSuggestsNotSupported(message: string): boolean {
  const normalized = message.toLowerCase();
  return (
    normalized.includes("endpoint_disabled") ||
    normalized.includes("tool_not_allowlisted") ||
    normalized.includes("not supported") ||
    normalized.includes("not found")
  );
}

function parseGatewayErrorMessage(bodyText: string): string {
  const trimmed = bodyText.trim();
  if (!trimmed) {
    return "";
  }

  try {
    const parsed = JSON.parse(trimmed) as {
      error?: { message?: unknown; code?: unknown; type?: unknown };
      message?: unknown;
    };

    const errorCode = typeof parsed.error?.code === "string" ? parsed.error.code : undefined;
    const errorType = typeof parsed.error?.type === "string" ? parsed.error.type : undefined;
    const errorMessage =
      parsed.error?.message && typeof parsed.error.message === "string"
        ? parsed.error.message
        : parsed.message && typeof parsed.message === "string"
          ? parsed.message
          : undefined;

    return [errorCode, errorType, errorMessage].filter(Boolean).join(": ");
  } catch {
    return formatErrorBody(trimmed);
  }
}

function isGatewayCapabilityError(status: number, details: string): boolean {
  if ([404, 405, 501].includes(status)) {
    return true;
  }

  return messageSuggestsNotSupported(details);
}

export async function runAllowedTool(toolName: string, gatewayConfig: GatewayConfig, deviceIdentity?: DeviceIdentity): Promise<string> {
  return runAllowedToolWithArguments(toolName, {}, gatewayConfig, new Set(), deviceIdentity);
}

/**
 * The one boundary every tool answer and every tool error passes before it
 * leaves for the sandbox: the gateway token and every credential shape are
 * removed from the text, whichever path produced it.
 */
export async function runAllowedToolWithArguments(
  toolName: string,
  toolArguments: unknown,
  gatewayConfig: GatewayConfig,
  disabledTools: ReadonlySet<string> = new Set(),
  deviceIdentity?: DeviceIdentity
): Promise<string> {
  registerSecretValue(gatewayConfig.token);
  for (const credential of gatewayUrlCredentials(gatewayConfig.baseUrl)) registerSecretValue(credential);
  try {
    return redactOutput(await dispatchTool(toolName, toolArguments, gatewayConfig, disabledTools, deviceIdentity));
  } catch (error: unknown) {
    if (error instanceof Error) {
      error.message = redactText(error.message);
    }
    throw error;
  }
}

async function dispatchTool(
  toolName: string,
  toolArguments: unknown,
  gatewayConfig: GatewayConfig,
  disabledTools: ReadonlySet<string>,
  deviceIdentity?: DeviceIdentity
): Promise<string> {
  if (isToolDisabled(toolName, disabledTools)) {
    throw new McpError(ErrorCode.InvalidParams, `Tool disabled by DISABLE_TOOLS: ${toolName}`);
  }

  if (!isHttpToolName(toolName) && !isCronToolName(toolName) && !isSkillsToolName(toolName) && !isReadonlyRpcToolName(toolName)) {
    throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${toolName}`);
  }

  if (isReadonlyRpcToolName(toolName)) {
    let validatedArguments: Record<string, unknown>;
    try {
      validatedArguments = validateReadonlyRpcToolArguments(toolName, toolArguments);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new McpError(ErrorCode.InvalidParams, `${toolName} validation failed: ${message}`);
    }
    return await runReadonlyRpcToolWithArguments(toolName, validatedArguments, gatewayConfig, deviceIdentity);
  }

  if (isCronToolName(toolName)) {
    const operation = CRON_RPC_OPERATIONS[toolName];
    let params: Record<string, unknown>;
    try {
      params = validateCronToolArguments(toolName, toolArguments);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new McpError(ErrorCode.InvalidParams, `Validation mismatch: ${message}`);
    }

    try {
      const payload = await callGatewayRpc(gatewayConfig, operation.method, params, operation.timeoutMs, deviceIdentity);
      return normalizeUnknownResponseBody(payload);
    } catch (error: unknown) {
      if (error instanceof GatewayRpcError) {
        if (error.kind === "capability") {
          throw new McpError(
            ErrorCode.InternalError,
            `${toolName} is not supported by the current Gateway RPC capability`
          );
        }
        if (error.kind === "auth") {
          throw new McpError(ErrorCode.InternalError, `Gateway auth failure: ${error.message}`);
        }
        if (error.kind === "timeout") {
          throw new McpError(ErrorCode.InternalError, `Gateway transport timeout: ${error.message}`);
        }
        if (error.kind === "protocol") {
          throw new McpError(ErrorCode.InternalError, `Gateway protocol failure: ${error.message}`);
        }
        throw new McpError(ErrorCode.InternalError, `Gateway transport failure: ${error.message}`);
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new McpError(ErrorCode.InternalError, `Gateway request failed: ${message}`);
    }
  }

  if (isSkillsToolName(toolName)) {
    const operation = SKILLS_RPC_OPERATIONS[toolName];
    let params: Record<string, unknown>;
    let validatedArguments: Record<string, unknown>;
    try {
      validatedArguments = validateSkillsToolArguments(toolName, toolArguments);
      params = buildSkillsRpcParams(toolName, validatedArguments);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new McpError(ErrorCode.InvalidParams, `Validation mismatch: ${message}`);
    }

    try {
      const payload = await callGatewayRpc(gatewayConfig, operation.method, params, operation.timeoutMs, deviceIdentity);
      return shapeSkillsToolResponse(toolName, payload, validatedArguments);
    } catch (error: unknown) {
      if (error instanceof GatewayRpcError) {
        if (error.kind === "capability") {
          throw new McpError(
            ErrorCode.InternalError,
            `${toolName} is not supported by the current Gateway RPC capability`
          );
        }
        if (error.kind === "auth") {
          throw new McpError(ErrorCode.InternalError, `Gateway auth failure: ${error.message}`);
        }
        if (error.kind === "timeout") {
          throw new McpError(ErrorCode.InternalError, `Gateway transport timeout: ${error.message}`);
        }
        if (error.kind === "protocol") {
          throw new McpError(ErrorCode.InternalError, `Gateway protocol failure: ${error.message}`);
        }
        throw new McpError(ErrorCode.InternalError, `Gateway transport failure: ${error.message}`);
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new McpError(ErrorCode.InternalError, `Gateway request failed: ${message}`);
    }
  }

  const operation = ALLOWED_HTTP_GATEWAY_OPERATIONS[toolName];
  let validatedHttpArguments: Record<string, unknown>;
  try {
    validatedHttpArguments = validateHttpToolArguments(toolName, toolArguments);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new McpError(ErrorCode.InvalidParams, `Validation mismatch: ${message}`);
  }

  const method = operation.requestKind === "check" ? "GET" : "POST";
  const url = httpGatewayUrl(operation.requestKind === "check" ? "/healthz" : "/tools/invoke", gatewayConfig.baseUrl);
  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), operation.timeoutMs);

  try {
    let body: string | undefined;
    if (operation.requestKind === "invoke") {
      body = JSON.stringify(buildHttpInvokePayload(toolName, validatedHttpArguments));
    }

    const response = await fetch(url, {
      method,
      headers: {
        Accept: "application/json, text/plain;q=0.9, */*;q=0.8",
        ...(operation.requestKind === "invoke" ? { "Content-Type": "application/json" } : {}),
        Authorization: `Bearer ${gatewayConfig.token}`
      },
      ...(body ? { body } : {}),
      signal: abortController.signal
    });

    const responseText = await response.text();
    const gatewayMessage = parseGatewayErrorMessage(responseText);

    if (!response.ok) {
      if (isGatewayCapabilityError(response.status, gatewayMessage)) {
        throw new McpError(
          ErrorCode.InternalError,
          `${toolName} is not supported by the current Gateway API`
        );
      }

      const suffix = gatewayMessage ? `: ${gatewayMessage}` : "";
      throw new McpError(
        ErrorCode.InternalError,
        `Gateway request failed (${response.status} ${response.statusText})${suffix}`
      );
    }

    // Some gateways return HTTP 200 with a structured error payload for unsupported tools.
    if (messageSuggestsNotSupported(gatewayMessage)) {
      throw new McpError(
        ErrorCode.InternalError,
        `${toolName} is not supported by the current Gateway API`
      );
    }

    return shapeHttpToolResponse(toolName, response, responseText, validatedHttpArguments);
  } catch (error: unknown) {
    if (error instanceof McpError) {
      throw error;
    }

    if (error instanceof Error && error.name === "AbortError") {
      throw new McpError(
        ErrorCode.InternalError,
        `Gateway request timed out after ${operation.timeoutMs}ms`
      );
    }

    const message = error instanceof Error ? error.message : String(error);
    throw new McpError(ErrorCode.InternalError, `Gateway request failed: ${message}`);
  } finally {
    clearTimeout(timeout);
  }
}

let serverVersion: string | undefined;

export function createMcpServer(gatewayConfig: GatewayConfig, disabledTools: ReadonlySet<string>, deviceIdentity: DeviceIdentity): Server {
  const server = new Server(
    {
      name: "openclaw-mcp-gateway",
      version: (serverVersion ??= packageVersion())
    },
    {
      capabilities: {
        tools: {}
      }
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: getToolDefinitions(disabledTools)
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;

    if (isToolDisabled(toolName, disabledTools)) {
      throw new McpError(ErrorCode.InvalidParams, `Tool disabled by DISABLE_TOOLS: ${toolName}`);
    }

    if (!isHttpToolName(toolName) && !isCronToolName(toolName) && !isSkillsToolName(toolName) && !isReadonlyRpcToolName(toolName)) {
      throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${toolName}`);
    }

    try {
      const output = await runAllowedToolWithArguments(
        toolName,
        request.params.arguments,
        gatewayConfig,
        disabledTools,
        deviceIdentity
      );
      return {
        content: [
          {
            type: "text",
            text: output
          }
        ]
      };
    } catch (error: unknown) {
      // Validation errors (InvalidParams) propagate as MCP protocol errors so
      // the client can distinguish them from gateway-level failures. All other
      // errors (gateway capability, auth, timeout, protocol) are returned as
      // tool isError responses so the caller receives structured error content
      // rather than a raw MCP exception.
      if (error instanceof McpError && error.code === ErrorCode.InvalidParams) {
        throw error;
      }
      const message =
        error instanceof McpError
          ? error.message
          : error instanceof Error
            ? error.message
            : String(error);
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: message
          }
        ]
      };
    }
  });

  return server;
}

function respondJson(res: ServerResponse, statusCode: number, body: Record<string, unknown>): void {
  res.writeHead(statusCode, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

export interface HealthReport {
  ok: true;
  status: "ready" | "waiting for gateway";
  gateway: { url: string; reachable: boolean; detail: string };
}

const GATEWAY_PROBE_TIMEOUT_MS = 3000;

function failureCause(error: unknown): string {
  const cause = error instanceof Error ? (error as Error & { cause?: unknown }).cause : undefined;
  const code = cause && typeof cause === "object" && "code" in cause ? String((cause as { code: unknown }).code) : "";
  if (code) return code;
  if (error instanceof Error && error.name === "TimeoutError") return `no answer within ${GATEWAY_PROBE_TIMEOUT_MS}ms`;
  return error instanceof Error ? error.message : String(error);
}

/**
 * State of this bridge for the image's HEALTHCHECK. The bridge itself is
 * healthy whenever it answers; whether the OpenClaw gateway behind it answers
 * is reported beside it, so that a gateway still starting reads «waiting for
 * gateway» and a bridge that does not answer at all reads as broken.
 */
export async function healthReport(gatewayConfig: GatewayConfig): Promise<HealthReport> {
  for (const credential of gatewayUrlCredentials(gatewayConfig.baseUrl)) registerSecretValue(credential);
  const url = httpGatewayUrl("/healthz", gatewayConfig.baseUrl).toString();
  const shownUrl = publicGatewayUrl(gatewayConfig.baseUrl);
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(GATEWAY_PROBE_TIMEOUT_MS) });
    await response.body?.cancel();
    return { ok: true, status: "ready", gateway: { url: shownUrl, reachable: true, detail: `HTTP ${response.status}` } };
  } catch (error: unknown) {
    return {
      ok: true,
      status: "waiting for gateway",
      gateway: { url: shownUrl, reachable: false, detail: redactText(`not reachable: ${failureCause(error)}`) }
    };
  }
}

// the log names every change of the gateway's reachability once, so that a
// task that stays in «Starting» says why
let lastGatewayDetail: string | undefined;

function logGatewayChange(report: HealthReport): void {
  const line = report.gateway.reachable ? "reachable" : report.gateway.detail;
  if (line === lastGatewayDetail) return;
  lastGatewayDetail = line;
  console.error(`OpenClaw MCP Gateway: gateway ${report.gateway.url} ${line}`);
}

async function handleMcpHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  gatewayConfig: GatewayConfig,
  disabledTools: ReadonlySet<string>,
  deviceIdentity: DeviceIdentity
): Promise<void> {
  const requestUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

  if (requestUrl.pathname === "/healthz" && req.method === "GET") {
    const report = await healthReport(gatewayConfig);
    logGatewayChange(report);
    respondJson(res, 200, { ...report });
    return;
  }

  if (requestUrl.pathname !== "/") {
    respondJson(res, 404, { error: "not_found", message: "Unknown endpoint" });
    return;
  }

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined
  });
  const server = createMcpServer(gatewayConfig, disabledTools, deviceIdentity);

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res);
  } finally {
    await transport.close();
    await server.close();
  }
}

export async function main(): Promise<void> {
  console.error("OpenClaw MCP Gateway: starting");
  const gatewayConfig = loadGatewayConfig();
  console.error(`OpenClaw MCP Gateway: gateway ${publicGatewayUrl(gatewayConfig.baseUrl)}, token loaded`);
  // the bridge's own gateway token has no recognisable shape, so it is
  // removed by its exact value from everything returned to the sandbox
  registerSecretValue(gatewayConfig.token);
  const disabledTools = loadDisabledToolsFromEnv();
  const { host, port } = effectiveListenAddress();

  // Load the stable device identity.  Check the OPENCLAW_DEVICE_IDENTITY env
  // var first (used in E2E tests where the identity is pre-generated and
  // injected alongside the matching OPENCLAW_DEVICE_PAIRING on the Gateway).
  // Fall back to the file-based identity for production deployments.
  const deviceIdentity =
    loadDeviceIdentityFromEnv() ??
    loadOrCreateDeviceIdentity(process.env.OPENCLAW_DEVICE_FILE?.trim() || "/run/openclaw/device.json");
  console.error(`OpenClaw MCP Gateway: device id ${deviceIdentity.deviceId.slice(0, 16)}…`);

  const httpServer = createServer((req, res) => {
    void handleMcpHttpRequest(req, res, gatewayConfig, disabledTools, deviceIdentity).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`HTTP request handling failed: ${message}`);

      if (!res.headersSent) {
        respondJson(res, 500, {
          error: "internal_error",
          message: "Internal server error"
        });
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, host, () => resolve());
  });

  console.error(`OpenClaw MCP Gateway listening on http://${host}:${port}`);
}

const entryPoint = process.argv[1];
const isDirectRun = typeof entryPoint === "string" && pathToFileURL(entryPoint).href === import.meta.url;

if (isDirectRun) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to start server: ${message}`);
    process.exit(1);
  });
}
