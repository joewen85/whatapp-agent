#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { formatPrice, requirementSchema } from "./domain.js";
import { createDependencies } from "./dependencies.js";
import { loadConfig, projectRootFromModule } from "./environment.js";

const config = loadConfig(import.meta.url);
const projectRoot = projectRootFromModule(import.meta.url);
const dependencies = createDependencies(config, projectRoot);

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      to: { type: "string" },
      from: { type: "string" },
      customer: { type: "string" },
      text: { type: "string" },
      name: { type: "string" },
      query: { type: "string" },
      product: { type: "string" },
      reason: { type: "string" },
      budget: { type: "string" },
      quantity: { type: "string" },
      location: { type: "string" },
      timeline: { type: "string" },
      "use-case": { type: "string" },
      notes: { type: "string" },
      "message-id": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help || positionals.length === 0) {
    printHelp();
    process.exitCode = 0;
  } else {
    const [command, subcommand, argument] = positionals;
    switch (`${command ?? ""} ${subcommand ?? ""}`.trim()) {
      case "simulate": {
        const from = required(values.from, "--from");
        const text = required(values.text, "--text");
        const result = await dependencies.workflow.handleIncoming({
          id: values["message-id"] ?? `cli-${randomUUID()}`,
          customerId: from,
          text,
          ...(values.name ? { customerName: values.name } : {}),
        });
        printJson(result);
        break;
      }
      case "products list": {
        const products = values.query
          ? dependencies.store.searchProducts({ query: values.query, limit: 20 })
          : dependencies.store.listProducts();
        printJson(
          products.map((product) => ({
            id: product.id,
            sku: product.sku,
            name: product.name,
            price: formatPrice(product),
            productUrl: product.productUrl,
          })),
        );
        break;
      }
      case "products import": {
        const filePath = required(argument, "product JSON file path");
        const imported = dependencies.store.importProductsFromFile(resolve(process.cwd(), filePath));
        printJson({ imported });
        break;
      }
      case "send-text": {
        const to = required(values.to, "--to");
        const text = required(values.text, "--text");
        const sent = await dependencies.whatsapp.sendText(to, text);
        dependencies.store.saveMessage({
          id: sent.id,
          customerId: to,
          direction: "outbound",
          type: "text",
          body: text,
        });
        printJson(sent);
        break;
      }
      case "send-product": {
        const to = required(values.to, "--to");
        const productId = required(values.product, "--product");
        const product = dependencies.store.getProduct(productId);
        if (!product) throw new Error(`Unknown product: ${productId}`);
        const sent = await dependencies.whatsapp.sendImage(
          to,
          product.imageUrl,
          `${product.name}\n${formatPrice(product)}\n${product.productUrl}`,
        );
        dependencies.store.saveMessage({
          id: sent.id,
          customerId: to,
          direction: "outbound",
          type: "image",
          body: `${product.name} ${product.productUrl}`,
        });
        printJson(sent);
        break;
      }
      case "conversation show": {
        const customerId = required(values.customer, "--customer");
        printJson({
          messages: dependencies.store.getRecentMessages(customerId, 50),
          requirements: dependencies.store.getRequirements(customerId),
          handoff: dependencies.store.isHandoffActive(customerId),
        });
        break;
      }
      case "requirements save": {
        const customerId = required(values.customer, "--customer");
        const requirement = requirementSchema.parse(
          Object.fromEntries(
            Object.entries({
              useCase: values["use-case"],
              budget: values.budget,
              quantity: values.quantity,
              location: values.location,
              timeline: values.timeline,
              notes: values.notes,
            }).filter((entry): entry is [string, string] => Boolean(entry[1])),
          ),
        );
        if (Object.keys(requirement).length === 0) {
          throw new Error("At least one requirement field is required");
        }
        printJson(dependencies.store.saveRequirement(customerId, requirement));
        break;
      }
      case "handoff on": {
        const customerId = required(values.customer, "--customer");
        dependencies.store.setHandoff(customerId, true, values.reason ?? "Manual handoff");
        printJson({ customerId, handoff: true });
        break;
      }
      case "handoff off": {
        const customerId = required(values.customer, "--customer");
        dependencies.store.setHandoff(customerId, false);
        printJson({ customerId, handoff: false });
        break;
      }
      default:
        throw new Error(`Unknown command: ${positionals.join(" ")}`);
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  try {
    await dependencies.whatsapp.stop();
  } finally {
    dependencies.store.close();
  }
}

function required<T>(value: T | undefined, name: string): T {
  if (value === undefined || value === "") throw new Error(`${name} is required`);
  return value;
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function printHelp(): void {
  console.log(`whatapp-agent CLI

Commands:
  simulate --from ID --text TEXT [--name NAME] [--message-id ID]
  products list [--query TEXT]
  products import FILE.json
  send-text --to ID --text TEXT
  send-product --to ID --product PRODUCT_ID
  conversation show --customer ID
  requirements save --customer ID [--use-case TEXT] [--budget TEXT] [--quantity TEXT]
                    [--location TEXT] [--timeline TEXT] [--notes TEXT]
  handoff on --customer ID [--reason TEXT]
  handoff off --customer ID
`);
}
