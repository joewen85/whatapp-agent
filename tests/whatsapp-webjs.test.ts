import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IncomingMessage } from "../src/domain.js";
import {
  normalizeWebJsChatId,
  WhatsAppWebJsClient,
} from "../src/whatsapp-webjs.js";

class FakeWebJsClient extends EventEmitter {
  initialized = false;
  destroyed = false;
  readonly sent: Array<{ to: string; content: unknown; options: unknown }> = [];

  constructor(private readonly initializeError?: Error) {
    super();
  }

  async initialize(): Promise<void> {
    this.initialized = true;
    if (this.initializeError) throw this.initializeError;
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
  }

  async sendMessage(to: string, content: unknown, options?: unknown) {
    this.sent.push({ to, content, options });
    return { id: { _serialized: `sent-${this.sent.length}` } };
  }
}

const clients: WhatsAppWebJsClient[] = [];
afterEach(async () => {
  while (clients.length > 0) await clients.pop()!.stop();
});

function setup() {
  const fake = new FakeWebJsClient();
  const renderedQr: string[] = [];
  const client = new WhatsAppWebJsClient({
    sessionPath: "/tmp/whatapp-agent-test-session",
    clientId: "test-client",
    headless: true,
    noSandbox: false,
    readyTimeoutMs: 1_000,
    clientFactory: () => fake as never,
    mediaFactory: (mimetype, data, filename, filesize) =>
      ({ mimetype, data, filename, filesize }) as never,
    qrRenderer: (value) => renderedQr.push(value),
    log: () => {},
    fetchImplementation: vi.fn(async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "image/png", "content-length": "3" },
      }),
    ) as typeof fetch,
  });
  clients.push(client);
  return { client, fake, renderedQr };
}

describe("WhatsAppWebJsClient", () => {
  it("starts, renders QR state, and forwards only direct inbound messages", async () => {
    const { client, fake, renderedQr } = setup();
    const inbound: IncomingMessage[] = [];
    client.start((message) => {
      inbound.push(message);
    });
    expect(fake.initialized).toBe(true);

    fake.emit("qr", "qr-value");
    expect(client.getStatus().state).toBe("awaiting_qr");
    expect(renderedQr).toEqual(["qr-value"]);

    fake.emit("authenticated");
    fake.emit("ready");
    expect(client.getStatus()).toEqual({ transport: "webjs", state: "ready" });

    fake.emit("message", message({ id: "in-1", from: "8613800000000@c.us", body: "需要报价" }));
    fake.emit("message", message({ id: "group", from: "100@g.us", body: "群消息" }));
    fake.emit("message", message({ id: "mine", fromMe: true, body: "自己发送" }));

    await expect.poll(() => inbound).toEqual([
      {
        id: "in-1",
        customerId: "8613800000000@c.us",
        customerName: "Test Customer",
        text: "需要报价",
        timestamp: "1785420000",
      },
    ]);
  });

  it("sends normalized text and downloaded product media after ready", async () => {
    const { client, fake } = setup();
    client.start();
    fake.emit("ready");

    const text = await client.sendText("+86 138-0000-0000", "您好");
    const image = await client.sendImage(
      "8613800000000@c.us",
      "https://example.com/product.png",
      "产品说明",
    );

    expect(text).toMatchObject({ id: "sent-1", type: "text", text: "您好" });
    expect(image).toMatchObject({ id: "sent-2", type: "image", caption: "产品说明" });
    expect(fake.sent[0]).toMatchObject({ to: "8613800000000@c.us", content: "您好" });
    expect(fake.sent[1]).toMatchObject({
      to: "8613800000000@c.us",
      content: { mimetype: "image/png", filename: "product.png", filesize: 3 },
    });
  });

  it("normalizes phone numbers and preserves supported chat IDs", () => {
    expect(normalizeWebJsChatId("+1 (202) 555-0100")).toBe("12025550100@c.us");
    expect(normalizeWebJsChatId("123@lid")).toBe("123@lid");
    expect(() => normalizeWebJsChatId("not-a-number")).toThrow(/phone number/);
  });

  it("recreates the browser after a transient network change", async () => {
    const first = new FakeWebJsClient(new Error("net::ERR_NETWORK_CHANGED"));
    const second = new FakeWebJsClient();
    let created = 0;
    const client = new WhatsAppWebJsClient({
      sessionPath: "/tmp/whatapp-agent-test-retry",
      clientId: "retry-client",
      headless: true,
      noSandbox: false,
      readyTimeoutMs: 1_000,
      initializeRetries: 1,
      initializeRetryDelayMs: 1,
      clientFactory: () => (created++ === 0 ? first : second) as never,
      qrRenderer: () => {},
      log: () => {},
    });
    clients.push(client);

    client.start();
    await expect.poll(() => second.initialized).toBe(true);
    second.emit("ready");
    expect(first.destroyed).toBe(true);
    expect(client.getStatus().state).toBe("ready");
  });
});

function message(overrides: {
  id: string;
  from?: string;
  fromMe?: boolean;
  body: string;
}) {
  const { id, body, ...fields } = overrides;
  return {
    fromMe: false,
    isStatus: false,
    broadcast: false,
    from: "8613800000000@c.us",
    ...fields,
    body,
    timestamp: 1785420000,
    id: { _serialized: id },
    getContact: async () => ({ pushname: "Test Customer" }),
  };
}
