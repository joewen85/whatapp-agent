import { afterEach, describe, expect, it } from "vitest";
import { SqliteStore } from "../src/store.js";
import type { Product } from "../src/domain.js";

const stores: SqliteStore[] = [];

afterEach(() => {
  while (stores.length > 0) stores.pop()!.close();
});

function createStore(): SqliteStore {
  const store = new SqliteStore(":memory:");
  stores.push(store);
  return store;
}

const product: Product = {
  id: "inverter-5kw",
  sku: "INV-5KW",
  name: "5kW Solar Inverter",
  description: "Hybrid inverter for residential solar storage",
  category: "solar-inverter",
  priceCents: 500000,
  currency: "CNY",
  imageUrl: "https://example.com/inverter.png",
  productUrl: "https://example.com/inverter",
  tags: ["solar", "inverter", "逆变器", "家用"],
  active: true,
};

describe("SqliteStore", () => {
  it("searches authoritative products in Chinese and English", () => {
    const store = createStore();
    store.upsertProducts([product]);
    expect(store.searchProducts({ query: "需要家用逆变器" })).toHaveLength(1);
    expect(store.searchProducts({ query: "residential inverter" })[0]?.id).toBe(product.id);
    expect(store.searchProducts({ query: "battery" })).toHaveLength(0);
  });

  it("deduplicates inbound messages and allows failed work to retry", () => {
    const store = createStore();
    expect(store.claimInboundMessage("wamid-1")).toBe(true);
    expect(store.claimInboundMessage("wamid-1")).toBe(false);
    store.failInboundMessage("wamid-1", "temporary");
    expect(store.claimInboundMessage("wamid-1")).toBe(true);
    store.completeInboundMessage("wamid-1");
    expect(store.claimInboundMessage("wamid-1")).toBe(false);
  });

  it("persists and claims queued webhook work once", () => {
    const store = createStore();
    const incoming = { id: "wamid-job", customerId: "1001", text: "hello" };
    expect(store.enqueueInboundMessages([incoming, incoming])).toBe(1);
    expect(store.claimNextInboundJob()?.message).toEqual(incoming);
    expect(store.claimNextInboundJob()).toBeNull();
    store.completeInboundJob(incoming.id);
    expect(store.getInboundQueueStats()).toEqual({ completed: 1 });
  });
});
