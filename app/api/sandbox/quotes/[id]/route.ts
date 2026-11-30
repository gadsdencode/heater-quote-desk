import { requireSandboxRequest } from "@/lib/sandbox/access";
import { sandboxFailure } from "@/lib/sandbox/http";
import { readBuyerQuote } from "@/lib/sandbox/service";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    requireSandboxRequest(req);
    const { id } = await context.params;
    return Response.json(await readBuyerQuote(id));
  } catch (error) {
    return sandboxFailure(error);
  }
}
