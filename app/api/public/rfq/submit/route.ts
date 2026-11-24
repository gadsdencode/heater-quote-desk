import { publicFailure, publicGuard } from "@/lib/http";
import { requireCustomerSession } from "@/lib/customer-session";
import {
  buildCustomerReceipt,
  toCustomerSafeDraft,
} from "@/lib/customer-rfq";
import { checkPublicRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { submitCustomerDraft } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    publicGuard(req);
    const session = await requireCustomerSession(req);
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
    const result = await submitCustomerDraft(
      session.activeDraftId,
      session.sessionId,
    );
    return Response.json(
      {
        draft: toCustomerSafeDraft(result.draft),
        receipt: buildCustomerReceipt(result.draft),
        alreadySubmitted: result.alreadySubmitted,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    return publicFailure(e);
  }
}
