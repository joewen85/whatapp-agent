import { formatPrice, type AgentReply, type IncomingMessage, type OutboundMessage } from "./domain.js";
import type { CustomerAgent } from "./agent.js";
import type { SqliteStore } from "./store.js";
import type { WhatsAppClient } from "./whatsapp.js";

export interface WorkflowResult {
  status: "processed" | "duplicate" | "handoff_active";
  reply?: AgentReply;
  outbound: OutboundMessage[];
}

export class CustomerServiceWorkflow {
  constructor(
    private readonly store: SqliteStore,
    private readonly agent: CustomerAgent,
    private readonly whatsapp: WhatsAppClient,
  ) {}

  async handleIncoming(message: IncomingMessage): Promise<WorkflowResult> {
    if (!this.store.claimInboundMessage(message.id)) {
      return { status: "duplicate", outbound: [] };
    }

    try {
      this.store.upsertContact(message.customerId, message.customerName);
      this.store.saveMessage({
        id: message.id,
        customerId: message.customerId,
        direction: "inbound",
        type: "text",
        body: message.text,
        ...(message.timestamp
          ? { createdAt: new Date(Number(message.timestamp) * 1000).toISOString() }
          : {}),
      });

      if (this.store.isHandoffActive(message.customerId)) {
        this.store.completeInboundMessage(message.id);
        return { status: "handoff_active", outbound: [] };
      }

      const history = this.store
        .getRecentMessages(message.customerId)
        .filter((entry) => entry.id !== message.id);
      const reply = await this.agent.respond({
        customerId: message.customerId,
        message: message.text,
        history,
      });

      const outbound: OutboundMessage[] = [];
      for (const productId of reply.productIds) {
        const product = this.store.getProduct(productId);
        if (!product) continue;
        const actionKey = `${message.id}:product:${product.id}`;
        if (!this.store.claimOutboundAction(actionKey)) continue;
        try {
          const sent = await this.whatsapp.sendImage(
            message.customerId,
            product.imageUrl,
            `${product.name}\n${formatPrice(product)}\n${product.productUrl}`,
          );
          outbound.push(sent);
          this.store.saveMessage({
            id: sent.id,
            customerId: message.customerId,
            direction: "outbound",
            type: "image",
            body: `${product.name} ${product.productUrl}`,
          });
          this.store.completeOutboundAction(actionKey, sent.id);
        } catch (error) {
          this.store.failOutboundAction(actionKey, errorMessage(error));
          throw error;
        }
      }

      const replyActionKey = `${message.id}:reply`;
      if (this.store.claimOutboundAction(replyActionKey)) {
        try {
          const sent = await this.whatsapp.sendText(message.customerId, reply.reply);
          outbound.push(sent);
          this.store.saveMessage({
            id: sent.id,
            customerId: message.customerId,
            direction: "outbound",
            type: "text",
            body: reply.reply,
          });
          this.store.completeOutboundAction(replyActionKey, sent.id);
        } catch (error) {
          this.store.failOutboundAction(replyActionKey, errorMessage(error));
          throw error;
        }
      }

      if (reply.handoff) {
        this.store.setHandoff(
          message.customerId,
          true,
          reply.handoffReason ?? "Agent requested handoff",
        );
      }
      this.store.completeInboundMessage(message.id);
      return { status: "processed", reply, outbound };
    } catch (error) {
      this.store.failInboundMessage(message.id, errorMessage(error));
      throw error;
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown workflow error";
}
