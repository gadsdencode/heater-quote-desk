import { z } from "zod";
import { getAuthUserFromHeaders, normalizeEmail } from "@/lib/auth";
import { resolveRawCustomerSessionForClaim } from "@/lib/customer-session";
import { publicFailure, publicGuard } from "@/lib/http";
import {
  bindCustomerSessionToUser,
  consumeRfqClaimToken,
  getCustomerDraft,
  linkQuoteToCustomerUser,
  Problem,
} from "@/lib/store";

export const dynamic = "force-dynamic";

const attachSchema = z
  .object({
    token: z.string().trim().min(16).max(256).optional(),
    draftId: z.string().uuid().optional(),
  })
  .refine((v) => Boolean(v.token || v.draftId), {
    message: "Provide a claim token or submitted request draft.",
  });

/**
 * Atomically links a submitted guest RFQ to the currently signed-in verified customer.
 * Requires BOTH:
 * 1. Verified authenticated Better Auth customer session, AND
 * 2. Cryptographic proof tied to the specific guest submission (either a short-lived
 *    single-use `claimToken` minted for that submission, OR the `rfq_session` cookie
 *    that created `draftId`) AND an exact match on the submitted email address.
 *
 * A typed email, company name, or quote reference alone NEVER proves ownership.
 */
export async function POST(req: Request) {
  try {
    publicGuard(req);
    const user = await getAuthUserFromHeaders(req.headers);
    if (!user) {
      throw new Problem("Sign in to save this quote request to your account.", 401);
    }
    if (!user.emailVerified) {
      throw new Problem(
        "Verify your email address before saving this quote request.",
        403,
      );
    }
    if (user.role !== "customer") {
      throw new Problem(
        "Customer quote requests can only be saved to a customer account.",
        403,
      );
    }

    const input = attachSchema.parse(await req.json());

    if (input.token) {
      const { link, alreadyClaimed } = await consumeRfqClaimToken({
        rawToken: input.token,
        userId: user.id,
        verifiedEmail: user.email,
      });
      return Response.json(
        {
          ok: true,
          quoteId: link.quoteId,
          reference: link.reference,
          alreadyClaimed,
          requestUrl: `/my-requests/${encodeURIComponent(link.quoteId)}`,
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    // Same-device claim via server-issued rfq_session cookie
    const session = await resolveRawCustomerSessionForClaim(req);
    if (!session) {
      throw new Problem(
        "Proof of the original quote submission is missing. Open the claim from the browser where you submitted it or use your verification link.",
        403,
      );
    }

    const draft = await getCustomerDraft(input.draftId!, session.sessionId);
    if (
      !draft ||
      draft.status !== "submitted" ||
      !draft.submittedQuoteId ||
      !draft.submittedReference
    ) {
      throw new Problem(
        "That quote request does not belong to this browser session.",
        403,
      );
    }

    if (normalizeEmail(draft.contactEmail) !== normalizeEmail(user.email)) {
      throw new Problem(
        "This quote request was submitted with a different email address and cannot be saved to this account.",
        403,
      );
    }

    const { link, alreadyLinked } = await linkQuoteToCustomerUser({
      userId: user.id,
      quoteId: draft.submittedQuoteId,
      draftId: draft.id,
      reference: draft.submittedReference,
      verifiedEmail: user.email,
    });

    await bindCustomerSessionToUser(session.sessionId, user.id).catch(() => {});

    return Response.json(
      {
        ok: true,
        quoteId: link.quoteId,
        reference: link.reference,
        alreadyClaimed: alreadyLinked,
        requestUrl: `/my-requests/${encodeURIComponent(link.quoteId)}`,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    return publicFailure(err);
  }
}
