import { getAuthUserFromHeaders } from "@/lib/auth";
import { listCustomerSavedRequests } from "@/lib/customer-history";
import { publicFailure, publicGuard } from "@/lib/http";
import { isVerifiedCustomer } from "@/lib/owner-auth";
import { Problem } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    publicGuard(req);
    const user = await getAuthUserFromHeaders(req.headers);
    if (!user) {
      throw new Problem("Sign in to view your saved quote requests.", 401);
    }
    if (!isVerifiedCustomer(user)) {
      throw new Problem("Customer account access required.", 403);
    }
    const requests = await listCustomerSavedRequests(user.id);
    return Response.json(
      { requests },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    return publicFailure(err);
  }
}
