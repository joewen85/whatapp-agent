import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import * as qrcode from "qrcode-terminal";
import WhatsAppWebJs from "whatsapp-web.js";
import type { IncomingMessage, OutboundMessage } from "./domain.js";
import type {
  IncomingMessageHandler,
  WhatsAppClient,
  WhatsAppClientStatus,
  WhatsAppConnectionState,
} from "./whatsapp.js";

type WebJsClient = InstanceType<typeof WhatsAppWebJs.Client>;
type WebJsClientOptions = ConstructorParameters<typeof WhatsAppWebJs.Client>[0];
type WebJsMessageMedia = InstanceType<typeof WhatsAppWebJs.MessageMedia>;

interface ReadyWaiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface WebJsIncomingMessage {
  fromMe: boolean;
  isStatus: boolean;
  broadcast: boolean;
  from: string;
  body: string;
  timestamp: number;
  id: { _serialized: string };
  getContact(): Promise<{ pushname?: string; name?: string; shortName?: string }>;
}

export interface WhatsAppWebJsOptions {
  sessionPath: string;
  clientId: string;
  headless: boolean;
  noSandbox: boolean;
  readyTimeoutMs: number;
  chromePath?: string;
  proxyUrl?: string;
  mediaTimeoutMs?: number;
  maxMediaBytes?: number;
  initializeRetries?: number;
  initializeRetryDelayMs?: number;
  fetchImplementation?: typeof fetch;
  clientFactory?: (options: WebJsClientOptions) => WebJsClient;
  mediaFactory?: (
    mimetype: string,
    data: string,
    filename: string,
    filesize: number,
  ) => WebJsMessageMedia;
  qrRenderer?: (value: string) => void;
  log?: (level: "info" | "error", message: string) => void;
}

export class WhatsAppWebJsClient implements WhatsAppClient {
  private client: WebJsClient;
  private readonly clientFactory: NonNullable<WhatsAppWebJsOptions["clientFactory"]>;
  private readonly clientOptions: WebJsClientOptions;
  private readonly fetchImplementation: typeof fetch;
  private readonly mediaFactory: NonNullable<WhatsAppWebJsOptions["mediaFactory"]>;
  private readonly qrRenderer: NonNullable<WhatsAppWebJsOptions["qrRenderer"]>;
  private readonly mediaTimeoutMs: number;
  private readonly maxMediaBytes: number;
  private initializePromise: Promise<void> | undefined;
  private incomingHandler: IncomingMessageHandler | undefined;
  private readonly waiters: ReadyWaiter[] = [];
  private state: WhatsAppConnectionState = "idle";
  private lastError: string | undefined;

  constructor(private readonly options: WhatsAppWebJsOptions) {
    this.fetchImplementation = options.fetchImplementation ?? fetch;
    this.mediaTimeoutMs = options.mediaTimeoutMs ?? 20_000;
    this.maxMediaBytes = options.maxMediaBytes ?? 16 * 1024 * 1024;
    this.mediaFactory =
      options.mediaFactory ??
      ((mimetype, data, filename, filesize) =>
        new WhatsAppWebJs.MessageMedia(mimetype, data, filename, filesize));
    this.qrRenderer =
      options.qrRenderer ??
      ((value) => qrcode.generate(value, { small: true }));
    this.clientFactory =
      options.clientFactory ?? ((clientOptions) => new WhatsAppWebJs.Client(clientOptions));
    this.clientOptions = this.createClientOptions();
    this.client = this.clientFactory(this.clientOptions);
    this.registerEvents();
  }

  start(handler?: IncomingMessageHandler): void {
    if (handler) this.incomingHandler = handler;
    if (this.initializePromise || this.state === "ready") return;
    this.setState("starting");
    this.initializePromise = this.initializeWithRetry();
  }

  async stop(): Promise<void> {
    if (!this.initializePromise && this.state === "idle") {
      this.setState("stopped");
      return;
    }
    try {
      await this.client.destroy();
    } finally {
      this.setState("stopped");
      this.rejectWaiters(new Error("WhatsApp Web.js client stopped"));
    }
  }

  getStatus(): WhatsAppClientStatus {
    return {
      transport: "webjs",
      state: this.state,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  async sendText(to: string, text: string): Promise<OutboundMessage> {
    if (text.length === 0 || text.length > 4096) {
      throw new Error("WhatsApp text messages must contain 1 to 4096 characters");
    }
    await this.ensureReady();
    const chatId = normalizeWebJsChatId(to);
    const sent = await this.client.sendMessage(chatId, text, {
      linkPreview: true,
      waitUntilMsgSent: true,
    });
    return { id: sent.id._serialized, to, type: "text", text };
  }

  async sendImage(to: string, imageUrl: string, caption?: string): Promise<OutboundMessage> {
    await this.ensureReady();
    const chatId = normalizeWebJsChatId(to);
    const media = await this.downloadImage(imageUrl);
    const safeCaption = caption?.slice(0, 1024);
    const sent = await this.client.sendMessage(chatId, media, {
      ...(safeCaption ? { caption: safeCaption } : {}),
      waitUntilMsgSent: true,
    });
    return {
      id: sent.id._serialized,
      to,
      type: "image",
      imageUrl,
      ...(safeCaption ? { caption: safeCaption } : {}),
    };
  }

  private createClientOptions(): WebJsClientOptions {
    const args = ["--disable-dev-shm-usage", "--no-first-run"];
    if (this.options.noSandbox) {
      args.push("--no-sandbox", "--disable-setuid-sandbox");
    }
    if (this.options.proxyUrl) args.push(`--proxy-server=${this.options.proxyUrl}`);
    const executablePath = findChromeExecutable(this.options.chromePath);

    return {
      authStrategy: new WhatsAppWebJs.LocalAuth({
        clientId: this.options.clientId,
        dataPath: this.options.sessionPath,
      }),
      authTimeoutMs: 0,
      takeoverOnConflict: false,
      deviceName: "WhatApp Agent",
      browserName: "Chrome",
      puppeteer: {
        headless: this.options.headless,
        args,
        ...(executablePath ? { executablePath } : {}),
      },
    };
  }

  private registerEvents(): void {
    this.client.on("qr", (value: string) => {
      this.setState("awaiting_qr");
      this.log("info", "Scan the WhatsApp QR code shown below to link this device.");
      this.qrRenderer(value);
    });
    this.client.on("authenticated", () => {
      this.setState("authenticated");
      this.log("info", "WhatsApp Web.js session authenticated.");
    });
    this.client.on("ready", () => {
      this.setState("ready");
      this.resolveWaiters();
      this.log("info", "WhatsApp Web.js client is ready.");
    });
    this.client.on("auth_failure", (message: string) => {
      this.fail(`WhatsApp Web.js authentication failed: ${message}`);
    });
    this.client.on("disconnected", (reason: string) => {
      this.setState("disconnected", reason);
      this.rejectWaiters(new Error(`WhatsApp Web.js disconnected: ${reason}`));
      this.log("error", `WhatsApp Web.js disconnected: ${reason}`);
    });
    this.client.on("message", (message) => {
      void this.handleIncomingMessage(message).catch((error: unknown) => {
        this.lastError = `Inbound message failed: ${errorMessage(error)}`;
        this.log("error", this.lastError);
      });
    });
  }

  private async initializeWithRetry(): Promise<void> {
    const maxRetries = this.options.initializeRetries ?? 2;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        await this.client.initialize();
        return;
      } catch (error) {
        const message = errorMessage(error);
        if (!message.includes("ERR_NETWORK_CHANGED") || attempt === maxRetries) {
          this.fail(`WhatsApp Web.js initialization failed: ${message}`);
          return;
        }
        this.log(
          "info",
          `WhatsApp Web.js network changed during startup; retrying (${attempt + 1}/${maxRetries}).`,
        );
        await this.recreateClient();
        await new Promise((resolve) =>
          setTimeout(resolve, this.options.initializeRetryDelayMs ?? 1_000),
        );
      }
    }
  }

  private async recreateClient(): Promise<void> {
    const previous = this.client;
    previous.removeAllListeners();
    try {
      await previous.destroy();
    } catch {
      // Initialization may fail before Puppeteer creates a browser to destroy.
    }
    this.client = this.clientFactory(this.clientOptions);
    this.registerEvents();
    this.setState("starting");
  }

  private async handleIncomingMessage(message: WebJsIncomingMessage): Promise<void> {
    const from = message.from;
    const text = message.body?.trim();
    const messageId = message.id?._serialized;
    if (
      !this.incomingHandler ||
      message.fromMe ||
      message.isStatus ||
      message.broadcast ||
      !from ||
      from.endsWith("@g.us") ||
      !text ||
      !messageId
    ) {
      return;
    }

    let customerName: string | undefined;
    if (message.getContact) {
      try {
        const contact = await message.getContact();
        customerName = contact.pushname || contact.name || contact.shortName;
      } catch {
        // A contact lookup failure must not drop the customer message.
      }
    }

    const incoming: IncomingMessage = {
      id: messageId,
      customerId: from,
      text,
      ...(customerName ? { customerName } : {}),
      ...(message.timestamp ? { timestamp: String(message.timestamp) } : {}),
    };
    await this.incomingHandler(incoming);
  }

  private async ensureReady(): Promise<void> {
    if (this.state === "ready") return;
    if (this.state === "failed" || this.state === "disconnected" || this.state === "stopped") {
      throw new Error(this.lastError ?? `WhatsApp Web.js is ${this.state}`);
    }
    this.start();
    await new Promise<void>((resolve, reject) => {
      const waiter: ReadyWaiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(
            new Error(
              `WhatsApp Web.js was not ready within ${this.options.readyTimeoutMs}ms. Scan the QR code and retry.`,
            ),
          );
        }, this.options.readyTimeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  private async downloadImage(imageUrl: string): Promise<WebJsMessageMedia> {
    const url = new URL(imageUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("WhatsApp Web.js product images must use HTTP or HTTPS URLs");
    }
    const response = await this.fetchImplementation(url, {
      signal: AbortSignal.timeout(this.mediaTimeoutMs),
    });
    if (!response.ok) {
      throw new Error(`Product image download failed with HTTP ${response.status}`);
    }
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (!contentType?.startsWith("image/")) {
      throw new Error(`Product image returned unsupported content type: ${contentType ?? "unknown"}`);
    }
    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (contentLength > this.maxMediaBytes) {
      throw new Error(`Product image exceeds ${this.maxMediaBytes} bytes`);
    }
    const data = Buffer.from(await response.arrayBuffer());
    if (data.byteLength > this.maxMediaBytes) {
      throw new Error(`Product image exceeds ${this.maxMediaBytes} bytes`);
    }
    const filename = basename(url.pathname) || "product-image";
    return this.mediaFactory(contentType, data.toString("base64"), filename, data.byteLength);
  }

  private setState(state: WhatsAppConnectionState, lastError?: string): void {
    this.state = state;
    if (lastError) this.lastError = lastError;
    if (state === "ready") this.lastError = undefined;
  }

  private fail(message: string): void {
    this.setState("failed", message);
    this.rejectWaiters(new Error(message));
    this.log("error", message);
  }

  private resolveWaiters(): void {
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
  }

  private rejectWaiters(error: Error): void {
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  private log(level: "info" | "error", message: string): void {
    if (this.options.log) {
      this.options.log(level, message);
      return;
    }
    const output = level === "error" ? console.error : console.info;
    output(`[whatsapp-webjs] ${message}`);
  }
}

export function normalizeWebJsChatId(value: string): string {
  const trimmed = value.trim();
  if (/^[^@\s]+@(c\.us|g\.us|lid)$/.test(trimmed)) return trimmed;
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) throw new Error("WhatsApp recipient must be a phone number or a WhatsApp chat ID");
  return `${digits}@c.us`;
}

function findChromeExecutable(configuredPath: string | undefined): string | undefined {
  if (configuredPath) {
    if (!existsSync(configuredPath)) {
      throw new Error(`WHATSAPP_WEBJS_CHROME_PATH does not exist: ${configuredPath}`);
    }
    return configuredPath;
  }

  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    process.env.PROGRAMFILES
      ? join(process.env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe")
      : undefined,
    process.env["PROGRAMFILES(X86)"]
      ? join(process.env["PROGRAMFILES(X86)"], "Google", "Chrome", "Application", "chrome.exe")
      : undefined,
    process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe")
      : undefined,
  ];
  return candidates.find((candidate): candidate is string => Boolean(candidate && existsSync(candidate)));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}
