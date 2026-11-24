import { z } from "zod";
import { publicFailure, publicGuard } from "@/lib/http";
import { requireCustomerSession } from "@/lib/customer-session";
import { toCustomerSafeDraft } from "@/lib/customer-rfq";
import {
  getCustomerOwnedFile,
  Problem,
  removeCustomerDraftFile,
} from "@/lib/store";

export const dynamic = "force-dynamic";

const uuidSchema = z.string().uuid();

export async function GET(
  req: Request,
  c: { params: Promise<{ id: string }> },
) {
  try {
    publicGuard(req);
    const session = await requireCustomerSession(req);
    const parsed = uuidSchema.safeParse((await c.params).id);
    if (!parsed.success) throw new Problem("Attachment not found.", 404);
    const f = await getCustomerOwnedFile(parsed.data, session.sessionId);
    return new Response(new Uint8Array(f.bytes), {
      headers: {
        "Content-Type": f.mime,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
        "Cache-Control": "private, no-store",
        "Content-Disposition":
          "inline; filename*=UTF-8''" + encodeURIComponent(f.name),
      },
    });
  } catch (e) {
    return publicFailure(e);
  }
}

export async function DELETE(
  req: Request,
  c: { params: Promise<{ id: string }> },
) {
  try {
    publicGuard(req);
    const session = await requireCustomerSession(req);
    const parsed = uuidSchema.safeParse((await c.params).id);
    if (!parsed.success) throw new Problem("Attachment not found.", 404);
    const draft = await removeCustomerDraftFile(
      parsed.data,
      session.activeDraftId,
      session.sessionId,
    );
    return Response.json(
      { draft: toCustomerSafeDraft(draft) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    return publicFailure(e);
  }
}
