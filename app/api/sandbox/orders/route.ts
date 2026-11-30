import { requireSandboxRequest } from "@/lib/sandbox/access";
import { sandboxFailure } from "@/lib/sandbox/http";
import { ownerPurchaseOrders } from "@/lib/sandbox/service";
import { ownerGuard } from "@/lib/owner-auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    requireSandboxRequest(req);
    await ownerGuard(req);
    const orders = await ownerPurchaseOrders();
    return Response.json({
      orders: orders.map((order) => ({
        ...order,
        sentToSupplier: false,
        notice: "Recorded in the local test outbox. Not sent to MPI.",
      })),
    });
  } catch (error) {
    return sandboxFailure(error);
  }
}
