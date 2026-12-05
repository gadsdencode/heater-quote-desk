import { requireSandboxRequest } from "@/lib/sandbox/access";
import { SandboxError } from "@/lib/sandbox/errors";
import { sandboxFailure } from "@/lib/sandbox/http";
import { rejectBrowserMoney, simulatePayment } from "@/lib/sandbox/service";
import type { PaymentOutcome } from "@/lib/sandbox/store";

export const dynamic = "force-dynamic";

const OUTCOMES = new Set<PaymentOutcome>(["paid", "failed", "canceled", "unpaid"]);

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    requireSandboxRequest(req);
    const body = (await req.json()) as Record<string, unknown>;
    rejectBrowserMoney(body);
    const outcome = body.outcome;
    if (typeof outcome !== "string" || !OUTCOMES.has(outcome as PaymentOutcome)) {
      throw new SandboxError(
        "Choose a simulated payment result.",
        400,
        "payment_outcome_required",
      );
    }
    const checkoutId = typeof body.checkoutId === "string" ? body.checkoutId : "";
    if (!checkoutId) {
      throw new SandboxError(
        "Start a simulated checkout before recording a payment.",
        400,
        "checkout_required",
      );
    }
    const { id } = await context.params;
    return Response.json(
      await simulatePayment({
        quoteId: id,
        checkoutId,
        outcome: outcome as PaymentOutcome,
      }),
    );
  } catch (error) {
    return sandboxFailure(error);
  }
}
