export interface ListenAddress {
  host: string;
  port: number;
}

/** the host and port the server listens on; the server and the image's health check read them through this one rule */
export function effectiveListenAddress(env: NodeJS.ProcessEnv = process.env): ListenAddress {
  const rawPort = env.OPENCLAW_MCP_PORT?.trim();
  let port = 4000;
  if (rawPort) {
    port = Number.parseInt(rawPort, 10);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error("OPENCLAW_MCP_PORT must be an integer between 1 and 65535");
    }
  }
  return { host: env.OPENCLAW_MCP_HOST?.trim() || "0.0.0.0", port };
}

/** the address the health check asks: where the server listens, a wildcard host as its loopback address */
export function healthUrl(env: NodeJS.ProcessEnv = process.env): string {
  const { host, port } = effectiveListenAddress(env);
  const target = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "[::1]" : host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `http://${target}:${port}/healthz`;
}
