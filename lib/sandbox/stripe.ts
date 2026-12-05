import { createHmac, timingSafeEqual } from "node:crypto";
import { SandboxError } from "./errors";

export type StripeKeyClass = "absent" | "test" | "live" | "invalid";

/** Classifies a key without logging it. This module never calls Stripe. */
export function classifyStripeSecret(secret: string | undefined): StripeKeyClass {
  const value = (secret || "").trim();
  if (!value) return "absent";
  if (
    value.startsWith("sk_live_") ||
    value.startsWith("rk_live_") ||
    value.startsWith("pk_live_")
  ) {
    return "live";
  }
  if (value.startsWith("sk_test_") || value.startsWith("rk_test_")) return "test";
  return "invalid";
}

export function stripeAdapterStatus():
  | "not_configured"
  | "test_adapter_local_only"
  | "live_rejected" {
  const key = classifyStripeSecret(process.env.STRIPE_SECRET_KEY);
  if (key === "live" || key === "invalid") return "live_rejected";
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim() || "";
  if (key === "test" && secret) return "test_adapter_local_only";
  return "not_configured";
}

export function assertStripeTestMode(): void {
  const key = classifyStripeSecret(process.env.STRIPE_SECRET_KEY);
  if (key === "live" || key === "invalid") {
    throw new SandboxError(
      "Live Stripe keys and events are rejected.",
      403,
      "stripe_live_rejected",
    );
  }
  if (key !== "test" || !process.env.STRIPE_WEBHOOK_SECRET?.trim()) {
    throw new SandboxError(
      "Stripe test-mode checkout is not configured. Use Simulated payment.",
      503,
      "stripe_test_not_configured",
    );
  }
}

export type VerifiedStripeEvent = {
  eventId: string;
  type: string;
  livemode: boolean;
  amountCents: number;
  currency: string;
  paymentStatus: string;
  quoteId: string;
};

function signaturesMatch(expectedHex: string, presentedHex: string): boolean {
  const expected = Buffer.from(expectedHex, "utf8");
  const presented = Buffer.from(presentedHex, "utf8");
  if (expected.length !== presented.length) return false;
  return timingSafeEqual(expected, presented);
}

export function verifyStripeEvent(rawBody: string, header: string | null): VerifiedStripeEvent {
  assertStripeTestMode();
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim() || "";
  if (!header) {
    throw new SandboxError("Stripe signature is missing.", 401, "stripe_signature_invalid");
  }
  const parts = new Map<string, string>();
  for (const piece of header.split(",")) {
    const index = piece.indexOf("=");
    if (index > 0) parts.set(piece.slice(0, index), piece.slice(index + 1));
  }
  const timestamp = Number(parts.get("t"));
  const v1 = parts.get("v1") || "";
  if (!Number.isFinite(timestamp) || !v1) {
    throw new SandboxError("Stripe signature is missing.", 401, "stripe_signature_invalid");
  }
  const age = Math.abs(Math.floor(Date.now() / 1000) - timestamp);
  if (age > 300) {
    throw new SandboxError("Stripe signature is expired.", 401, "stripe_signature_invalid");
  }
  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  if (!signaturesMatch(expected, v1)) {
    throw new SandboxError("Stripe signature is invalid.", 401, "stripe_signature_invalid");
  }
  let event: {
    id?: unknown;
    type?: unknown;
    livemode?: unknown;
    data?: { object?: Record<string, unknown> };
  };
  try {
    event = JSON.parse(rawBody) as typeof event;
  } catch {
    throw new SandboxError("Stripe event could not be read.", 400, "stripe_event_invalid");
  }
  if (event.livemode !== false) {
    throw new SandboxError(
      "Live Stripe keys and events are rejected.",
      403,
      "stripe_live_rejected",
    );
  }
  const object = event.data?.object || {};
  const metadata = (object.metadata || {}) as { quoteId?: unknown };
  const quoteId = typeof metadata.quoteId === "string" ? metadata.quoteId : "";
  const amount = object.amount_total;
  const currency = typeof object.currency === "string" ? object.currency : "";
  const paymentStatus =
    typeof object.payment_status === "string" ? object.payment_status : "";
  if (!event.id || typeof event.id !== "string" || !quoteId) {
    throw new SandboxError("Stripe event is missing the order identity.", 400, "stripe_event_invalid");
  }
  if (typeof amount !== "number" || !Number.isInteger(amount)) {
    throw new SandboxError("Stripe event amount is invalid.", 400, "stripe_amount_invalid");
  }
  return {
    eventId: event.id,
    type: typeof event.type === "string" ? event.type : "",
    livemode: false,
    amountCents: amount,
    currency,
    paymentStatus,
    quoteId,
  };
}
