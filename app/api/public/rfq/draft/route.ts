import { z } from "zod";
import { getOptionalAuthUserFromHeaders } from "@/lib/auth";
import { publicFailure, publicGuard } from "@/lib/http";
import { modelServer } from "@/lib/model-server";
import { isVerifiedCustomer } from "@/lib/owner-auth";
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
import { assertSandboxIsolated, sandboxEnabled } from "@/lib/sandbox/access";
import {
  chatThreadHasMessages,
  getCustomerLinkForDraft,
  patchCustomerDraft,
  startNewCustomerDraft,
} from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    publicGuard(req);
    if (sandboxEnabled()) assertSandboxIsolated();
    const authUser = await getOptionalAuthUserFromHeaders(req.headers);
    const existing = await resolveCustomerSession(req, authUser);
    if (!existing) {
      checkPublicRateLimit({
        bucket: "rfq-session-create-ip",
        key: clientIpFromRequest(req),
        maxRequests: 60,
        windowMs: 10 * 60 * 1000,
      });
    }
    const { draft, setCookieHeader } = await getOrCreateCustomerSession(
      req,
      authUser,
    );
    const verifiedCustomer = isVerifiedCustomer(authUser) ? authUser : null;
    let linkedRequestId: string | null = null;
    if (draft.status === "submitted" && verifiedCustomer) {
      const link = await getCustomerLinkForDraft(draft.id);
      if (link && link.userId === verifiedCustomer.id) {
        linkedRequestId = link.quoteId;
      }
    }
    const hasEarlierMessages = existing
      ? await chatThreadHasMessages(draft.id)
      : false;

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
        linkedRequestId,
        hasEarlierMessages,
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
    if (sandboxEnabled()) assertSandboxIsolated();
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
    if (sandboxEnabled()) assertSandboxIsolated();
    const authUser = await getOptionalAuthUserFromHeaders(req.headers);
    const session = await requireCustomerSession(req, authUser);
    checkPublicRateLimit({
      bucket: "rfq-draft-new",
      key: session.sessionId,
      maxRequests: 20,
      windowMs: 10 * 60 * 1000,
    });
    const body = z.object({ action: z.literal("new") }).parse(await req.json());
    if (body.action === "new") {
      const verifiedCustomer = isVerifiedCustomer(authUser) ? authUser : null;
      const fresh = await startNewCustomerDraft(
        session.sessionId,
        verifiedCustomer
          ? {
              contactName: verifiedCustomer.name || undefined,
              contactEmail: verifiedCustomer.email || undefined,
            }
          : undefined,
      );
      return Response.json(
        {
          draft: toCustomerSafeDraft(fresh),
          aiAvailable: Boolean(modelServer()),
          linkedRequestId: null,
          hasEarlierMessages: false,
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }
    return Response.json({ error: "Unsupported action." }, { status: 400 });
  } catch (e) {
    return publicFailure(e);
  }
}
