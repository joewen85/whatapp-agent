import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { createDependencies, type Dependencies } from "../src/dependencies.js";
import { MockWhatsAppClient } from "../src/whatsapp.js";
import { modernMcpBody, modernMcpHeaders, testConfig } from "./helpers.js";

const apps: FastifyInstance[] = [];
afterEach(async () => {
  while (apps.length > 0) await apps.pop()!.close();
});

async function setup(overrides: NodeJS.ProcessEnv = {}): Promise<{
  app: FastifyInstance;
  dependencies: Dependencies;
}> {
  const config = testConfig(overrides);
  const dependencies = createDependencies(config, process.cwd());
  const app = buildApp(config, dependencies);
  apps.push(app);
  await app.ready();
  return { app, dependencies };
}

describe("HTTP and MCP v2", () => {
  it("runs the simulator and webhook verification", async () => {
    const { app } = await setup();
    const verify = await app.inject({
      method: "GET",
      url: "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=change-me&hub.challenge=ok",
    });
    expect(verify.statusCode).toBe(200);
    expect(verify.body).toBe("ok");

    const simulated = await app.inject({
      method: "POST",
      url: "/api/simulate",
      payload: { from: "1001", text: "需要逆变器，预算6000" },
    });
    expect(simulated.statusCode).toBe(200);
    expect(simulated.json().status).toBe("processed");
  });

  it("accepts webhook work into the durable queue", async () => {
    const { app, dependencies } = await setup();
    const response = await app.inject({
      method: "POST",
      url: "/webhooks/whatsapp",
      payload: {
        object: "whatsapp_business_account",
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [
                    {
                      id: "wamid-queued",
                      from: "2001",
                      timestamp: "1785420000",
                      type: "text",
                      text: { body: "需要逆变器" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ accepted: 1, duplicates: 0 });
    await expect.poll(() => (dependencies.whatsapp as MockWhatsAppClient).sent.length).toBe(2);
  });

  it("serves stateless MCP 2026-07-28 without session headers", async () => {
    const { app } = await setup();
    const list = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: modernMcpHeaders("tools/list"),
      payload: modernMcpBody("tools/list"),
    });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.headers["mcp-session-id"]).toBeUndefined();
    expect(list.json().result.tools.map((tool: { name: string }) => tool.name)).toContain(
      "search_products",
    );

    const call = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: modernMcpHeaders("tools/call", "search_products"),
      payload: modernMcpBody("tools/call", {
        name: "search_products",
        arguments: { query: "逆变器", limit: 2 },
      }),
    });
    expect(call.statusCode).toBe(200);
    expect(call.headers["mcp-session-id"]).toBeUndefined();
    expect(call.json().result.content[0].text).toContain("demo-solar-inverter-5kw");
  });

  it("rejects legacy handshakes and enforces bearer authentication", async () => {
    const { app } = await setup({ MCP_BEARER_TOKEN: "0123456789abcdef" });
    const unauthorized = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: modernMcpHeaders("tools/list"),
      payload: modernMcpBody("tools/list"),
    });
    expect(unauthorized.statusCode).toBe(401);

    const legacy = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        host: "localhost",
        authorization: "Bearer 0123456789abcdef",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      payload: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "old", version: "1" } },
      },
    });
    expect(legacy.statusCode).not.toBe(200);
    expect(legacy.body).toContain("Unsupported protocol version");
  });
});
