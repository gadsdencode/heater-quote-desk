import { requireSandboxRequest } from "@/lib/sandbox/access";
import { sandboxFailure } from "@/lib/sandbox/http";
import { createSimulatorCheckout, rejectBrowserMoney } from "@/lib/sandbox/service";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    requireSandboxRequest(req);
    const text = await req.text();
    if (text.trim()) {
      const body = JSON.parse(text) as Record<string, unknown>;
      rejectBrowserMoney(body);
    }
    const { id } = await context.params;
    return Response.json(await createSimulatorCheckout(id));
  } catch (error) {
    return sandboxFailure(error);
  }
}
