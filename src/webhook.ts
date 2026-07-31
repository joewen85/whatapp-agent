import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { IncomingMessage } from "./domain.js";

const contactSchema = z.object({
  wa_id: z.string(),
  profile: z.object({ name: z.string().optional() }).optional(),
});

const messageSchema = z
  .object({
    id: z.string(),
    from: z.string(),
    timestamp: z.string().regex(/^\d+$/).optional(),
    type: z.string(),
    text: z.object({ body: z.string() }).optional(),
    button: z.object({ text: z.string() }).optional(),
    interactive: z
      .object({
        type: z.string(),
        button_reply: z.object({ title: z.string() }).optional(),
        list_reply: z.object({ title: z.string() }).optional(),
      })
      .optional(),
  })
  .passthrough();

const webhookSchema = z
  .object({
    object: z.string().optional(),
    entry: z
      .array(
        z
          .object({
            changes: z.array(
              z
                .object({
                  value: z
                    .object({
                      contacts: z.array(contactSchema).optional(),
                      messages: z.array(messageSchema).optional(),
                    })
                    .passthrough(),
                })
                .passthrough(),
            ),
          })
          .passthrough(),
      )
      .default([]),
  })
  .passthrough();

export function verifyWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!signatureHeader?.startsWith("sha256=")) {
    return false;
  }
  const suppliedHex = signatureHeader.slice("sha256=".length);
  if (!/^[a-f0-9]{64}$/i.test(suppliedHex)) {
    return false;
  }
  const supplied = Buffer.from(suppliedHex, "hex");
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function extractIncomingMessages(payload: unknown): IncomingMessage[] {
  const webhook = webhookSchema.parse(payload);
  const incoming: IncomingMessage[] = [];

  for (const entry of webhook.entry) {
    for (const change of entry.changes) {
      const names = new Map(
        (change.value.contacts ?? []).map((contact) => [
          contact.wa_id,
          contact.profile?.name,
        ]),
      );
      for (const message of change.value.messages ?? []) {
        const text = extractText(message);
        if (!text) continue;
        const customerName = names.get(message.from);
        incoming.push({
          id: message.id,
          customerId: message.from,
          text,
          ...(customerName ? { customerName } : {}),
          ...(message.timestamp ? { timestamp: message.timestamp } : {}),
        });
      }
    }
  }

  return incoming;
}

function extractText(message: z.infer<typeof messageSchema>): string | null {
  if (message.type === "text") return message.text?.body?.trim() || null;
  if (message.type === "button") return message.button?.text?.trim() || null;
  if (message.type === "interactive") {
    return (
      message.interactive?.button_reply?.title?.trim() ||
      message.interactive?.list_reply?.title?.trim() ||
      null
    );
  }
  return null;
}
