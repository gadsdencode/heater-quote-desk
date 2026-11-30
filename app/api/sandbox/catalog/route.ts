import { requireSandboxRequest } from "@/lib/sandbox/access";
import { sandboxFailure } from "@/lib/sandbox/http";
import { publicCatalog } from "@/lib/sandbox/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    requireSandboxRequest(req);
    return Response.json(await publicCatalog());
  } catch (error) {
    return sandboxFailure(error);
  }
}
