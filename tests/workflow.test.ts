import { afterEach, describe, expect, it } from "vitest";
import { MockCustomerAgent } from "../src/agent.js";
import { SqliteStore } from "../src/store.js";
import { MockWhatsAppClient } from "../src/whatsapp.js";
import { CustomerServiceWorkflow } from "../src/workflow.js";
import type { Product } from "../src/domain.js";

const stores: SqliteStore[] = [];
afterEach(() => {
  while (stores.length > 0) stores.pop()!.close();
});

function setup() {
  const store = new SqliteStore(":memory:");
  stores.push(store);
  const product: Product = {
    id: "inverter",
    sku: "INV",
    name: "Home Inverter",
    description: "Residential solar inverter",
    category: "solar",
    priceCents: 450000,
    currency: "CNY",
    imageUrl: "https://example.com/inverter.png",
    productUrl: "https://example.com/inverter",
    tags: ["inverter", "逆变器", "家用"],
    active: true,
  };
  store.upsertProducts([product]);
  const whatsapp = new MockWhatsAppClient();
  const workflow = new CustomerServiceWorkflow(store, new MockCustomerAgent(store), whatsapp);
  return { store, whatsapp, workflow };
}

describe("CustomerServiceWorkflow", () => {
  it("sends grounded product media and a reply end to end", async () => {
    const { store, whatsapp, workflow } = setup();
    const result = await workflow.handleIncoming({
      id: "wamid-1",
      customerId: "1001",
      text: "我需要家用逆变器，预算5000，数量2台",
    });
    expect(result.status).toBe("processed");
    expect(whatsapp.sent.map((message) => message.type)).toEqual(["image", "text"]);
    expect(whatsapp.sent[0]?.caption).toContain("https://example.com/inverter");
    expect(store.getRequirements("1001")[0]?.requirement).toMatchObject({
      budget: "5000",
      quantity: "2台",
    });
  });

  it("does not resend a duplicate inbound message", async () => {
    const { whatsapp, workflow } = setup();
    const message = { id: "wamid-2", customerId: "1002", text: "家用逆变器" };
    await workflow.handleIncoming(message);
    const duplicate = await workflow.handleIncoming(message);
    expect(duplicate.status).toBe("duplicate");
    expect(whatsapp.sent).toHaveLength(2);
  });

  it("stops automation after human handoff", async () => {
    const { whatsapp, workflow } = setup();
    await workflow.handleIncoming({ id: "wamid-3", customerId: "1003", text: "我要人工客服" });
    const next = await workflow.handleIncoming({ id: "wamid-4", customerId: "1003", text: "还在吗" });
    expect(next.status).toBe("handoff_active");
    expect(whatsapp.sent).toHaveLength(1);
  });
});
