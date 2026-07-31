import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { extractIncomingMessages, verifyWebhookSignature } from "../src/webhook.js";

describe("WhatsApp webhook", () => {
  it("verifies Meta HMAC signatures", () => {
    const body = Buffer.from('{"object":"whatsapp_business_account"}');
    const signature = `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`;
    expect(verifyWebhookSignature(body, signature, "secret")).toBe(true);
    expect(verifyWebhookSignature(body, signature, "wrong")).toBe(false);
  });

  it("extracts text and interactive replies", () => {
    const messages = extractIncomingMessages({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: "1001", profile: { name: "Joe" } }],
                messages: [
                  {
                    id: "wamid-1",
                    from: "1001",
                    timestamp: "1785420000",
                    type: "text",
                    text: { body: "需要逆变器" },
                  },
                  {
                    id: "wamid-2",
                    from: "1001",
                    type: "interactive",
                    interactive: { type: "button_reply", button_reply: { title: "人工客服" } },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ customerId: "1001", customerName: "Joe", text: "需要逆变器" });
    expect(messages[1]?.text).toBe("人工客服");
  });
});
