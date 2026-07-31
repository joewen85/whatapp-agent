import Fastify, { LogController } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AppConfig } from "./config.js";
import type { Dependencies } from "./dependencies.js";
import { extractIncomingMessages, verifyWebhookSignature } from "./webhook.js";
import { InboundWorker } from "./worker.js";
import { registerMcpEndpoint } from "./mcp.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

const verificationQuery = z.object({
  "hub.mode": z.string(),
  "hub.verify_token": z.string(),
  "hub.challenge": z.string(),
});

const simulatorBody = z.object({
  from: z.string().min(1),
  name: z.string().min(1).optional(),
  text: z.string().min(1).max(4096),
  messageId: z.string().min(1).optional(),
});

export function buildApp(config: AppConfig, dependencies: Dependencies) {
  const logger =
    config.nodeEnv === "test"
      ? false
      : config.nodeEnv === "development"
        ? {
            level: config.logLevel,
            transport: { target: "pino-pretty", options: { colorize: true } },
          }
        : { level: config.logLevel };
  const app = Fastify({
    logger,
    logController: new LogController({
      disableRequestLogging: config.nodeEnv === "production",
    }),
  });
  const worker = new InboundWorker(dependencies.store, dependencies.workflow, {
    onError: (error, messageId, attempts) =>
      app.log.error({ err: error, messageId, attempts }, "Queued WhatsApp workflow failed"),
  });
  const closeMcp = registerMcpEndpoint(app, config, dependencies);

  app.removeContentTypeParser("application/json");
  app.addContentTypeParser(
    "application/json",
    { parseAs: "buffer" },
    (request, body, done) => {
      const rawBody = Buffer.isBuffer(body) ? body : Buffer.from(body);
      request.rawBody = rawBody;
      try {
        done(null, JSON.parse(rawBody.toString("utf8")) as unknown);
      } catch (error) {
        done(error as Error);
      }
    },
  );

  app.get("/health", async () => ({
    status: "ok",
    aiProvider: config.aiProvider,
    whatsappTransport: config.whatsappTransport,
    whatsapp: dependencies.whatsapp.getStatus(),
    queue: dependencies.store.getInboundQueueStats(),
  }));

  app.get("/webhooks/whatsapp", async (request, reply) => {
    if (config.whatsappTransport === "webjs") {
      return reply.code(404).send({ error: "Cloud API webhook is disabled in webjs mode" });
    }
    const query = verificationQuery.safeParse(request.query);
    if (
      !query.success ||
      query.data["hub.mode"] !== "subscribe" ||
      query.data["hub.verify_token"] !== config.whatsappVerifyToken
    ) {
      return reply.code(403).send({ error: "Webhook verification failed" });
    }
    return reply.type("text/plain").send(query.data["hub.challenge"]);
  });

  app.post("/webhooks/whatsapp", async (request, reply) => {
    if (config.whatsappTransport === "webjs") {
      return reply.code(404).send({ error: "Cloud API webhook is disabled in webjs mode" });
    }
    if (config.whatsappTransport === "cloud" && config.whatsappVerifySignature) {
      const signature = request.headers["x-hub-signature-256"];
      if (
        typeof signature !== "string" ||
        !config.whatsappAppSecret ||
        !request.rawBody ||
        !verifyWebhookSignature(
          request.rawBody,
          signature,
          config.whatsappAppSecret,
        )
      ) {
        return reply.code(401).send({ error: "Invalid webhook signature" });
      }
    }

    const messages = extractIncomingMessages(request.body);
    const accepted = dependencies.store.enqueueInboundMessages(messages);
    return reply.code(200).send({ accepted, duplicates: messages.length - accepted });
  });

  if (config.enableSimulator) {
    app.post("/api/simulate", async (request, reply) => {
      const body = simulatorBody.parse(request.body);
      const result = await dependencies.workflow.handleIncoming({
        id: body.messageId ?? `sim-${randomUUID()}`,
        customerId: body.from,
        text: body.text,
        ...(body.name ? { customerName: body.name } : {}),
      });
      return reply.send(result);
    });
  }

  app.addHook("onClose", async () => {
    try {
      await dependencies.whatsapp.stop();
    } finally {
      await worker.stop();
      await closeMcp();
      dependencies.store.close();
    }
  });

  app.addHook("onReady", async () => {
    worker.start();
    dependencies.whatsapp.start((message) => {
      const accepted = dependencies.store.enqueueInboundMessages([message]);
      if (accepted === 0) {
        app.log.debug({ messageId: message.id }, "Ignored duplicate WhatsApp Web.js message");
      }
    });
  });

  return app;
}
