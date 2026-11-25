import { z } from "zod";
import { getAuthUserFromHeaders } from "@/lib/auth";
import { getCustomerSavedRequestDetail } from "@/lib/customer-history";
import { publicFailure, publicGuard } from "@/lib/http";
import { isVerifiedCustomer } from "@/lib/owner-auth";
import { Problem } from "@/lib/store";

export const dynamic = "force-dynamic";

const uuidSchema = z.string().uuid();

export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  try {
    publicGuard(req);
    const user = await getAuthUserFromHeaders(req.headers);
    if (!user) {
      throw new Problem("Sign in to view this quote request.", 401);
    }
    if (!isVerifiedCustomer(user)) {
      throw new Problem("Customer account access required.", 403);
    }
    const { id } = await ctx.params;
    const parsedId = uuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw new Problem("Quote request not found.", 404);
    }
    const detail = await getCustomerSavedRequestDetail(user.id, parsedId.data);
    if (!detail) {
      throw new Problem("Quote request not found.", 404);
    }
    return Response.json(
      { request: detail },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    return publicFailure(err);
  }
}
