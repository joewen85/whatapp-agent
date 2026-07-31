import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  productSchema,
  type ConversationMessage,
  type InboundJob,
  type IncomingMessage,
  type Product,
  type ProductSearch,
  type Requirement,
  type RequirementRecord,
} from "./domain.js";

interface ProductRow {
  id: string;
  sku: string;
  name: string;
  description: string;
  category: string;
  price_cents: number;
  currency: string;
  image_url: string;
  product_url: string;
  tags_json: string;
  active: number;
}

interface MessageRow {
  id: string;
  customer_id: string;
  direction: "inbound" | "outbound";
  type: "text" | "image" | "system";
  body: string;
  created_at: string;
}

interface RequirementRow {
  id: string;
  customer_id: string;
  data_json: string;
  status: "open" | "qualified" | "closed";
  created_at: string;
  updated_at: string;
}

export class SqliteStore {
  private readonly database: DatabaseSync;

  constructor(databasePath: string) {
    if (databasePath !== ":memory:") {
      mkdirSync(dirname(databasePath), { recursive: true });
    }
    this.database = new DatabaseSync(databasePath);
    this.database.exec("PRAGMA foreign_keys = ON");
    if (databasePath !== ":memory:") {
      this.database.exec("PRAGMA journal_mode = WAL");
    }
    this.migrate();
  }

  private migrate(): void {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        sku TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        category TEXT NOT NULL,
        price_cents INTEGER NOT NULL,
        currency TEXT NOT NULL,
        image_url TEXT NOT NULL,
        product_url TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS contacts (
        customer_id TEXT PRIMARY KEY,
        profile_name TEXT,
        handoff INTEGER NOT NULL DEFAULT 0,
        handoff_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL,
        direction TEXT NOT NULL CHECK(direction IN ('inbound', 'outbound')),
        type TEXT NOT NULL CHECK(type IN ('text', 'image', 'system')),
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS messages_customer_created_idx
        ON messages(customer_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS requirements (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL,
        data_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('open', 'qualified', 'closed')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS requirements_customer_created_idx
        ON requirements(customer_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS inbound_processing (
        message_id TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK(status IN ('processing', 'completed', 'failed')),
        error TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS outbound_actions (
        action_key TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK(status IN ('processing', 'completed', 'failed')),
        provider_message_id TEXT,
        error TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS inbound_jobs (
        message_id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('queued', 'processing', 'completed', 'dead')),
        attempts INTEGER NOT NULL DEFAULT 0,
        available_at TEXT NOT NULL,
        locked_at TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS inbound_jobs_ready_idx
        ON inbound_jobs(status, available_at);
    `);
  }

  close(): void {
    this.database.close();
  }

  importProductsFromFile(filePath: string): number {
    const contents: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    const products = productSchema.array().parse(contents);
    this.upsertProducts(products);
    return products.length;
  }

  upsertProducts(products: Product[]): void {
    const statement = this.database.prepare(`
      INSERT INTO products (
        id, sku, name, description, category, price_cents, currency,
        image_url, product_url, tags_json, active, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        sku = excluded.sku,
        name = excluded.name,
        description = excluded.description,
        category = excluded.category,
        price_cents = excluded.price_cents,
        currency = excluded.currency,
        image_url = excluded.image_url,
        product_url = excluded.product_url,
        tags_json = excluded.tags_json,
        active = excluded.active,
        updated_at = excluded.updated_at
    `);
    const now = new Date().toISOString();
    this.database.exec("BEGIN IMMEDIATE");
    try {
      for (const product of products) {
        statement.run(
          product.id,
          product.sku,
          product.name,
          product.description,
          product.category,
          product.priceCents,
          product.currency,
          product.imageUrl,
          product.productUrl,
          JSON.stringify(product.tags),
          product.active ? 1 : 0,
          now,
        );
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  getProduct(productId: string): Product | null {
    const row = this.database
      .prepare("SELECT * FROM products WHERE id = ? AND active = 1")
      .get(productId) as ProductRow | undefined;
    return row ? this.mapProduct(row) : null;
  }

  listProducts(): Product[] {
    const rows = this.database
      .prepare("SELECT * FROM products WHERE active = 1 ORDER BY name")
      .all() as unknown as ProductRow[];
    return rows.map((row) => this.mapProduct(row));
  }

  searchProducts(search: ProductSearch): Product[] {
    const limit = Math.min(Math.max(search.limit ?? 3, 1), 20);
    const queryTokens = tokenize(search.query ?? "");
    const category = search.category?.trim().toLowerCase();

    return this.listProducts()
      .filter((product) => !category || product.category.toLowerCase() === category)
      .filter(
        (product) =>
          search.maxPriceCents === undefined || product.priceCents <= search.maxPriceCents,
      )
      .map((product) => ({ product, score: scoreProduct(product, queryTokens) }))
      .filter(({ score }) => queryTokens.length === 0 || score > 0)
      .sort((left, right) => right.score - left.score || left.product.name.localeCompare(right.product.name))
      .slice(0, limit)
      .map(({ product }) => product);
  }

  private mapProduct(row: ProductRow): Product {
    return productSchema.parse({
      id: row.id,
      sku: row.sku,
      name: row.name,
      description: row.description,
      category: row.category,
      priceCents: row.price_cents,
      currency: row.currency,
      imageUrl: row.image_url,
      productUrl: row.product_url,
      tags: JSON.parse(row.tags_json),
      active: row.active === 1,
    });
  }

  claimInboundMessage(messageId: string): boolean {
    const now = new Date();
    const nowIso = now.toISOString();
    const staleBefore = new Date(now.getTime() - 5 * 60 * 1000).toISOString();
    const insert = this.database
      .prepare(
        "INSERT OR IGNORE INTO inbound_processing (message_id, status, updated_at) VALUES (?, 'processing', ?)",
      )
      .run(messageId, nowIso);
    if (insert.changes === 1) {
      return true;
    }

    const retry = this.database
      .prepare(`
        UPDATE inbound_processing
        SET status = 'processing', error = NULL, updated_at = ?
        WHERE message_id = ?
          AND (status = 'failed' OR (status = 'processing' AND updated_at < ?))
      `)
      .run(nowIso, messageId, staleBefore);
    return retry.changes === 1;
  }

  enqueueInboundMessages(messages: IncomingMessage[]): number {
    const now = new Date().toISOString();
    const statement = this.database.prepare(`
      INSERT OR IGNORE INTO inbound_jobs (
        message_id, payload_json, status, attempts, available_at, created_at, updated_at
      ) VALUES (?, ?, 'queued', 0, ?, ?, ?)
    `);
    let inserted = 0;
    this.database.exec("BEGIN IMMEDIATE");
    try {
      for (const message of messages) {
        inserted += Number(
          statement.run(message.id, JSON.stringify(message), now, now, now).changes,
        );
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
    return inserted;
  }

  claimNextInboundJob(): InboundJob | null {
    const now = new Date();
    const nowIso = now.toISOString();
    const staleBefore = new Date(now.getTime() - 5 * 60 * 1000).toISOString();
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const row = this.database
        .prepare(`
          SELECT message_id, payload_json, attempts
          FROM inbound_jobs
          WHERE (
            (status = 'queued' AND available_at <= ?)
            OR (status = 'processing' AND locked_at < ?)
          )
          ORDER BY created_at ASC
          LIMIT 1
        `)
        .get(nowIso, staleBefore) as
        | { message_id: string; payload_json: string; attempts: number }
        | undefined;
      if (!row) {
        this.database.exec("COMMIT");
        return null;
      }
      this.database
        .prepare(`
          UPDATE inbound_jobs
          SET status = 'processing', attempts = attempts + 1, locked_at = ?, updated_at = ?
          WHERE message_id = ?
        `)
        .run(nowIso, nowIso, row.message_id);
      this.database.exec("COMMIT");
      return {
        message: JSON.parse(row.payload_json) as IncomingMessage,
        attempts: row.attempts + 1,
      };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  completeInboundJob(messageId: string): void {
    this.database
      .prepare(`
        UPDATE inbound_jobs
        SET status = 'completed', locked_at = NULL, error = NULL, updated_at = ?
        WHERE message_id = ?
      `)
      .run(new Date().toISOString(), messageId);
  }

  retryInboundJob(messageId: string, attempts: number, error: string, maxAttempts: number): void {
    const now = new Date();
    const delaySeconds = Math.min(2 ** Math.max(attempts - 1, 0), 60);
    const availableAt = new Date(now.getTime() + delaySeconds * 1000).toISOString();
    const status = attempts >= maxAttempts ? "dead" : "queued";
    this.database
      .prepare(`
        UPDATE inbound_jobs
        SET status = ?, available_at = ?, locked_at = NULL, error = ?, updated_at = ?
        WHERE message_id = ?
      `)
      .run(status, availableAt, error.slice(0, 1000), now.toISOString(), messageId);
  }

  getInboundQueueStats(): Record<string, number> {
    const rows = this.database
      .prepare("SELECT status, COUNT(*) AS count FROM inbound_jobs GROUP BY status")
      .all() as unknown as Array<{ status: string; count: number }>;
    return Object.fromEntries(rows.map((row) => [row.status, row.count]));
  }

  completeInboundMessage(messageId: string): void {
    this.database
      .prepare(
        "UPDATE inbound_processing SET status = 'completed', error = NULL, updated_at = ? WHERE message_id = ?",
      )
      .run(new Date().toISOString(), messageId);
  }

  failInboundMessage(messageId: string, error: string): void {
    this.database
      .prepare(
        "UPDATE inbound_processing SET status = 'failed', error = ?, updated_at = ? WHERE message_id = ?",
      )
      .run(error.slice(0, 1000), new Date().toISOString(), messageId);
  }

  claimOutboundAction(actionKey: string): boolean {
    const now = new Date().toISOString();
    const insert = this.database
      .prepare(
        "INSERT OR IGNORE INTO outbound_actions (action_key, status, updated_at) VALUES (?, 'processing', ?)",
      )
      .run(actionKey, now);
    if (insert.changes === 1) return true;
    const retry = this.database
      .prepare(`
        UPDATE outbound_actions
        SET status = 'processing', error = NULL, updated_at = ?
        WHERE action_key = ? AND status = 'failed'
      `)
      .run(now, actionKey);
    return retry.changes === 1;
  }

  completeOutboundAction(actionKey: string, providerMessageId: string): void {
    this.database
      .prepare(`
        UPDATE outbound_actions
        SET status = 'completed', provider_message_id = ?, error = NULL, updated_at = ?
        WHERE action_key = ?
      `)
      .run(providerMessageId, new Date().toISOString(), actionKey);
  }

  failOutboundAction(actionKey: string, error: string): void {
    this.database
      .prepare(`
        UPDATE outbound_actions
        SET status = 'failed', error = ?, updated_at = ?
        WHERE action_key = ?
      `)
      .run(error.slice(0, 1000), new Date().toISOString(), actionKey);
  }

  upsertContact(customerId: string, profileName?: string): void {
    const now = new Date().toISOString();
    this.database
      .prepare(`
        INSERT INTO contacts (customer_id, profile_name, created_at, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(customer_id) DO UPDATE SET
          profile_name = COALESCE(excluded.profile_name, contacts.profile_name),
          updated_at = excluded.updated_at
      `)
      .run(customerId, profileName ?? null, now, now);
  }

  setHandoff(customerId: string, enabled: boolean, reason?: string): void {
    this.upsertContact(customerId);
    this.database
      .prepare(
        "UPDATE contacts SET handoff = ?, handoff_reason = ?, updated_at = ? WHERE customer_id = ?",
      )
      .run(enabled ? 1 : 0, reason ?? null, new Date().toISOString(), customerId);
  }

  isHandoffActive(customerId: string): boolean {
    const row = this.database
      .prepare("SELECT handoff FROM contacts WHERE customer_id = ?")
      .get(customerId) as { handoff: number } | undefined;
    return row?.handoff === 1;
  }

  saveMessage(message: Omit<ConversationMessage, "createdAt"> & { createdAt?: string }): void {
    this.database
      .prepare(`
        INSERT OR IGNORE INTO messages (id, customer_id, direction, type, body, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        message.id,
        message.customerId,
        message.direction,
        message.type,
        message.body,
        message.createdAt ?? new Date().toISOString(),
      );
  }

  getRecentMessages(customerId: string, limit = 12): ConversationMessage[] {
    const rows = this.database
      .prepare(`
        SELECT * FROM (
          SELECT id, customer_id, direction, type, body, created_at
          FROM messages
          WHERE customer_id = ?
          ORDER BY created_at DESC
          LIMIT ?
        ) ORDER BY created_at ASC
      `)
      .all(customerId, Math.min(Math.max(limit, 1), 50)) as unknown as MessageRow[];
    return rows.map((row) => ({
      id: row.id,
      customerId: row.customer_id,
      direction: row.direction,
      type: row.type,
      body: row.body,
      createdAt: row.created_at,
    }));
  }

  saveRequirement(customerId: string, requirement: Requirement): RequirementRecord {
    const now = new Date().toISOString();
    const record: RequirementRecord = {
      id: randomUUID(),
      customerId,
      requirement,
      status: "open",
      createdAt: now,
      updatedAt: now,
    };
    this.database
      .prepare(`
        INSERT INTO requirements (id, customer_id, data_json, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        record.id,
        record.customerId,
        JSON.stringify(record.requirement),
        record.status,
        record.createdAt,
        record.updatedAt,
      );
    return record;
  }

  getRequirements(customerId: string): RequirementRecord[] {
    const rows = this.database
      .prepare(
        "SELECT * FROM requirements WHERE customer_id = ? ORDER BY created_at DESC",
      )
      .all(customerId) as unknown as RequirementRow[];
    return rows.map((row) => ({
      id: row.id,
      customerId: row.customer_id,
      requirement: JSON.parse(row.data_json) as Requirement,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }
}

function tokenize(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[\s,，。.!！？?;；:/\\|()（）\-_]+/u)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

function scoreProduct(product: Product, queryTokens: string[]): number {
  if (queryTokens.length === 0) {
    return 1;
  }
  const name = product.name.toLowerCase();
  const category = product.category.toLowerCase();
  const description = product.description.toLowerCase();
  const tags = product.tags.map((tag) => tag.toLowerCase());
  let score = 0;
  for (const token of queryTokens) {
    if (name.includes(token)) score += 6;
    if (category.includes(token)) score += 5;
    if (tags.some((tag) => tag.includes(token) || token.includes(tag))) score += 4;
    if (description.includes(token)) score += 2;
  }
  return score;
}
