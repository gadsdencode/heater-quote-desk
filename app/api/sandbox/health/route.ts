import { isHostedSandboxPreview, requireSandboxRequest } from "@/lib/sandbox/access";
import { sandboxFailure } from "@/lib/sandbox/http";
import { modelServer } from "@/lib/model-server";
import { stripeAdapterStatus } from "@/lib/sandbox/stripe";
import { runtimeHoldSkus } from "@/lib/sandbox/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    requireSandboxRequest(req);
    await runtimeHoldSkus();
    const stripe = stripeAdapterStatus();
    if (isHostedSandboxPreview()) {
      return Response.json(
        {
          sandbox: true,
          mode: "hosted_preview",
          storage: "postgres_preview",
          isolatedPreviewDatabase: true,
          postgresConfigured: true,
          liveAiDisabled: !modelServer(),
          outboundEmailDisabled: true,
          stripe,
          supplierSink: "local_outbox",
          networkPayment: false,
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }
    return Response.json(
      {
        sandbox: true,
        mode: "local_lan",
        storage: "sqlite",
        postgresConfigured: false,
        databaseFile: "sandbox.sqlite",
        stripe,
        supplierSink: "local_outbox",
        networkPayment: false,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return sandboxFailure(error);
  }
}
