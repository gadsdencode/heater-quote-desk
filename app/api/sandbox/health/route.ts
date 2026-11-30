import { requireSandboxRequest } from "@/lib/sandbox/access";
import { sandboxFailure } from "@/lib/sandbox/http";
import { stripeAdapterStatus } from "@/lib/sandbox/stripe";
import { runtimeHoldSkus } from "@/lib/sandbox/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    requireSandboxRequest(req);
    await runtimeHoldSkus();
    const stripe = stripeAdapterStatus();
    return Response.json({
      sandbox: true,
      storage: "sqlite",
      postgresConfigured: false,
      databaseFile: "sandbox.sqlite",
      stripe,
      supplierSink: "local_outbox",
      networkPayment: false,
    });
  } catch (error) {
    return sandboxFailure(error);
  }
}
