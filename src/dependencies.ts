import { resolve } from "node:path";
import type { AppConfig } from "./config.js";
import {
  createOpenAiResponsesClient,
  MockCustomerAgent,
  OpenAiCustomerAgent,
  type CustomerAgent,
} from "./agent.js";
import { SqliteStore } from "./store.js";
import {
  CloudWhatsAppClient,
  MockWhatsAppClient,
  type WhatsAppClient,
} from "./whatsapp.js";
import { WhatsAppWebJsClient } from "./whatsapp-webjs.js";
import { CustomerServiceWorkflow } from "./workflow.js";

export interface Dependencies {
  store: SqliteStore;
  whatsapp: WhatsAppClient;
  agent: CustomerAgent;
  workflow: CustomerServiceWorkflow;
}

export function createDependencies(config: AppConfig, projectRoot: string): Dependencies {
  const store = new SqliteStore(config.databasePath);
  if (config.seedDemoProducts && store.listProducts().length === 0) {
    store.importProductsFromFile(resolve(projectRoot, "data/products.example.json"));
  }

  let whatsapp: WhatsAppClient;
  switch (config.whatsappTransport) {
    case "cloud":
      whatsapp = new CloudWhatsAppClient({
          accessToken: config.whatsappAccessToken!,
          phoneNumberId: config.whatsappPhoneNumberId!,
          graphApiVersion: config.whatsappGraphApiVersion!,
        });
      break;
    case "webjs":
      whatsapp = new WhatsAppWebJsClient({
        sessionPath: config.whatsappWebJsSessionPath,
        clientId: config.whatsappWebJsClientId,
        headless: config.whatsappWebJsHeadless,
        noSandbox: config.whatsappWebJsNoSandbox,
        readyTimeoutMs: config.whatsappWebJsReadyTimeoutMs,
        ...(config.whatsappWebJsChromePath
          ? { chromePath: config.whatsappWebJsChromePath }
          : {}),
        ...(config.whatsappWebJsProxyUrl ? { proxyUrl: config.whatsappWebJsProxyUrl } : {}),
      });
      break;
    default:
      whatsapp = new MockWhatsAppClient();
  }

  const agent: CustomerAgent =
    config.aiProvider === "openai"
      ? new OpenAiCustomerAgent(
          createOpenAiResponsesClient(config.openaiApiKey!),
          store,
          {
            model: config.openaiModel,
            maxToolRounds: config.openaiMaxToolRounds,
          },
        )
      : new MockCustomerAgent(store);

  return {
    store,
    whatsapp,
    agent,
    workflow: new CustomerServiceWorkflow(store, agent, whatsapp),
  };
}
