import {
  assertSandboxHost,
  assertSandboxIsolated,
  sandboxEnabled,
} from "@/lib/sandbox/access";
import { SandboxError } from "@/lib/sandbox/errors";
import { sandboxFailure } from "@/lib/sandbox/http";
import { applyVerifiedStripePayment } from "@/lib/sandbox/service";
import { verifyStripeEvent } from "@/lib/sandbox/stripe";
import type { PaymentOutcome } from "@/lib/sandbox/store";

export const dynamic = "force-dynamic";

function outcomeFor(event: {
  type: string;
  paymentStatus: string;
}): PaymentOutcome | null {
  if (event.type === "checkout.session.completed" && event.paymentStatus === "paid") {
    return "paid";
  }
  if (event.type === "checkout.session.completed" && event.paymentStatus === "unpaid") {
    return "unpaid";
  }
  if (event.type === "checkout.session.expired") return "canceled";
  if (event.type === "payment_intent.payment_failed") return "failed";
  return null;
}

export async function POST(req: Request) {
  try {
    if (!sandboxEnabled()) throw new SandboxError("Not found", 404, "not_found");
    assertSandboxIsolated();
    assertSandboxHost(req.headers.get("host"));
    const raw = await req.text();
    const event = verifyStripeEvent(raw, req.headers.get("stripe-signature"));
    const outcome = outcomeFor(event);
    if (!outcome) {
      throw new SandboxError(
        "This Stripe event does not change the order.",
        400,
        "stripe_event_ignored",
      );
    }
    const checkoutId = (() => {
      try {
        const body = JSON.parse(raw) as {
          data?: { object?: { metadata?: { checkoutId?: unknown } } };
        };
        const value = body.data?.object?.metadata?.checkoutId;
        return typeof value === "string" ? value : "";
      } catch {
        return "";
      }
    })();
    if (!checkoutId) {
      throw new SandboxError(
        "Stripe event is missing the checkout identity.",
        400,
        "stripe_event_invalid",
      );
    }
    const result = await applyVerifiedStripePayment({
      eventId: event.eventId,
      quoteId: event.quoteId,
      checkoutId,
      outcome,
      amountCents: event.amountCents,
      currency: event.currency,
    });
    return Response.json({
      received: true,
      duplicate: result.duplicate,
      orderCreated: Boolean(result.orderId) && outcome === "paid",
      purchaseOrder: result.purchaseOrder
        ? {
            poNumber: result.purchaseOrder.poNumber,
            status: result.purchaseOrder.status,
            sentToSupplier: false,
            deliverySink: "local_outbox",
          }
        : null,
    });
  } catch (error) {
    return sandboxFailure(error);
  }
}
