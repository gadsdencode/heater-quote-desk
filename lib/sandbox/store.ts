import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { SandboxError } from "./errors";
import { holdDecision } from "./holds";
import type { LocalPurchaseOrder } from "./delivery";

export type ShipTo = {
  name: string;
  company: string;
  line1: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
};

export type StoredQuote = {
  quoteId: string;
  sku: string;
  description: string;
  quantity: number;
  currency: "usd";
  unitSellCents: number;
  subtotalCents: number;
  listCents: number;
  floorCents: number;
  costCents: number;
  pricingRuleVersion: string;
  shipTo: ShipTo;
  dropShipInstructions: string;
  issuedAt: string;
  expiresAt: string;
  idempotencyKey: string | null;
};

type QuoteRow = {
  quote_id: string;
  internal_json: string;
  expires_at: string;
  idempotency_key: string | null;
};

let connection: DatabaseSync | undefined;
let connectionFile: string | undefined;

function dataDirectory(): string {
  if ((process.env.VERCEL || "").trim() === "1") {
    throw new SandboxError("Not found", 404, "not_found");
  }
  return process.env.QUOTE_DATA_DIR?.trim() || join(process.cwd(), ".quote-desk");
}

export function sandboxDbFile(): string {
  return join(dataDirectory(), "sandbox.sqlite");
}

async function db(): Promise<DatabaseSync> {
  const file = sandboxDbFile();
  if (connection && connectionFile === file) return connection;
  if (connection) {
    try {
      connection.close();
    } catch {
      /* a replaced test directory may already be closed */
    }
    connection = undefined;
  }
  const { DatabaseSync } = await import("node:sqlite");
  mkdirSync(dataDirectory(), { recursive: true });
  const database = new DatabaseSync(file);
  database.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=4000;
    CREATE TABLE IF NOT EXISTS sandbox_quotes (
      quote_id TEXT PRIMARY KEY,
      internal_json TEXT NOT NULL,
      idempotency_key TEXT,
      body_hash TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sandbox_quotes_idem
      ON sandbox_quotes (idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE TABLE IF NOT EXISTS sandbox_checkouts (
      checkout_id TEXT PRIMARY KEY,
      quote_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      currency TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sandbox_payment_events (
      event_id TEXT PRIMARY KEY,
      quote_id TEXT NOT NULL,
      checkout_id TEXT,
      source TEXT NOT NULL,
      outcome TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sandbox_orders (
      order_id TEXT PRIMARY KEY,
      quote_id TEXT NOT NULL UNIQUE,
      checkout_id TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sandbox_pos (
      po_number TEXT PRIMARY KEY,
      order_id TEXT NOT NULL UNIQUE,
      quote_id TEXT NOT NULL UNIQUE,
      body_json TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sandbox_runtime_holds (
      sku TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    );
  `);
  connection = database;
  connectionFile = file;
  return database;
}

function newId(prefix: string): string {
  return prefix + randomBytes(9).toString("hex");
}

function parseQuote(row: QuoteRow): StoredQuote {
  const body = JSON.parse(row.internal_json) as StoredQuote;
  body.quoteId = row.quote_id;
  body.expiresAt = row.expires_at;
  body.idempotencyKey = row.idempotency_key;
  return body;
}

export async function insertQuote(input: {
  quote: StoredQuote;
  idempotencyKey: string | null;
  bodyHash: string;
}): Promise<{ quote: StoredQuote; reused: boolean }> {
  const database = await db();
  if (input.idempotencyKey) {
    const existing = database
      .prepare(
        "SELECT quote_id, internal_json, expires_at, idempotency_key, body_hash FROM sandbox_quotes WHERE idempotency_key = ?",
      )
      .get(input.idempotencyKey) as (QuoteRow & { body_hash: string }) | undefined;
    if (existing) {
      if (existing.body_hash !== input.bodyHash) {
        throw new SandboxError(
          "That request key was already used for a different quote.",
          409,
          "idempotency_conflict",
        );
      }
      return { quote: parseQuote(existing), reused: true };
    }
  }
  database
    .prepare(
      `INSERT INTO sandbox_quotes
        (quote_id, internal_json, idempotency_key, body_hash, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.quote.quoteId,
      JSON.stringify(input.quote),
      input.idempotencyKey,
      input.bodyHash,
      input.quote.expiresAt,
      input.quote.issuedAt,
    );
  return { quote: input.quote, reused: false };
}

export async function getQuote(quoteId: string): Promise<StoredQuote | null> {
  const database = await db();
  const row = database
    .prepare(
      "SELECT quote_id, internal_json, expires_at, idempotency_key FROM sandbox_quotes WHERE quote_id = ?",
    )
    .get(quoteId) as QuoteRow | undefined;
  return row ? parseQuote(row) : null;
}

export async function runtimeHoldSkus(): Promise<string[]> {
  const database = await db();
  const rows = database.prepare("SELECT sku FROM sandbox_runtime_holds").all() as Array<{
    sku: string;
  }>;
  return rows.map((row) => row.sku);
}

export async function addRuntimeHold(sku: string): Promise<void> {
  const database = await db();
  database
    .prepare(
      "INSERT INTO sandbox_runtime_holds (sku, created_at) VALUES (?, ?) ON CONFLICT(sku) DO NOTHING",
    )
    .run(sku.trim().toUpperCase(), new Date().toISOString());
}

export async function expireQuoteForTest(quoteId: string, expiresAt: string): Promise<void> {
  const database = await db();
  const result = database
    .prepare("UPDATE sandbox_quotes SET expires_at = ? WHERE quote_id = ?")
    .run(expiresAt, quoteId);
  if (result.changes !== 1) {
    throw new SandboxError("Quote not found.", 404, "quote_not_found");
  }
}

export type CheckoutRecord = {
  checkoutId: string;
  quoteId: string;
  provider: "simulator" | "stripe";
  amountCents: number;
  currency: "usd";
  status: string;
};

export async function openCheckout(input: {
  quoteId: string;
  provider: "simulator" | "stripe";
  amountCents: number;
}): Promise<CheckoutRecord> {
  const database = await db();
  const existing = database
    .prepare(
      `SELECT checkout_id, quote_id, provider, amount_cents, currency, status
       FROM sandbox_checkouts
       WHERE quote_id = ? AND provider = ? AND status = 'open'
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(input.quoteId, input.provider) as
    | {
        checkout_id: string;
        quote_id: string;
        provider: "simulator" | "stripe";
        amount_cents: number;
        currency: "usd";
        status: string;
      }
    | undefined;
  if (existing && existing.amount_cents === input.amountCents) {
    return {
      checkoutId: existing.checkout_id,
      quoteId: existing.quote_id,
      provider: existing.provider,
      amountCents: existing.amount_cents,
      currency: "usd",
      status: existing.status,
    };
  }
  const checkoutId = newId("SBX-CHK-");
  const now = new Date().toISOString();
  database
    .prepare(
      `INSERT INTO sandbox_checkouts
        (checkout_id, quote_id, provider, amount_cents, currency, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'usd', 'open', ?, ?)`,
    )
    .run(checkoutId, input.quoteId, input.provider, input.amountCents, now, now);
  return {
    checkoutId,
    quoteId: input.quoteId,
    provider: input.provider,
    amountCents: input.amountCents,
    currency: "usd",
    status: "open",
  };
}

export type PaymentOutcome = "paid" | "failed" | "canceled" | "unpaid";

export type PaymentResult = {
  duplicate: boolean;
  orderId: string | null;
  purchaseOrder: LocalPurchaseOrder | null;
};

function loadCheckout(
  database: DatabaseSync,
  checkoutId: string,
): {
  checkout_id: string;
  quote_id: string;
  amount_cents: number;
  currency: string;
  status: string;
} | null {
  return (
    (database
      .prepare(
        `SELECT checkout_id, quote_id, amount_cents, currency, status
         FROM sandbox_checkouts WHERE checkout_id = ?`,
      )
      .get(checkoutId) as {
      checkout_id: string;
      quote_id: string;
      amount_cents: number;
      currency: string;
      status: string;
    }) || null
  );
}

export async function applySandboxPayment(input: {
  eventId: string;
  quoteId: string;
  checkoutId: string;
  source: "simulator" | "stripe";
  outcome: PaymentOutcome;
  observedAmountCents: number;
  now?: Date;
  buildPo: (orderId: string, quote: StoredQuote) => LocalPurchaseOrder;
}): Promise<PaymentResult> {
  const database = await db();
  const now = input.now ?? new Date();
  database.exec("BEGIN IMMEDIATE");
  try {
    const existingEvent = database
      .prepare("SELECT event_id FROM sandbox_payment_events WHERE event_id = ?")
      .get(input.eventId) as { event_id: string } | undefined;
    if (existingEvent) {
      const existing = readOrderForQuote(database, input.quoteId);
      database.exec("COMMIT");
      return {
        duplicate: true,
        orderId: existing?.orderId ?? null,
        purchaseOrder: existing?.purchaseOrder ?? null,
      };
    }
    const row = database
      .prepare(
        "SELECT quote_id, internal_json, expires_at, idempotency_key FROM sandbox_quotes WHERE quote_id = ?",
      )
      .get(input.quoteId) as QuoteRow | undefined;
    if (!row) {
      throw new SandboxError("Quote not found.", 404, "quote_not_found");
    }
    const quote = parseQuote(row);
    const checkout = loadCheckout(database, input.checkoutId);
    if (!checkout || checkout.quote_id !== quote.quoteId) {
      throw new SandboxError("Checkout not found for this quote.", 404, "checkout_not_found");
    }
    if (checkout.currency !== "usd" || checkout.amount_cents !== quote.subtotalCents) {
      throw new SandboxError(
        "Checkout amount no longer matches the stored quote.",
        409,
        "amount_mismatch",
      );
    }
    if (input.observedAmountCents !== quote.subtotalCents) {
      throw new SandboxError(
        "Payment amount does not match the stored quote.",
        400,
        "amount_mismatch",
      );
    }
    if (Date.parse(quote.expiresAt) <= now.getTime()) {
      throw new SandboxError("This quote has expired.", 410, "quote_expired");
    }
    const runtime = (
      database.prepare("SELECT sku FROM sandbox_runtime_holds").all() as Array<{ sku: string }>
    ).map((item) => item.sku);
    if (holdDecision(quote.sku, runtime).held) {
      throw new SandboxError(
        "This part needs a person to check it before anyone can price or order it.",
        409,
        "sku_currently_held",
        { sku: quote.sku },
      );
    }
    const already = readOrderForQuote(database, quote.quoteId);
    if (input.outcome !== "paid") {
      database
        .prepare(
          `INSERT INTO sandbox_payment_events
            (event_id, quote_id, checkout_id, source, outcome, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.eventId,
          quote.quoteId,
          input.checkoutId,
          input.source,
          input.outcome,
          now.toISOString(),
        );
      database
        .prepare("UPDATE sandbox_checkouts SET status = ?, updated_at = ? WHERE checkout_id = ?")
        .run(input.outcome, now.toISOString(), input.checkoutId);
      database.exec("COMMIT");
      return { duplicate: false, orderId: null, purchaseOrder: null };
    }
    if (already) {
      database
        .prepare(
          `INSERT INTO sandbox_payment_events
            (event_id, quote_id, checkout_id, source, outcome, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.eventId,
          quote.quoteId,
          input.checkoutId,
          input.source,
          "paid",
          now.toISOString(),
        );
      database
        .prepare(
          "UPDATE sandbox_checkouts SET status = 'paid', updated_at = ? WHERE checkout_id = ?",
        )
        .run(now.toISOString(), input.checkoutId);
      database.exec("COMMIT");
      return {
        duplicate: true,
        orderId: already.orderId,
        purchaseOrder: already.purchaseOrder,
      };
    }
    const orderId = newId("SBX-ORD-");
    const po = input.buildPo(orderId, quote);
    database
      .prepare(
        `INSERT INTO sandbox_payment_events
          (event_id, quote_id, checkout_id, source, outcome, created_at)
         VALUES (?, ?, ?, ?, 'paid', ?)`,
      )
      .run(input.eventId, quote.quoteId, input.checkoutId, input.source, now.toISOString());
    database
      .prepare(
        `INSERT INTO sandbox_orders (order_id, quote_id, checkout_id, status, created_at)
         VALUES (?, ?, ?, 'paid_sandbox', ?)`,
      )
      .run(orderId, quote.quoteId, input.checkoutId, now.toISOString());
    database
      .prepare(
        `INSERT INTO sandbox_pos (po_number, order_id, quote_id, body_json, status, created_at)
         VALUES (?, ?, ?, ?, 'recorded_locally', ?)`,
      )
      .run(po.poNumber, orderId, quote.quoteId, JSON.stringify(po), now.toISOString());
    database
      .prepare(
        "UPDATE sandbox_checkouts SET status = 'paid', updated_at = ? WHERE checkout_id = ?",
      )
      .run(now.toISOString(), input.checkoutId);
    database.exec("COMMIT");
    return { duplicate: false, orderId, purchaseOrder: po };
  } catch (error) {
    try {
      database.exec("ROLLBACK");
    } catch {
      /* already closed by the original error */
    }
    throw error;
  }
}

function readOrderForQuote(
  database: DatabaseSync,
  quoteId: string,
): { orderId: string; purchaseOrder: LocalPurchaseOrder } | null {
  const row = database
    .prepare(
      `SELECT orders.order_id, pos.body_json
       FROM sandbox_orders orders
       JOIN sandbox_pos pos ON pos.order_id = orders.order_id
       WHERE orders.quote_id = ?`,
    )
    .get(quoteId) as { order_id: string; body_json: string } | undefined;
  if (!row) return null;
  return {
    orderId: row.order_id,
    purchaseOrder: JSON.parse(row.body_json) as LocalPurchaseOrder,
  };
}

export async function getOrderSummaryForQuote(
  quoteId: string,
): Promise<{ orderId: string; status: string; createdAt: string } | null> {
  const database = await db();
  const row = database
    .prepare(
      "SELECT order_id, status, created_at FROM sandbox_orders WHERE quote_id = ?",
    )
    .get(quoteId) as
    | { order_id: string; status: string; created_at: string }
    | undefined;
  if (!row) return null;
  return {
    orderId: row.order_id,
    status: row.status,
    createdAt: row.created_at,
  };
}

export async function listPurchaseOrders(): Promise<LocalPurchaseOrder[]> {
  const database = await db();
  const rows = database
    .prepare(
      "SELECT body_json FROM sandbox_pos ORDER BY created_at DESC, po_number DESC",
    )
    .all() as Array<{ body_json: string }>;
  return rows.map((row) => JSON.parse(row.body_json) as LocalPurchaseOrder);
}

export async function countPurchaseOrdersForQuote(quoteId: string): Promise<number> {
  const database = await db();
  const row = database
    .prepare("SELECT COUNT(*) AS count FROM sandbox_pos WHERE quote_id = ?")
    .get(quoteId) as { count: number };
  return Number(row.count);
}
