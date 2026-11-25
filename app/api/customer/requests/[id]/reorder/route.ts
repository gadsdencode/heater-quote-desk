import { z } from "zod";
import { getAuthUserFromHeaders } from "@/lib/auth";
import { buildReorderDraftPatchForCustomer } from "@/lib/customer-history";
import { toCustomerSafeDraft } from "@/lib/customer-rfq";
import { getOrCreateCustomerSession } from "@/lib/customer-session";
import { publicFailure, publicGuard } from "@/lib/http";
import { isVerifiedCustomer } from "@/lib/owner-auth";
import { Problem, startNewCustomerDraft } from "@/lib/store";

export const dynamic = "force-dynamic";

const uuidSchema = z.string().uuid();

/**
 * Starts a brand-new RFQ draft prefilled with the details of one of the signed-in
 * customer's own saved requests, keeping the original request completely intact.
 */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  try {
    publicGuard(req);
    const user = await getAuthUserFromHeaders(req.headers);
    if (!user) {
      throw new Problem("Sign in to reuse a saved quote request.", 401);
    }
    if (!isVerifiedCustomer(user)) {
      throw new Problem("Customer account access required.", 403);
    }
    const { id } = await ctx.params;
    const parsedId = uuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw new Problem("Quote request not found.", 404);
    }

    const built = await buildReorderDraftPatchForCustomer({
      userId: user.id,
      sourceQuoteId: parsedId.data,
      fallbackName: user.name,
      fallbackEmail: user.email,
    });
    if (!built) {
      throw new Problem("Quote request not found.", 404);
    }

    const { session, setCookieHeader } = await getOrCreateCustomerSession(
      req,
      user,
    );
    const freshDraft = await startNewCustomerDraft(
      session.sessionId,
      built.patch,
    );

    const headers: Record<string, string> = {
      "Cache-Control": "private, no-store",
    };
    if (setCookieHeader) {
      headers["Set-Cookie"] = setCookieHeader;
    }

    return Response.json(
      {
        draft: toCustomerSafeDraft(freshDraft),
        sourceReference: built.sourceReference,
      },
      { headers },
    );
  } catch (err) {
    return publicFailure(err);
  }
}
