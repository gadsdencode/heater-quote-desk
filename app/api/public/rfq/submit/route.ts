import { getOptionalAuthUserFromHeaders } from "@/lib/auth";
import { publicFailure, publicGuard } from "@/lib/http";
import { isVerifiedCustomer } from "@/lib/owner-auth";
import { requireCustomerSession } from "@/lib/customer-session";
import {
  buildCustomerReceipt,
  toCustomerSafeDraft,
} from "@/lib/customer-rfq";
import { checkPublicRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { assertSandboxIsolated, sandboxEnabled } from "@/lib/sandbox/access";
import { submitCustomerDraft } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    publicGuard(req);
    if (sandboxEnabled()) {
      assertSandboxIsolated();
    }
    const authUser = await getOptionalAuthUserFromHeaders(req.headers);
    const session = await requireCustomerSession(req, authUser);
    checkPublicRateLimit({
      bucket: "rfq-submit",
      key: session.sessionId,
      maxRequests: 20,
      windowMs: 10 * 60 * 1000,
    });
    checkPublicRateLimit({
      bucket: "rfq-submit-ip",
      key: clientIpFromRequest(req),
      maxRequests: 60,
      windowMs: 10 * 60 * 1000,
    });
    const verifiedCustomer = isVerifiedCustomer(authUser)
      ? { userId: authUser.id, email: authUser.email }
      : null;
    const result = await submitCustomerDraft(
      session.activeDraftId,
      session.sessionId,
      verifiedCustomer,
    );
    return Response.json(
      {
        draft: toCustomerSafeDraft(result.draft),
        receipt: buildCustomerReceipt(result.draft),
        alreadySubmitted: result.alreadySubmitted,
        linkedRequestId: result.linkedRequestId,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    return publicFailure(e);
  }
}
