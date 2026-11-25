import { z } from "zod";
import { getOptionalAuthUserFromHeaders } from "@/lib/auth";
import { publicFailure, publicGuard } from "@/lib/http";
import { isVerifiedCustomer } from "@/lib/owner-auth";
import { requireCustomerSession } from "@/lib/customer-session";
import { buildCustomerReceipt } from "@/lib/customer-rfq";
import {
  getCustomerDraft,
  getCustomerLinkForDraft,
  Problem,
} from "@/lib/store";

export const dynamic = "force-dynamic";

const uuidSchema = z.string().uuid();

export async function GET(req: Request) {
  try {
    publicGuard(req);
    const authUser = await getOptionalAuthUserFromHeaders(req.headers);
    const session = await requireCustomerSession(req, authUser);
    const u = new URL(req.url);
    const requestedDraftId = u.searchParams.get("draftId");
    const targetId = requestedDraftId
      ? uuidSchema.parse(requestedDraftId)
      : session.activeDraftId;
    const draft = await getCustomerDraft(targetId, session.sessionId);
    if (!draft || draft.status !== "submitted" || !draft.submittedReference) {
      throw new Problem("Submitted receipt not found.", 404);
    }
    const verifiedCustomer = isVerifiedCustomer(authUser) ? authUser : null;
    let linkedRequestId: string | null = null;
    if (verifiedCustomer) {
      const link = await getCustomerLinkForDraft(draft.id);
      if (link && link.userId === verifiedCustomer.id) {
        linkedRequestId = link.quoteId;
      }
    }
    return Response.json(
      { receipt: buildCustomerReceipt(draft), linkedRequestId },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    return publicFailure(e);
  }
}
