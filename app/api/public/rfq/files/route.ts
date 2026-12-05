import { publicFailure, publicGuard } from "@/lib/http";
import { requireCustomerSession } from "@/lib/customer-session";
import {
  ALLOWED_CUSTOMER_MIMES,
  MAX_CUSTOMER_FILE_BYTES,
  toCustomerSafeDraft,
} from "@/lib/customer-rfq";
import { checkPublicRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { assertSandboxIsolated, sandboxEnabled } from "@/lib/sandbox/access";
import { addCustomerDraftFile, Problem } from "@/lib/store";

export const dynamic = "force-dynamic";

function matchesFileSignature(mime: string, bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  if (mime === "application/pdf") {
    return (
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46
    );
  }
  if (mime === "image/png") {
    return (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    );
  }
  if (mime === "image/jpeg") {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === "image/webp") {
    return (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    );
  }
  return false;
}

export async function POST(req: Request) {
  try {
    publicGuard(req);
    if (sandboxEnabled()) assertSandboxIsolated();
    const session = await requireCustomerSession(req);
    checkPublicRateLimit({
      bucket: "rfq-upload",
      key: session.sessionId,
      maxRequests: 24,
      windowMs: 10 * 60 * 1000,
    });
    checkPublicRateLimit({
      bucket: "rfq-upload-ip",
      key: clientIpFromRequest(req),
      maxRequests: 80,
      windowMs: 10 * 60 * 1000,
    });
    if (!req.headers.get("content-type")?.startsWith("multipart/form-data")) {
      throw new Problem("Upload a JPG, PNG, WebP or PDF file.", 400);
    }
    const form = await req.formData();
    const f = form.get("file");
    if (
      !(f instanceof File) ||
      !f.size ||
      f.size > MAX_CUSTOMER_FILE_BYTES ||
      !(ALLOWED_CUSTOMER_MIMES as readonly string[]).includes(f.type)
    ) {
      throw new Problem("Choose a JPG, PNG, WebP or PDF file up to 8 MB.", 400);
    }
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (!matchesFileSignature(f.type, bytes)) {
      throw new Problem(
        "This file does not match its file type. Please upload a valid JPG, PNG, WebP or PDF.",
        400,
      );
    }
    const cleanName = f.name.replace(/[\r\n\\/]+/g, "_").slice(0, 200) || "attachment";
    const { attachment, draft } = await addCustomerDraftFile({
      sessionId: session.sessionId,
      draftId: session.activeDraftId,
      name: cleanName,
      mime: f.type,
      bytes,
    });
    return Response.json(
      { attachment, draft: toCustomerSafeDraft(draft) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    return publicFailure(e);
  }
}
