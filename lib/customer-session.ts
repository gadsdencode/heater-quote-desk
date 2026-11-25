import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import {
  bindCustomerSessionToUser,
  createCustomerSession,
  getCustomerDraft,
  getCustomerLinkForDraft,
  getCustomerSessionByTokenHash,
  Problem,
  type StoredCustomerSession,
} from "./store";
import { parseCookieHeader } from "./owner-auth";
import {
  getOptionalAuthUserFromHeaders,
  getOptionalServerAuthUser,
  normalizeEmail,
  type AuthUser,
} from "./auth";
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

function cookieSecurityFlags(): string[] {
  const parts: string[] = [];
  if (process.env.VERCEL === "1" || process.env.NODE_ENV === "production") {
    const origin = process.env.APP_ORIGIN || "";
    if (process.env.VERCEL === "1" || origin.startsWith("https://")) {
      parts.push("Secure");
    }
  }
  return parts;
}

export function buildCustomerSessionCookieHeader(token: string): string {
  const parts = [
    `${CUSTOMER_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
    ...cookieSecurityFlags(),
  ];
  return parts.join("; ");
}

export function buildClearCustomerSessionCookieHeader(): string {
  const parts = [
    `${CUSTOMER_SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    ...cookieSecurityFlags(),
  ];
  return parts.join("; ");
}

function verifiedCustomerUser(user: AuthUser | null | undefined): AuthUser | null {
  if (!user || !user.emailVerified || user.role !== "customer") return null;
  return user;
}

/**
 * Checks whether `session` may be accessed under `currentAuthUser`.
 * - A session bound to user A is NEVER accessible when signed out or signed in as user B.
 * - An unbound guest session with an in-progress draft is preserved and bound to a customer who signs in.
 * - An unbound guest session with a submitted receipt belonging to a different email or another linked user
 *   is isolated from unrelated signed-in customers.
 */
async function evaluateSessionAccess(
  session: StoredCustomerSession,
  currentAuthUser: AuthUser | null,
  options?: { allowUnboundSubmittedForClaimCheck?: boolean },
): Promise<{ session: StoredCustomerSession; draft: CustomerDraft } | null> {
  const activeCustomer = verifiedCustomerUser(currentAuthUser);

  if (session.boundUserId) {
    if (!currentAuthUser || currentAuthUser.id !== session.boundUserId) {
      return null;
    }
  }

  const draft = await getCustomerDraft(session.activeDraftId, session.sessionId);
  if (!draft) return null;

  if (!session.boundUserId && activeCustomer) {
    if (draft.status === "draft") {
      // Preserve in-progress guest draft when the customer chooses to sign in.
      const bound = await bindCustomerSessionToUser(
        session.sessionId,
        activeCustomer.id,
      );
      if (bound) {
        session = { ...session, boundUserId: activeCustomer.id };
      }
    } else if (draft.status === "submitted") {
      const existingLink = await getCustomerLinkForDraft(draft.id);
      if (existingLink) {
        if (existingLink.userId !== activeCustomer.id) {
          return null;
        }
        await bindCustomerSessionToUser(session.sessionId, activeCustomer.id);
        session = { ...session, boundUserId: activeCustomer.id };
      } else if (
        !options?.allowUnboundSubmittedForClaimCheck &&
        normalizeEmail(draft.contactEmail) !== normalizeEmail(activeCustomer.email)
      ) {
        // Do not show another email's submitted guest receipt to a different signed-in customer.
        return null;
      }
    }
  } else if (!session.boundUserId && !currentAuthUser && draft.status === "submitted") {
    // If a guest receipt was already claimed (for example on another device), do not expose it
    // to an unauthenticated user after claiming? Wait: wait—guest who dismissed signup has no link!
    // Only if a verified user actually claimed it AND bound_user_id was set (which consumeRfqClaimToken does)
    // will boundUserId block unauthenticated reuse on a shared device.
  }

  return { session, draft };
}

/**
 * Resolves the raw `rfq_session` cookie without filtering unbound submitted receipts
 * (used strictly by the explicit claim endpoint so it can return a clear 403 mismatch error).
 */
export async function resolveRawCustomerSessionForClaim(
  req: Request,
): Promise<StoredCustomerSession | null> {
  const token = parseCookieHeader(
    req.headers.get("cookie"),
    CUSTOMER_SESSION_COOKIE,
  );
  if (!token || token.length < 24 || token.length > 128) return null;
  return getCustomerSessionByTokenHash(hashSessionToken(token));
}

/**
 * Resolves an existing customer session from a Request cookie header without creating one.
 * Returns null if the cookie is missing, unrecognized, or belongs to a different account.
 */
export async function resolveCustomerSession(
  req: Request,
  preloadedAuthUser?: AuthUser | null,
): Promise<StoredCustomerSession | null> {
  const token = parseCookieHeader(
    req.headers.get("cookie"),
    CUSTOMER_SESSION_COOKIE,
  );
  if (!token || token.length < 24 || token.length > 128) return null;
  const session = await getCustomerSessionByTokenHash(hashSessionToken(token));
  if (!session) return null;
  const authUser =
    preloadedAuthUser !== undefined
      ? preloadedAuthUser
      : await getOptionalAuthUserFromHeaders(req.headers);
  const access = await evaluateSessionAccess(session, authUser);
  return access ? access.session : null;
}

/**
 * Requires an existing valid server-issued customer session on the request.
 */
export async function requireCustomerSession(
  req: Request,
  preloadedAuthUser?: AuthUser | null,
): Promise<StoredCustomerSession> {
  const session = await resolveCustomerSession(req, preloadedAuthUser);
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
export async function getOrCreateCustomerSession(
  req: Request,
  preloadedAuthUser?: AuthUser | null,
): Promise<{
  session: StoredCustomerSession;
  draft: CustomerDraft;
  setCookieHeader: string | null;
}> {
  const authUser =
    preloadedAuthUser !== undefined
      ? preloadedAuthUser
      : await getOptionalAuthUserFromHeaders(req.headers);
  const token = parseCookieHeader(
    req.headers.get("cookie"),
    CUSTOMER_SESSION_COOKIE,
  );
  if (token && token.length >= 24 && token.length <= 128) {
    const existing = await getCustomerSessionByTokenHash(hashSessionToken(token));
    if (existing) {
      const access = await evaluateSessionAccess(existing, authUser);
      if (access) {
        return {
          session: access.session,
          draft: access.draft,
          setCookieHeader: null,
        };
      }
    }
  }
  const newToken = generateOpaqueToken();
  const hash = hashSessionToken(newToken);
  const boundUserId = verifiedCustomerUser(authUser)?.id ?? null;
  const created = await createCustomerSession(hash, boundUserId);
  return {
    session: created.session,
    draft: created.draft,
    setCookieHeader: buildCustomerSessionCookieHeader(newToken),
  };
}

/**
 * Server Component helper to read an existing session from Next.js cookies().
 */
export async function getCustomerSessionFromServerCookies(
  preloadedAuthUser?: AuthUser | null,
): Promise<{
  session: StoredCustomerSession;
  draft: CustomerDraft;
} | null> {
  const token = (await cookies()).get(CUSTOMER_SESSION_COOKIE)?.value;
  if (!token || token.length < 24 || token.length > 128) return null;
  const session = await getCustomerSessionByTokenHash(hashSessionToken(token));
  if (!session) return null;
  const authUser =
    preloadedAuthUser !== undefined
      ? preloadedAuthUser
      : await getOptionalServerAuthUser();
  return evaluateSessionAccess(session, authUser);
}
