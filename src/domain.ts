import { z } from "zod";

export const productSchema = z.object({
  id: z.string().min(1),
  sku: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  category: z.string().min(1),
  priceCents: z.number().int().nonnegative(),
  currency: z.string().length(3),
  imageUrl: z.url(),
  productUrl: z.url(),
  tags: z.array(z.string()).default([]),
  active: z.boolean().default(true),
});

export type Product = z.infer<typeof productSchema>;

export interface ProductSearch {
  query?: string;
  category?: string;
  maxPriceCents?: number;
  limit?: number;
}

export const requirementSchema = z.object({
  useCase: z.string().trim().min(1).optional(),
  budget: z.string().trim().min(1).optional(),
  quantity: z.string().trim().min(1).optional(),
  location: z.string().trim().min(1).optional(),
  timeline: z.string().trim().min(1).optional(),
  notes: z.string().trim().min(1).optional(),
});

export type Requirement = z.infer<typeof requirementSchema>;

export interface RequirementRecord {
  id: string;
  customerId: string;
  requirement: Requirement;
  status: "open" | "qualified" | "closed";
  createdAt: string;
  updatedAt: string;
}

export interface ConversationMessage {
  id: string;
  customerId: string;
  direction: "inbound" | "outbound";
  type: "text" | "image" | "system";
  body: string;
  createdAt: string;
}

export interface IncomingMessage {
  id: string;
  customerId: string;
  customerName?: string;
  text: string;
  timestamp?: string;
}

export interface InboundJob {
  message: IncomingMessage;
  attempts: number;
}

export interface AgentReply {
  reply: string;
  productIds: string[];
  handoff: boolean;
  handoffReason: string | null;
}

export const agentReplySchema = z.object({
  reply: z.string().min(1).max(3000),
  productIds: z.array(z.string()).max(3),
  handoff: z.boolean(),
  handoffReason: z.string().min(1).nullable(),
});

export interface OutboundMessage {
  id: string;
  to: string;
  type: "text" | "image";
  text?: string;
  imageUrl?: string;
  caption?: string;
}

export function formatPrice(product: Product): string {
  return new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency: product.currency,
  }).format(product.priceCents / 100);
}
