import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { IncomingMessage, OutboundMessage } from "./domain.js";

export type WhatsAppConnectionState =
  | "ready"
  | "idle"
  | "starting"
  | "awaiting_qr"
  | "authenticated"
  | "disconnected"
  | "failed"
  | "stopped";

export interface WhatsAppClientStatus {
  transport: "mock" | "cloud" | "webjs";
  state: WhatsAppConnectionState;
  lastError?: string;
}

export type IncomingMessageHandler = (message: IncomingMessage) => void | Promise<void>;

export interface WhatsAppClient {
  sendText(to: string, text: string): Promise<OutboundMessage>;
  sendImage(to: string, imageUrl: string, caption?: string): Promise<OutboundMessage>;
  start(handler?: IncomingMessageHandler): void;
  stop(): Promise<void>;
  getStatus(): WhatsAppClientStatus;
}

export interface CloudWhatsAppOptions {
  accessToken: string;
  phoneNumberId: string;
  graphApiVersion: string;
  timeoutMs?: number;
  fetchImplementation?: typeof fetch;
}

const cloudResponseSchema = z.object({
  messages: z.array(z.object({ id: z.string().min(1) })).min(1),
});

export class CloudWhatsAppClient implements WhatsAppClient {
  private readonly fetchImplementation: typeof fetch;
  private readonly timeoutMs: number;
  private readonly endpoint: string;

  constructor(private readonly options: CloudWhatsAppOptions) {
    this.fetchImplementation = options.fetchImplementation ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.endpoint = `https://graph.facebook.com/${options.graphApiVersion}/${options.phoneNumberId}/messages`;
  }

  start(): void {}

  async stop(): Promise<void> {}

  getStatus(): WhatsAppClientStatus {
    return { transport: "cloud", state: "ready" };
  }

  async sendText(to: string, text: string): Promise<OutboundMessage> {
    if (text.length === 0 || text.length > 4096) {
      throw new Error("WhatsApp text messages must contain 1 to 4096 characters");
    }
    const id = await this.send({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: { preview_url: true, body: text },
    });
    return { id, to, type: "text", text };
  }

  async sendImage(to: string, imageUrl: string, caption?: string): Promise<OutboundMessage> {
    const parsedUrl = z.url().parse(imageUrl);
    const safeCaption = caption?.slice(0, 1024);
    const image: { link: string; caption?: string } = { link: parsedUrl };
    if (safeCaption) {
      image.caption = safeCaption;
    }
    const id = await this.send({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "image",
      image,
    });
    return {
      id,
      to,
      type: "image",
      imageUrl: parsedUrl,
      ...(safeCaption ? { caption: safeCaption } : {}),
    };
  }

  private async send(payload: unknown): Promise<string> {
    const response = await this.fetchImplementation(this.endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.options.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const responseText = await response.text();
    if (!response.ok) {
      // Blind retries can duplicate customer-visible messages when Meta accepted a timed-out request.
      throw new Error(`WhatsApp Cloud API ${response.status}: ${responseText.slice(0, 1000)}`);
    }

    const parsed: unknown = JSON.parse(responseText);
    const result = cloudResponseSchema.parse(parsed);
    return result.messages[0]!.id;
  }
}

export class MockWhatsAppClient implements WhatsAppClient {
  readonly sent: OutboundMessage[] = [];

  start(): void {}

  async stop(): Promise<void> {}

  getStatus(): WhatsAppClientStatus {
    return { transport: "mock", state: "ready" };
  }

  async sendText(to: string, text: string): Promise<OutboundMessage> {
    const message: OutboundMessage = {
      id: `mock-${randomUUID()}`,
      to,
      type: "text",
      text,
    };
    this.sent.push(message);
    return message;
  }

  async sendImage(to: string, imageUrl: string, caption?: string): Promise<OutboundMessage> {
    const message: OutboundMessage = {
      id: `mock-${randomUUID()}`,
      to,
      type: "image",
      imageUrl,
      ...(caption ? { caption } : {}),
    };
    this.sent.push(message);
    return message;
  }

  clear(): void {
    this.sent.length = 0;
  }
}
