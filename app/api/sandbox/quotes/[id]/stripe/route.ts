import { requireSandboxRequest } from "@/lib/sandbox/access";
import { sandboxFailure } from "@/lib/sandbox/http";
import { prepareStripeTestCheckout, rejectBrowserMoney } from "@/lib/sandbox/service";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    requireSandboxRequest(req);
    const text = await req.text();
    if (text.trim()) rejectBrowserMoney(JSON.parse(text) as Record<string, unknown>);
    const { id } = await context.params;
    return Response.json(await prepareStripeTestCheckout(id));
  } catch (error) {
    return sandboxFailure(error);
  }
}
