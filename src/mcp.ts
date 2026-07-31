import { timingSafeEqual } from "node:crypto";
import { randomUUID } from "node:crypto";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { hostHeaderValidation, originValidation, toNodeHandler } from "@modelcontextprotocol/node";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppConfig } from "./config.js";
import type { Dependencies } from "./dependencies.js";
import { formatPrice, requirementSchema } from "./domain.js";

export function registerMcpEndpoint(
  app: FastifyInstance,
  config: AppConfig,
  dependencies: Dependencies,
): () => Promise<void> {
  const handler = createMcpHandler(
    () => createMcpServer(config, dependencies),
    {
      legacy: "reject",
      responseMode: "auto",
      onerror: (error) => app.log.error({ err: error }, "MCP v2 request failed"),
    },
  );
  const nodeHandler = toNodeHandler(handler, {
    onerror: (error) => app.log.error({ err: error }, "MCP Node adapter failed"),
  });
  const validateHost = hostHeaderValidation(config.mcpAllowedHosts);
  const validateOrigin = originValidation(config.mcpAllowedOrigins);

  app.route({
    method: ["GET", "POST", "DELETE"],
    url: "/mcp",
    handler: async (request, reply) => {
      if (!isAuthorized(request.headers.authorization, config.mcpBearerToken)) {
        return reply
          .header("www-authenticate", 'Bearer realm="whatapp-agent-mcp"')
          .code(401)
          .send({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32001, message: "Unauthorized" },
          });
      }

      reply.hijack();
      if (!validateHost(request.raw, reply.raw)) return;
      if (!validateOrigin(request.raw, reply.raw)) return;
      await nodeHandler(
        request.raw as unknown as Parameters<typeof nodeHandler>[0],
        reply.raw as unknown as Parameters<typeof nodeHandler>[1],
        request.body,
      );
    },
  });

  return handler.close;
}

export function createMcpServer(config: AppConfig, dependencies: Dependencies): McpServer {
  const server = new McpServer(
    { name: "whatapp-agent", version: "1.0.0" },
    { capabilities: { tools: { listChanged: false } } },
  );

  server.registerTool(
    "search_products",
    {
      title: "Search products",
      description: "Search the authoritative product catalog before recommending products.",
      inputSchema: z.object({
        query: z.string().default(""),
        category: z.string().optional(),
        maxPriceCents: z.number().int().nonnegative().optional(),
        limit: z.number().int().min(1).max(20).default(5),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, category, maxPriceCents, limit }) => {
      const products = dependencies.store.searchProducts({
        query,
        ...(category ? { category } : {}),
        ...(maxPriceCents === undefined ? {} : { maxPriceCents }),
        limit,
      });
      return toolResult(
        products.map((product) => ({
          id: product.id,
          sku: product.sku,
          name: product.name,
          description: product.description,
          price: formatPrice(product),
          imageUrl: product.imageUrl,
          productUrl: product.productUrl,
        })),
      );
    },
  );

  server.registerTool(
    "simulate_customer_message",
    {
      title: "Simulate customer message",
      description: "Run one customer message through the complete local customer-service workflow.",
      inputSchema: z.object({
        customerId: z.string().min(1),
        text: z.string().min(1).max(4096),
        customerName: z.string().optional(),
        messageId: z.string().optional(),
      }),
      annotations: { readOnlyHint: false, openWorldHint: false },
    },
    async ({ customerId, text, customerName, messageId }) => {
      if (!config.enableSimulator) throw new Error("Simulator is disabled");
      const result = await dependencies.workflow.handleIncoming({
        id: messageId ?? `mcp-${randomUUID()}`,
        customerId,
        text,
        ...(customerName ? { customerName } : {}),
      });
      return toolResult(result);
    },
  );

  server.registerTool(
    "send_whatsapp_text",
    {
      title: "Send WhatsApp text",
      description: "Send one customer-visible WhatsApp text message. This is an external side effect.",
      inputSchema: z.object({
        customerId: z.string().min(1),
        text: z.string().min(1).max(4096),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ customerId, text }) => {
      assertMcpSendAllowed(config);
      const sent = await dependencies.whatsapp.sendText(customerId, text);
      dependencies.store.saveMessage({
        id: sent.id,
        customerId,
        direction: "outbound",
        type: "text",
        body: text,
      });
      return toolResult(sent);
    },
  );

  server.registerTool(
    "send_whatsapp_product",
    {
      title: "Send WhatsApp product",
      description: "Send a product image, authoritative price, and product URL by catalog ID.",
      inputSchema: z.object({
        customerId: z.string().min(1),
        productId: z.string().min(1),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ customerId, productId }) => {
      assertMcpSendAllowed(config);
      const product = dependencies.store.getProduct(productId);
      if (!product) throw new Error(`Unknown product: ${productId}`);
      const sent = await dependencies.whatsapp.sendImage(
        customerId,
        product.imageUrl,
        `${product.name}\n${formatPrice(product)}\n${product.productUrl}`,
      );
      dependencies.store.saveMessage({
        id: sent.id,
        customerId,
        direction: "outbound",
        type: "image",
        body: `${product.name} ${product.productUrl}`,
      });
      return toolResult(sent);
    },
  );

  server.registerTool(
    "save_customer_requirement",
    {
      title: "Save customer requirement",
      description: "Store requirements explicitly provided by a customer.",
      inputSchema: z.object({
        customerId: z.string().min(1),
        useCase: z.string().optional(),
        budget: z.string().optional(),
        quantity: z.string().optional(),
        location: z.string().optional(),
        timeline: z.string().optional(),
        notes: z.string().optional(),
      }),
      annotations: { readOnlyHint: false, openWorldHint: false },
    },
    async ({ customerId, ...fields }) => {
      const requirement = requirementSchema.parse(fields);
      if (Object.keys(requirement).length === 0) {
        throw new Error("At least one requirement field is required");
      }
      return toolResult(dependencies.store.saveRequirement(customerId, requirement));
    },
  );

  server.registerTool(
    "get_customer_context",
    {
      title: "Get customer context",
      description: "Read recent messages, saved requirements, and handoff state for one customer.",
      inputSchema: z.object({ customerId: z.string().min(1) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ customerId }) =>
      toolResult({
        messages: dependencies.store.getRecentMessages(customerId, 50),
        requirements: dependencies.store.getRequirements(customerId),
        handoff: dependencies.store.isHandoffActive(customerId),
      }),
  );

  server.registerTool(
    "set_human_handoff",
    {
      title: "Set human handoff",
      description: "Enable or disable automated replies for one customer conversation.",
      inputSchema: z.object({
        customerId: z.string().min(1),
        enabled: z.boolean(),
        reason: z.string().optional(),
      }),
      annotations: { readOnlyHint: false, openWorldHint: false },
    },
    async ({ customerId, enabled, reason }) => {
      dependencies.store.setHandoff(customerId, enabled, reason);
      return toolResult({ customerId, handoff: enabled });
    },
  );

  return server;
}

function assertMcpSendAllowed(config: AppConfig): void {
  if (config.whatsappTransport !== "mock" && !config.mcpAllowSend) {
    throw new Error("Real MCP sending is disabled. Set MCP_ALLOW_SEND=true after reviewing the action.");
  }
}

function isAuthorized(authorization: string | undefined, expectedToken: string | undefined): boolean {
  if (!expectedToken) return true;
  if (!authorization?.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(authorization.slice("Bearer ".length));
  const expected = Buffer.from(expectedToken);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function toolResult(value: unknown): { content: Array<{ type: "text"; text: string }> } {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}
