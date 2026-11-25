import { z } from "zod";
import {
  deleteUnverifiedAuthUser,
  ensureAuthReady,
  findAuthUserByEmail,
  normalizeEmail,
} from "@/lib/auth";
import { resolveRawCustomerSessionForClaim } from "@/lib/customer-session";
import { runWithEmailDeliveryTracker } from "@/lib/email";
import { publicFailure, publicGuard } from "@/lib/http";
import { checkPublicRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import {
  createRfqClaimToken,
  getCustomerDraft,
  getCustomerLinkForQuote,
  Problem,
} from "@/lib/store";

export const dynamic = "force-dynamic";

const startClaimSchema = z.object({
  draftId: z.string().uuid(),
  email: z.string().trim().email().max(254),
  name: z.string().trim().min(1).max(160),
  password: z.string().min(8).max(128),
});

/**
 * Starts post-submission account creation for a guest who holds the `rfq_session`
 * proof for a submitted draft. Always creates a `customer` role account and sends
 * a verification email carrying a short-lived, single-use claim token callback URL
 * so verification works on the same device or a fresh browser/device.
 *
 * If email delivery fails, the submitted guest RFQ and receipt remain completely intact.
 */
export async function POST(req: Request) {
  try {
    publicGuard(req);
    const session = await resolveRawCustomerSessionForClaim(req);
    if (!session) {
      throw new Problem(
        "This receipt session is required to save the request to an account.",
        401,
      );
    }

    checkPublicRateLimit({
      bucket: "rfq-claim-start",
      key: session.sessionId,
      maxRequests: 15,
      windowMs: 10 * 60 * 1000,
    });
    checkPublicRateLimit({
      bucket: "rfq-claim-start-ip",
      key: clientIpFromRequest(req),
      maxRequests: 40,
      windowMs: 10 * 60 * 1000,
    });

    const input = startClaimSchema.parse(await req.json());
    const draft = await getCustomerDraft(input.draftId, session.sessionId);
    if (
      !draft ||
      draft.status !== "submitted" ||
      !draft.submittedQuoteId ||
      !draft.submittedReference
    ) {
      throw new Problem("Submitted quote request not found in this session.", 404);
    }

    const submittedEmail = normalizeEmail(draft.contactEmail);
    const requestedEmail = normalizeEmail(input.email);
    if (!submittedEmail || requestedEmail !== submittedEmail) {
      throw new Problem(
        "Use the email address submitted on this quote request to verify and save it to an account.",
        403,
      );
    }

    const existingLink = await getCustomerLinkForQuote(draft.submittedQuoteId);
    if (existingLink) {
      throw new Problem(
        "This quote request is already saved to an account. Sign in to view it in My requests.",
        409,
      );
    }

    const auth = await ensureAuthReady();
    const existingUser = await findAuthUserByEmail(requestedEmail);

    if (existingUser && existingUser.emailVerified) {
      return Response.json(
        {
          code: "ACCOUNT_EXISTS",
          error:
            "An account with this email already exists. Choose Sign in to save this request to your account.",
        },
        { status: 409 },
      );
    }

    const { rawToken } = await createRfqClaimToken({
      draftId: draft.id,
      quoteId: draft.submittedQuoteId,
      sessionId: session.sessionId,
      targetEmail: submittedEmail,
      purpose: "signup_verify",
      ttlMinutes: 60,
    });

    const callbackURL = `/claim?token=${encodeURIComponent(rawToken)}`;

    if (existingUser && !existingUser.emailVerified) {
      const { email: delivery } = await runWithEmailDeliveryTracker(async () => {
        await auth.api.sendVerificationEmail({
          body: {
            email: requestedEmail,
            callbackURL,
          },
          headers: req.headers,
        });
      });

      if (delivery.error) {
        return Response.json(
          {
            error:
              "We could not send the verification email right now, but your quote request and receipt are safely saved. Please retry in a moment.",
            receiptIntact: true,
            reference: draft.submittedReference,
          },
          { status: 503 },
        );
      }

      return Response.json(
        {
          ok: true,
          email: requestedEmail,
          reference: draft.submittedReference,
          message: `We sent a fresh verification link to ${requestedEmail}. Open it on any device to verify your email and save request ${draft.submittedReference}.`,
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    let createdUserId: string | null = null;
    try {
      const { result, email: delivery } = await runWithEmailDeliveryTracker(
        async () => {
          return auth.api.signUpEmail({
            body: {
              email: requestedEmail,
              password: input.password,
              name: input.name,
              callbackURL,
            },
            headers: req.headers,
          });
        },
      );
      createdUserId = result?.user?.id ?? null;

      if (delivery.error) {
        if (createdUserId) {
          await deleteUnverifiedAuthUser(createdUserId).catch(() => {});
        }
        return Response.json(
          {
            error:
              "We could not send the verification email right now, but your quote request and receipt are safely saved. Please retry in a moment.",
            receiptIntact: true,
            reference: draft.submittedReference,
          },
          { status: 503 },
        );
      }
    } catch (err) {
      if (createdUserId) {
        await deleteUnverifiedAuthUser(createdUserId).catch(() => {});
      }
      throw err;
    }

    return Response.json(
      {
        ok: true,
        email: requestedEmail,
        reference: draft.submittedReference,
        message: `Verification email sent to ${requestedEmail}. Open the link on any device to verify your email and save request ${draft.submittedReference} to your account.`,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    return publicFailure(err);
  }
}
