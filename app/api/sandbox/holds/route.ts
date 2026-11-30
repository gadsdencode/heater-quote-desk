import { requireSandboxRequest } from "@/lib/sandbox/access";
import { sandboxFailure } from "@/lib/sandbox/http";
import { rememberRuntimeHold } from "@/lib/sandbox/service";
import { ownerGuard } from "@/lib/owner-auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    requireSandboxRequest(req);
    await ownerGuard(req);
    const body = (await req.json()) as { sku?: unknown };
    if (typeof body.sku !== "string") {
      return Response.json({ error: "Enter a part number.", code: "sku_required" }, { status: 400 });
    }
    await rememberRuntimeHold(body.sku);
    return Response.json({ held: true, sku: body.sku.trim().toUpperCase() });
  } catch (error) {
    return sandboxFailure(error);
  }
}
