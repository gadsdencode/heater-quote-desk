import "server-only";
import { guard } from "./http";
import {
  getAuthUserFromHeaders,
  getServerAuthUser,
  type AuthUser,
} from "./auth";
import { Problem } from "./store";

export function isPublicIntakeOnly(): boolean {
  return process.env.PUBLIC_INTAKE_ONLY?.trim() === "1";
}

export function parseCookieHeader(
  header: string | null,
  name: string,
): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function isVerifiedOwner(user: AuthUser | null | undefined): user is AuthUser {
  return Boolean(user && user.emailVerified && user.role === "owner");
}

export function isVerifiedCustomer(user: AuthUser | null | undefined): user is AuthUser {
  return Boolean(user && user.emailVerified && user.role === "customer");
}

export type OwnerAccessStatus =
  | { allowed: true; user: AuthUser }
  | {
      allowed: false;
      reason: "public_only" | "sign_in_required" | "forbidden";
      user?: AuthUser | null;
    };

/**
 * Checks whether the current Next.js server render has verified owner access.
 * - PUBLIC_INTAKE_ONLY=1 disables the owner workspace completely.
 * - Missing or unverified credentials always deny access (no open fallback).
 * - Non-owner authenticated accounts are denied with reason "forbidden".
 */
export async function checkOwnerPageAccess(): Promise<OwnerAccessStatus> {
  if (isPublicIntakeOnly()) {
    return { allowed: false, reason: "public_only" };
  }
  const user = await getServerAuthUser();
  if (!user) {
    return { allowed: false, reason: "sign_in_required" };
  }
  if (!isVerifiedOwner(user)) {
    return { allowed: false, reason: "forbidden", user };
  }
  return { allowed: true, user };
}

/**
 * Enforces server-verified owner authentication for private owner API routes:
 * /api/desk, /api/files/[id], /api/quotes/[id]/pdf, /api/outlook/*, /api/copilotkit/*.
 */
export async function ownerGuard(req: Request): Promise<AuthUser> {
  if (isPublicIntakeOnly()) {
    throw new Problem(
      "Owner workspace routes are disabled on public intake deployments.",
      403,
    );
  }
  guard(req);
  const user = await getAuthUserFromHeaders(req.headers);
  if (!user) {
    throw new Problem("Owner authentication required.", 401);
  }
  if (!isVerifiedOwner(user)) {
    throw new Problem("Owner access required.", 403);
  }
  return user;
}
