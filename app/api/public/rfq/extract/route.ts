import { z } from "zod";
import { publicFailure, publicGuard } from "@/lib/http";
import { requireCustomerSession } from "@/lib/customer-session";
import { extractCustomerUploads } from "@/lib/customer-extract";
import { toCustomerSafeDraft } from "@/lib/customer-rfq";
import { checkPublicRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import {
  listCustomerDraftFileIds,
  Problem,
  updateCustomerAttachmentStatus,
} from "@/lib/store";

export const dynamic = "force-dynamic";

const extractBodySchema = z.object({
  fileIds: z.array(z.string().uuid()).max(4).optional(),
});

export async function POST(req: Request) {
  try {
    publicGuard(req);
    const session = await requireCustomerSession(req);
    checkPublicRateLimit({
      bucket: "rfq-extract",
      key: session.sessionId,
      maxRequests: 15,
      windowMs: 10 * 60 * 1000,
    });
    checkPublicRateLimit({
      bucket: "rfq-extract-ip",
      key: clientIpFromRequest(req),
      maxRequests: 50,
      windowMs: 10 * 60 * 1000,
    });
    const body = extractBodySchema.parse(await req.json().catch(() => ({})));
    const ownedIds = await listCustomerDraftFileIds(
      session.activeDraftId,
      session.sessionId,
    );
    const ownedSet = new Set(ownedIds);
    const requested = body.fileIds?.length
      ? body.fileIds.filter((id) => ownedSet.has(id))
      : ownedIds.slice(0, 4);

    if (!requested.length) {
      throw new Problem(
        "Attach a photo or PDF first so we can read details from it.",
        400,
      );
    }

    const outcome = await extractCustomerUploads({
      sessionId: session.sessionId,
      draftId: session.activeDraftId,
      fileIds: requested,
    });

    const updatedDraft = await updateCustomerAttachmentStatus(
      session.activeDraftId,
      session.sessionId,
      outcome.fileResults.map((r) => ({
        fileId: r.fileId,
        ocrStatus: r.status,
        ocrNote: r.note,
      })),
      outcome.suggestions,
    );

    return Response.json(
      {
        draft: toCustomerSafeDraft(updatedDraft),
        fileResults: outcome.fileResults,
        suggestions: outcome.suggestions,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    return publicFailure(e);
  }
}
