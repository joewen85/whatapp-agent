import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { testConfig } from "./helpers.js";

describe("configuration", () => {
  it("provides runnable local defaults", () => {
    const config = testConfig();
    expect(config.aiProvider).toBe("mock");
    expect(config.whatsappTransport).toBe("mock");
    expect(config.databasePath).toBe(":memory:");
  });

  it("requires provider credentials in live modes", () => {
    expect(() =>
      parseConfig(
        {
          NODE_ENV: "development",
          AI_PROVIDER: "openai",
          WHATSAPP_TRANSPORT: "cloud",
        },
        process.cwd(),
      ),
    ).toThrow(/OPENAI_API_KEY/);
  });

  it("supports WhatsApp Web.js without Cloud API credentials", () => {
    const config = parseConfig(
      {
        NODE_ENV: "development",
        AI_PROVIDER: "mock",
        WHATSAPP_TRANSPORT: "webjs",
        WHATSAPP_WEBJS_SESSION_PATH: "./sessions/webjs",
        WHATSAPP_WEBJS_CLIENT_ID: "sales-agent",
      },
      "/project",
    );
    expect(config.whatsappTransport).toBe("webjs");
    expect(config.whatsappWebJsSessionPath).toBe("/project/sessions/webjs");
    expect(config.whatsappWebJsClientId).toBe("sales-agent");
  });

  it("requires MCP authentication in production", () => {
    expect(() =>
      parseConfig(
        {
          NODE_ENV: "production",
          ENABLE_SIMULATOR: "false",
          AI_PROVIDER: "mock",
          WHATSAPP_TRANSPORT: "mock",
        },
        process.cwd(),
      ),
    ).toThrow(/MCP_BEARER_TOKEN/);
  });
});
