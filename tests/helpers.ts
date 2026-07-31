import type { AppConfig } from "../src/config.js";
import { parseConfig } from "../src/config.js";

export function testConfig(overrides: NodeJS.ProcessEnv = {}): AppConfig {
  return parseConfig(
    {
      NODE_ENV: "test",
      DATABASE_PATH: ":memory:",
      AI_PROVIDER: "mock",
      WHATSAPP_TRANSPORT: "mock",
      WHATSAPP_VERIFY_SIGNATURE: "false",
      ENABLE_SIMULATOR: "true",
      SEED_DEMO_PRODUCTS: "true",
      MCP_ALLOWED_HOSTS: "localhost,127.0.0.1,[::1]",
      MCP_ALLOWED_ORIGINS: "localhost,127.0.0.1,[::1]",
      ...overrides,
    },
    process.cwd(),
  );
}

export function modernMcpBody(
  method: string,
  params: Record<string, unknown> = {},
  id = 1,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method,
    params: {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": {
          name: "whatapp-agent-tests",
          version: "1.0.0",
        },
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    },
  };
}

export function modernMcpHeaders(method: string, name?: string): Record<string, string> {
  return {
    host: "localhost",
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
    ...(name ? { "mcp-name": name } : {}),
  };
}
