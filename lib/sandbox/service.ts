import { createHash, randomBytes } from "node:crypto";
import { buyerCatalogView, findCatalogItem } from "./catalog";
import { sandboxDelivery, type LocalPurchaseOrder } from "./delivery";
import { SandboxError } from "./errors";
import { holdDecision } from "./holds";
import { lineSubtotalCents, priceFromListCents, PRICING_RULE_VERSION, QUOTE_TTL_MS } from "./pricing";
import {
  addRuntimeHold,
  applySandboxPayment,
  countPurchaseOrdersForQuote,
  getOrderSummaryForQuote,
  getQuote,
  insertQuote,
  listPurchaseOrders,
  openCheckout,
  runtimeHoldSkus,
  type CheckoutRecord,
  type PaymentOutcome,
  type ShipTo,
  type StoredQuote,
} from "./store";
import { assertStripeTestMode } from "./stripe";

const DROP_SHIP =
  "TEST order. Drop-ship to the fictional address on this purchase order. Do not purchase and do not send this to MPI.";

const HANDOFF = {
  href: "/",
  label: "Send this to the quoting desk",
  endpoint: "/api/public/rfq/draft",
};

export type BuyerOrderSummary = {
  orderId: string;
  orderReference: string;
  quoteId: string;
  status: "paid_sandbox";
  sku: string;
  description: string;
  quantity: number;
  unitPriceCents: number;
  subtotalCents: number;
  currency: "usd";
  shipTo: ShipTo;
  recordedLocally: true;
  createdAt?: string;
};

export type BuyerQuote = {
  quoteId: string;
  status: "open" | "paid";
  commercialQuote: false;
  issuedAt: string;
  expiresAt: string;
  currency: "usd";
  pricingRuleVersion: string;
  line: {
    sku: string;
    description: string;
    quantity: number;
    unitPriceCents: number;
    subtotalCents: number;
  };
  shipTo: ShipTo;
  tax: { status: "pending"; included: false };
  freight: { status: "pending"; included: false };
  checkoutAmount: {
    kind: "simulated_merchandise_only";
    cents: number;
    currency: "usd";
    note: string;
  };
  disclaimer: string;
  order?: BuyerOrderSummary | null;
};

const CHECKOUT_NOTE =
  "Test checkout amount covers merchandise only. Tax and freight are still pending and are not treated as zero. This is not a commercial quote.";

export function buyerQuote(quote: StoredQuote): BuyerQuote {
  return {
    quoteId: quote.quoteId,
    status: "open",
    commercialQuote: false,
    issuedAt: quote.issuedAt,
    expiresAt: quote.expiresAt,
    currency: "usd",
    pricingRuleVersion: quote.pricingRuleVersion,
    line: {
      sku: quote.sku,
      description: quote.description,
      quantity: quote.quantity,
      unitPriceCents: quote.unitSellCents,
      subtotalCents: quote.subtotalCents,
    },
    shipTo: quote.shipTo,
    tax: { status: "pending", included: false },
    freight: { status: "pending", included: false },
    checkoutAmount: {
      kind: "simulated_merchandise_only",
      cents: quote.subtotalCents,
      currency: "usd",
      note: CHECKOUT_NOTE,
    },
    disclaimer:
      "Sandbox demonstration price. Not a commercial quote and not an offer to sell.",
  };
}

function shipToOrThrow(value: ShipTo): ShipTo {
  const fields: Array<keyof ShipTo> = [
    "name",
    "company",
    "line1",
    "city",
    "region",
    "postalCode",
    "country",
  ];
  const ship: ShipTo = { ...value };
  for (const field of fields) {
    const text = String(ship[field] || "").trim();
    if (!text || text.length > 120) {
      throw new SandboxError("Enter the fictional ship-to address.", 400, "ship_to_required");
    }
    ship[field] = text;
  }
  if (ship.country.toUpperCase() !== "US") {
    throw new SandboxError("This sandbox demo ships inside the US only.", 400, "ship_to_required");
  }
  ship.country = "US";
  return ship;
}

async function assertSellable(sku: string): Promise<void> {
  const decision = holdDecision(sku, await runtimeHoldSkus());
  if (decision.held) {
    throw new SandboxError(
      "This part needs a person to check it before anyone can price or order it.",
      409,
      "sku_held",
      { sku, handoff: HANDOFF },
    );
  }
}

export async function createQuote(input: {
  kind?: "catalog" | "custom";
  sku?: string;
  description?: string;
  quantity?: number;
  shipTo?: ShipTo;
  idempotencyKey?: string | null;
  now?: Date;
}): Promise<{ quote: BuyerQuote; reused: boolean } | { handoff: typeof HANDOFF; code: string }> {
  if (input.kind === "custom" || !input.sku?.trim()) {
    return { handoff: HANDOFF, code: "custom_or_unknown" };
  }
  const sku = input.sku.trim().toUpperCase();
  await assertSellable(sku);
  const item = findCatalogItem(sku);
  if (!item) {
    return { handoff: HANDOFF, code: "custom_or_unknown" };
  }
  if (item.eligibility !== "standard") {
    throw new SandboxError(
      "This part needs a person to check it before anyone can price or order it.",
      409,
      "sku_held",
      { sku: item.sku, handoff: HANDOFF },
    );
  }
  const quantity = input.quantity ?? 1;
  const priced = priceFromListCents(item.listCents);
  const subtotalCents = lineSubtotalCents(priced.unitSellCents, quantity);
  const shipTo = shipToOrThrow(input.shipTo as ShipTo);
  const now = input.now ?? new Date();
  const quote: StoredQuote = {
    quoteId: "SBX-Q-" + randomBytes(9).toString("hex"),
    sku: item.sku,
    description: item.description,
    quantity,
    currency: "usd",
    unitSellCents: priced.unitSellCents,
    subtotalCents,
    listCents: priced.listCents,
    floorCents: priced.floorCents,
    costCents: priced.costCents,
    pricingRuleVersion: PRICING_RULE_VERSION,
    shipTo,
    dropShipInstructions: DROP_SHIP,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + QUOTE_TTL_MS).toISOString(),
    idempotencyKey: input.idempotencyKey || null,
  };
  const bodyHash = createHash("sha256")
    .update(JSON.stringify({ sku: item.sku, quantity, shipTo }))
    .digest("hex");
  const saved = await insertQuote({
    quote,
    idempotencyKey: input.idempotencyKey || null,
    bodyHash,
  });
  return { quote: buyerQuote(saved.quote), reused: saved.reused };
}

export async function readBuyerQuote(quoteId: string, now = new Date()): Promise<BuyerQuote> {
  const quote = await getQuote(quoteId);
  if (!quote) throw new SandboxError("Quote not found.", 404, "quote_not_found");
  const existingOrder = await getOrderSummaryForQuote(quote.quoteId);
  if (existingOrder) {
    return {
      ...buyerQuote(quote),
      status: "paid",
      order: {
        orderId: existingOrder.orderId,
        orderReference: existingOrder.orderId,
        quoteId: quote.quoteId,
        status: "paid_sandbox",
        sku: quote.sku,
        description: quote.description,
        quantity: quote.quantity,
        unitPriceCents: quote.unitSellCents,
        subtotalCents: quote.subtotalCents,
        currency: "usd",
        shipTo: quote.shipTo,
        recordedLocally: true,
        createdAt: existingOrder.createdAt,
      },
    };
  }
  if (Date.parse(quote.expiresAt) <= now.getTime()) {
    throw new SandboxError("This quote has expired.", 410, "quote_expired");
  }
  await assertSellable(quote.sku);
  return buyerQuote(quote);
}

async function requireOpenQuote(quoteId: string, now = new Date()): Promise<StoredQuote> {
  const quote = await getQuote(quoteId);
  if (!quote) throw new SandboxError("Quote not found.", 404, "quote_not_found");
  if (Date.parse(quote.expiresAt) <= now.getTime()) {
    throw new SandboxError("This quote has expired.", 410, "quote_expired");
  }
  await assertSellable(quote.sku);
  return quote;
}

export async function createSimulatorCheckout(quoteId: string): Promise<{
  checkout: CheckoutRecord;
  paymentLabel: "Simulated payment";
  simulated: true;
  commercialQuote: false;
  quote: BuyerQuote;
}> {
  const quote = await requireOpenQuote(quoteId);
  const checkout = await openCheckout({
    quoteId: quote.quoteId,
    provider: "simulator",
    amountCents: quote.subtotalCents,
  });
  return {
    checkout,
    paymentLabel: "Simulated payment",
    simulated: true,
    commercialQuote: false,
    quote: buyerQuote(quote),
  };
}

export async function prepareStripeTestCheckout(quoteId: string): Promise<{
  code: "stripe_test_local_only";
  networkCall: false;
  message: string;
  checkout: CheckoutRecord;
}> {
  assertStripeTestMode();
  const quote = await requireOpenQuote(quoteId);
  const checkout = await openCheckout({
    quoteId: quote.quoteId,
    provider: "stripe",
    amountCents: quote.subtotalCents,
  });
  return {
    code: "stripe_test_local_only",
    networkCall: false,
    message:
      "Stripe test-mode checkout was prepared locally and was not sent to Stripe. Use Simulated payment for this demo. Real Stripe test-mode verification is still pending.",
    checkout,
  };
}

function buildPo(orderId: string, quote: StoredQuote): LocalPurchaseOrder {
  return {
    poNumber: "TEST-PO-" + orderId.slice(-12),
    test: true,
    status: "recorded_locally",
    sentToSupplier: false,
    deliverySink: "local_outbox",
    supplierLabel: "MPI",
    part: quote.sku,
    partDescription: quote.description,
    quantity: quote.quantity,
    shipTo: quote.shipTo,
    orderReference: orderId,
    quoteId: quote.quoteId,
    paymentStatus: "paid_simulated",
    paymentLabel: "Simulated payment",
    subtotalCents: quote.subtotalCents,
    currency: "usd",
    dropShipInstructions: quote.dropShipInstructions,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Buyer-facing simulated payment endpoint result.
 * Supplier PO records are stored locally for the owner desk and are intentionally
 * omitted from customer responses.
 */
export async function simulatePayment(input: {
  quoteId: string;
  checkoutId: string;
  outcome: PaymentOutcome;
}): Promise<{
  payment: {
    label: "Simulated payment";
    simulated: true;
    outcome: PaymentOutcome;
    duplicate: boolean;
  };
  order: BuyerOrderSummary | null;
}> {
  const quote = await getQuote(input.quoteId);
  if (!quote) throw new SandboxError("Quote not found.", 404, "quote_not_found");
  const result = await applySandboxPayment({
    eventId: `sim:${input.checkoutId}:${input.outcome}`,
    quoteId: quote.quoteId,
    checkoutId: input.checkoutId,
    source: "simulator",
    outcome: input.outcome,
    observedAmountCents: quote.subtotalCents,
    buildPo,
  });
  if (result.purchaseOrder && !result.duplicate) {
    await sandboxDelivery().deliver(result.purchaseOrder);
  }
  return {
    payment: {
      label: "Simulated payment",
      simulated: true,
      outcome: input.outcome,
      duplicate: result.duplicate,
    },
    order: result.orderId
      ? {
          orderId: result.orderId,
          orderReference: result.orderId,
          quoteId: quote.quoteId,
          status: "paid_sandbox",
          sku: quote.sku,
          description: quote.description,
          quantity: quote.quantity,
          unitPriceCents: quote.unitSellCents,
          subtotalCents: quote.subtotalCents,
          currency: "usd",
          shipTo: quote.shipTo,
          recordedLocally: true,
        }
      : null,
  };
}

export async function applyVerifiedStripePayment(input: {
  eventId: string;
  quoteId: string;
  checkoutId: string;
  outcome: PaymentOutcome;
  amountCents: number;
  currency: string;
}): Promise<{
  duplicate: boolean;
  orderId: string | null;
  purchaseOrder: LocalPurchaseOrder | null;
}> {
  if (input.currency.toLowerCase() !== "usd") {
    throw new SandboxError("Payment currency does not match the stored quote.", 400, "amount_mismatch");
  }
  const result = await applySandboxPayment({
    eventId: input.eventId,
    quoteId: input.quoteId,
    checkoutId: input.checkoutId,
    source: "stripe",
    outcome: input.outcome,
    observedAmountCents: input.amountCents,
    buildPo,
  });
  if (result.purchaseOrder && !result.duplicate) {
    await sandboxDelivery().deliver(result.purchaseOrder);
  }
  return result;
}

export async function rememberRuntimeHold(sku: string): Promise<void> {
  const key = sku.trim().toUpperCase();
  if (!key) throw new SandboxError("Enter a part number.", 400, "sku_required");
  await addRuntimeHold(key);
}

export async function ownerPurchaseOrders(): Promise<LocalPurchaseOrder[]> {
  return listPurchaseOrders();
}

export async function purchaseOrderCount(quoteId: string): Promise<number> {
  return countPurchaseOrdersForQuote(quoteId);
}

export async function publicCatalog() {
  return buyerCatalogView(await runtimeHoldSkus());
}

export function rejectBrowserMoney(body: Record<string, unknown>): void {
  const blocked = [
    "amountCents",
    "amount_total",
    "price",
    "unitPriceCents",
    "subtotalCents",
    "cardNumber",
    "cvc",
    "pan",
    "paymentIntent",
    "payment_intent",
  ];
  if (blocked.some((key) => key in body)) {
    throw new SandboxError(
      "Payment amount is confirmed on the server. This sandbox does not collect card data.",
      400,
      "browser_payment_rejected",
    );
  }
}
