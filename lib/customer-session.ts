import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import {
  createCustomerSession,
  getCustomerDraft,
  getCustomerSessionByTokenHash,
  Problem,
  type StoredCustomerSession,
} from "./store";
import { parseCookieHeader } from "./owner-auth";
import type { CustomerDraft } from "./customer-rfq";

export const CUSTOMER_SESSION_COOKIE = "rfq_session";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

export function hashSessionToken(token: string): string {
  return createHash("sha256")
    .update("rfq-session-v1:" + token, "utf8")
    .digest("hex");
}

function generateOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function buildCustomerSessionCookieHeader(token: string): string {
  const parts = [
    `${CUSTOMER_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
  ];
  if (process.env.VERCEL === "1" || process.env.NODE_ENV === "production") {
    // Only mark Secure when running over HTTPS (Vercel or explicit https APP_ORIGIN).
    const origin = process.env.APP_ORIGIN || "";
    if (process.env.VERCEL === "1" || origin.startsWith("https://")) {
      parts.push("Secure");
    }
  }
  return parts.join("; ");
}

/**
 * Resolves an existing customer session from a Request cookie header without creating one.
 * Returns null if the cookie is missing or unrecognized.
 */
export async function resolveCustomerSession(
  req: Request,
): Promise<StoredCustomerSession | null> {
  const token = parseCookieHeader(
    req.headers.get("cookie"),
    CUSTOMER_SESSION_COOKIE,
  );
  if (!token || token.length < 24 || token.length > 128) return null;
  const hash = hashSessionToken(token);
  return getCustomerSessionByTokenHash(hash);
}

/**
 * Requires an existing valid server-issued customer session on the request.
 */
export async function requireCustomerSession(
  req: Request,
): Promise<StoredCustomerSession> {
  const session = await resolveCustomerSession(req);
  if (!session) {
    throw new Problem(
      "Your request session has expired. Refresh the page to continue.",
      401,
    );
  }
  return session;
}

/**
 * Resolves the customer session or issues a brand-new opaque server-issued session
 * and active draft. Returns the `Set-Cookie` header value when a new session is issued.
 */
export async function getOrCreateCustomerSession(req: Request): Promise<{
  session: StoredCustomerSession;
  draft: CustomerDraft;
  setCookieHeader: string | null;
}> {
  const existing = await resolveCustomerSession(req);
  if (existing) {
    const draft = await getCustomerDraft(
      existing.activeDraftId,
      existing.sessionId,
    );
    if (draft) {
      return { session: existing, draft, setCookieHeader: null };
    }
  }
  const token = generateOpaqueToken();
  const hash = hashSessionToken(token);
  const created = await createCustomerSession(hash);
  return {
    session: created.session,
    draft: created.draft,
    setCookieHeader: buildCustomerSessionCookieHeader(token),
  };
}

/**
 * Server Component helper to read an existing session from Next.js cookies().
 */
export async function getCustomerSessionFromServerCookies(): Promise<{
  session: StoredCustomerSession;
  draft: CustomerDraft;
} | null> {
  const token = (await cookies()).get(CUSTOMER_SESSION_COOKIE)?.value;
  if (!token || token.length < 24 || token.length > 128) return null;
  const session = await getCustomerSessionByTokenHash(hashSessionToken(token));
  if (!session) return null;
  const draft = await getCustomerDraft(session.activeDraftId, session.sessionId);
  if (!draft) return null;
  return { session, draft };
}
