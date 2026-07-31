import type { Response } from "openai/resources/responses/responses";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAiCustomerAgent, type ResponsesClient } from "../src/agent.js";
import { SqliteStore } from "../src/store.js";
import type { Product } from "../src/domain.js";

const stores: SqliteStore[] = [];
afterEach(() => {
  while (stores.length > 0) stores.pop()!.close();
});

describe("OpenAiCustomerAgent", () => {
  it("executes product tools and validates returned product IDs", async () => {
    const store = new SqliteStore(":memory:");
    stores.push(store);
    const product: Product = {
      id: "product-1",
      sku: "P1",
      name: "Product 1",
      description: "Residential inverter",
      category: "inverter",
      priceCents: 10000,
      currency: "CNY",
      imageUrl: "https://example.com/p1.png",
      productUrl: "https://example.com/p1",
      tags: ["inverter"],
      active: true,
    };
    store.upsertProducts([product]);

    const create = vi
      .fn<ResponsesClient["create"]>()
      .mockResolvedValueOnce(
        response({
          id: "resp-1",
          output: [
            {
              type: "function_call",
              call_id: "call-1",
              name: "search_products",
              arguments: JSON.stringify({
                query: "inverter",
                category: null,
                max_price_cents: null,
                limit: 3,
              }),
            },
          ],
          output_text: "",
        }),
      )
      .mockResolvedValueOnce(
        response({
          id: "resp-2",
          output: [],
          output_text: JSON.stringify({
            reply: "Found one product.",
            productIds: ["product-1", "invented-id"],
            handoff: false,
            handoffReason: null,
          }),
        }),
      );

    const agent = new OpenAiCustomerAgent({ create }, store, {
      model: "test-model",
      maxToolRounds: 3,
    });
    const result = await agent.respond({ customerId: "1001", message: "inverter", history: [] });
    expect(result.productIds).toEqual(["product-1"]);
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]?.[0]).toMatchObject({ previous_response_id: "resp-1" });
  });
});

function response(value: Pick<Response, "id" | "output" | "output_text">): Response {
  return value as Response;
}
