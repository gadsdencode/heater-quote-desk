import { requireSandboxRequest } from "@/lib/sandbox/access";
import { SandboxError } from "@/lib/sandbox/errors";
import { sandboxFailure } from "@/lib/sandbox/http";
import { createQuote, rejectBrowserMoney } from "@/lib/sandbox/service";
import type { ShipTo } from "@/lib/sandbox/store";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    requireSandboxRequest(req);
    const body = (await req.json()) as Record<string, unknown>;
    rejectBrowserMoney(body);
    const kind = body.kind === "custom" ? "custom" : "catalog";
    const result = await createQuote({
      kind,
      sku: typeof body.sku === "string" ? body.sku : "",
      description: typeof body.description === "string" ? body.description : "",
      quantity: typeof body.quantity === "number" ? body.quantity : undefined,
      shipTo: (body.shipTo || undefined) as ShipTo | undefined,
      idempotencyKey: req.headers.get("idempotency-key"),
    });
    if ("handoff" in result) {
      throw new SandboxError(
        "This is not a standard catalog item. The quoting desk needs to review it.",
        422,
        result.code,
        { handoff: result.handoff },
      );
    }
    return Response.json(result.quote, { status: result.reused ? 200 : 201 });
  } catch (error) {
    return sandboxFailure(error);
  }
}
