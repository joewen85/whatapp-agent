import { resolve } from "node:path";
import { z } from "zod";

const booleanValue = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

const configSchema = z
  .object({
    nodeEnv: z.enum(["development", "test", "production"]).default("development"),
    host: z.string().default("0.0.0.0"),
    port: z.coerce.number().int().min(1).max(65535).default(3000),
    logLevel: z.string().default("info"),
    databasePath: z.string().default("./data/whatapp-agent.sqlite"),
    seedDemoProducts: booleanValue.default(true),
    aiProvider: z.enum(["mock", "openai"]).default("mock"),
    openaiApiKey: z.string().optional(),
    openaiModel: z.string().min(1).default("gpt-5.6-terra"),
    openaiMaxToolRounds: z.coerce.number().int().min(1).max(12).default(6),
    whatsappTransport: z.enum(["mock", "cloud", "webjs"]).default("mock"),
    whatsappAccessToken: z.string().optional(),
    whatsappPhoneNumberId: z.string().optional(),
    whatsappGraphApiVersion: z.string().regex(/^v\d+\.\d+$/).optional(),
    whatsappVerifyToken: z.string().min(1).default("change-me"),
    whatsappAppSecret: z.string().optional(),
    whatsappVerifySignature: booleanValue.default(true),
    whatsappWebJsSessionPath: z.string().default("./data/whatsapp-webjs"),
    whatsappWebJsClientId: z.string().regex(/^[A-Za-z0-9_-]+$/).default("customer-service"),
    whatsappWebJsHeadless: booleanValue.default(true),
    whatsappWebJsNoSandbox: booleanValue.default(false),
    whatsappWebJsReadyTimeoutMs: z.coerce.number().int().min(1_000).max(600_000).default(120_000),
    whatsappWebJsChromePath: z.string().optional(),
    whatsappWebJsProxyUrl: z.url().optional(),
    enableSimulator: booleanValue.default(true),
    mcpBearerToken: z.string().min(16).optional(),
    mcpAllowedHosts: z.array(z.string().min(1)).default(["localhost", "127.0.0.1", "[::1]"]),
    mcpAllowedOrigins: z.array(z.string().min(1)).default(["localhost", "127.0.0.1", "[::1]"]),
    mcpAllowSend: booleanValue.default(false),
  })
  .superRefine((config, context) => {
    if (config.aiProvider === "openai" && !config.openaiApiKey) {
      context.addIssue({
        code: "custom",
        path: ["openaiApiKey"],
        message: "OPENAI_API_KEY is required when AI_PROVIDER=openai",
      });
    }

    if (config.whatsappTransport === "cloud") {
      const required: Array<[keyof typeof config, string]> = [
        ["whatsappAccessToken", "WHATSAPP_ACCESS_TOKEN"],
        ["whatsappPhoneNumberId", "WHATSAPP_PHONE_NUMBER_ID"],
        ["whatsappGraphApiVersion", "WHATSAPP_GRAPH_API_VERSION"],
      ];
      for (const [key, name] of required) {
        if (!config[key]) {
          context.addIssue({
            code: "custom",
            path: [key],
            message: `${name} is required when WHATSAPP_TRANSPORT=cloud`,
          });
        }
      }
      if (config.whatsappVerifySignature && !config.whatsappAppSecret) {
        context.addIssue({
          code: "custom",
          path: ["whatsappAppSecret"],
          message: "WHATSAPP_APP_SECRET is required when signature verification is enabled",
        });
      }
    }

    if (config.nodeEnv === "production" && config.enableSimulator) {
      context.addIssue({
        code: "custom",
        path: ["enableSimulator"],
        message: "ENABLE_SIMULATOR must be false in production",
      });
    }
    if (config.nodeEnv === "production" && !config.mcpBearerToken) {
      context.addIssue({
        code: "custom",
        path: ["mcpBearerToken"],
        message: "MCP_BEARER_TOKEN with at least 16 characters is required in production",
      });
    }
  });

export type AppConfig = z.infer<typeof configSchema>;

export function parseConfig(
  environment: NodeJS.ProcessEnv,
  projectRoot = process.cwd(),
): AppConfig {
  const config = configSchema.parse({
    nodeEnv: environment.NODE_ENV,
    host: environment.HOST,
    port: environment.PORT,
    logLevel: environment.LOG_LEVEL,
    databasePath: environment.DATABASE_PATH,
    seedDemoProducts: environment.SEED_DEMO_PRODUCTS,
    aiProvider: environment.AI_PROVIDER,
    openaiApiKey: environment.OPENAI_API_KEY || undefined,
    openaiModel: environment.OPENAI_MODEL,
    openaiMaxToolRounds: environment.OPENAI_MAX_TOOL_ROUNDS,
    whatsappTransport: environment.WHATSAPP_TRANSPORT,
    whatsappAccessToken: environment.WHATSAPP_ACCESS_TOKEN || undefined,
    whatsappPhoneNumberId: environment.WHATSAPP_PHONE_NUMBER_ID || undefined,
    whatsappGraphApiVersion: environment.WHATSAPP_GRAPH_API_VERSION || undefined,
    whatsappVerifyToken: environment.WHATSAPP_VERIFY_TOKEN,
    whatsappAppSecret: environment.WHATSAPP_APP_SECRET || undefined,
    whatsappVerifySignature: environment.WHATSAPP_VERIFY_SIGNATURE,
    whatsappWebJsSessionPath: environment.WHATSAPP_WEBJS_SESSION_PATH,
    whatsappWebJsClientId: environment.WHATSAPP_WEBJS_CLIENT_ID,
    whatsappWebJsHeadless: environment.WHATSAPP_WEBJS_HEADLESS,
    whatsappWebJsNoSandbox: environment.WHATSAPP_WEBJS_NO_SANDBOX,
    whatsappWebJsReadyTimeoutMs: environment.WHATSAPP_WEBJS_READY_TIMEOUT_MS,
    whatsappWebJsChromePath: environment.WHATSAPP_WEBJS_CHROME_PATH || undefined,
    whatsappWebJsProxyUrl: environment.WHATSAPP_WEBJS_PROXY_URL || undefined,
    enableSimulator: environment.ENABLE_SIMULATOR,
    mcpBearerToken: environment.MCP_BEARER_TOKEN || undefined,
    mcpAllowedHosts: csv(environment.MCP_ALLOWED_HOSTS),
    mcpAllowedOrigins: csv(environment.MCP_ALLOWED_ORIGINS),
    mcpAllowSend: environment.MCP_ALLOW_SEND,
  });

  return {
    ...config,
    databasePath:
      config.databasePath === ":memory:"
        ? config.databasePath
        : resolve(projectRoot, config.databasePath),
    whatsappWebJsSessionPath: resolve(projectRoot, config.whatsappWebJsSessionPath),
    whatsappWebJsChromePath: config.whatsappWebJsChromePath
      ? resolve(projectRoot, config.whatsappWebJsChromePath)
      : undefined,
  };
}

function csv(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}
