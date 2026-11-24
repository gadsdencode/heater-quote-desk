import { z } from "zod";
import { publicFailure, publicGuard } from "@/lib/http";
import { modelServer } from "@/lib/model-server";
import {
  getOrCreateCustomerSession,
  requireCustomerSession,
  resolveCustomerSession,
} from "@/lib/customer-session";
import {
  customerDraftPatchSchema,
  toCustomerSafeDraft,
} from "@/lib/customer-rfq";
import { checkPublicRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import {
  patchCustomerDraft,
  startNewCustomerDraft,
} from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    publicGuard(req);
    const existing = await resolveCustomerSession(req);
    if (!existing) {
      checkPublicRateLimit({
        bucket: "rfq-session-create-ip",
        key: clientIpFromRequest(req),
        maxRequests: 60,
        windowMs: 10 * 60 * 1000,
      });
    }
    const { draft, setCookieHeader } = await getOrCreateCustomerSession(req);
    const headers: Record<string, string> = {
      "Cache-Control": "private, no-store",
    };
    if (setCookieHeader) {
      headers["Set-Cookie"] = setCookieHeader;
    }
    return Response.json(
      {
        draft: toCustomerSafeDraft(draft),
        aiAvailable: Boolean(modelServer()),
      },
      { headers },
    );
  } catch (e) {
    return publicFailure(e);
  }
}

export async function PATCH(req: Request) {
  try {
    publicGuard(req);
    const session = await requireCustomerSession(req);
    checkPublicRateLimit({
      bucket: "rfq-draft-patch",
      key: session.sessionId,
      maxRequests: 160,
      windowMs: 5 * 60 * 1000,
    });
    const raw = await req.json();
    const patch = customerDraftPatchSchema.parse(raw);
    const updated = await patchCustomerDraft(
      session.activeDraftId,
      session.sessionId,
      patch,
    );
    return Response.json(
      { draft: toCustomerSafeDraft(updated) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    return publicFailure(e);
  }
}

export async function POST(req: Request) {
  try {
    publicGuard(req);
    const session = await requireCustomerSession(req);
    checkPublicRateLimit({
      bucket: "rfq-draft-new",
      key: session.sessionId,
      maxRequests: 20,
      windowMs: 10 * 60 * 1000,
    });
    const body = z.object({ action: z.literal("new") }).parse(await req.json());
    if (body.action === "new") {
      const fresh = await startNewCustomerDraft(session.sessionId);
      return Response.json(
        {
          draft: toCustomerSafeDraft(fresh),
          aiAvailable: Boolean(modelServer()),
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }
    return Response.json({ error: "Unsupported action." }, { status: 400 });
  } catch (e) {
    return publicFailure(e);
  }
}
