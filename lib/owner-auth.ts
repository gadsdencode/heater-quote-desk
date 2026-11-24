import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { guard } from "./http";
import { Problem } from "./store";

export const OWNER_SESSION_COOKIE = "quote_owner_session";

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

export function isPublicIntakeOnly(): boolean {
  return process.env.PUBLIC_INTAKE_ONLY?.trim() === "1";
}

export function configuredOwnerToken(): string {
  return process.env.OWNER_ACCESS_TOKEN?.trim() || "";
}

function expectedOwnerCookieValue(token: string): string {
  return createHash("sha256")
    .update("quote-desk-owner-session:" + token, "utf8")
    .digest("hex");
}

function isLoopbackHost(host: string): boolean {
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host.trim());
}

function isHostedUnconfiguredOwnerBlocked(host = ""): boolean {
  if (process.env.VERCEL !== "1") return false;
  if (configuredOwnerToken()) return false;
  if (process.env.ALLOW_UNAUTHENTICATED_OWNER?.trim() === "1") return false;
  if (host && isLoopbackHost(host)) return false;
  return true;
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

export function isOwnerTokenValid(candidate: string | null | undefined): boolean {
  const token = configuredOwnerToken();
  if (!token || !candidate) return false;
  return safeEqual(candidate.trim(), token);
}

export function isOwnerCookieValid(cookieValue: string | null | undefined): boolean {
  const token = configuredOwnerToken();
  if (!token || !cookieValue) return false;
  return safeEqual(cookieValue.trim(), expectedOwnerCookieValue(token));
}

export function makeOwnerCookieValue(): string {
  const token = configuredOwnerToken();
  if (!token) {
    throw new Problem("Owner access token is not configured.", 503);
  }
  return expectedOwnerCookieValue(token);
}

export type OwnerAccessStatus =
  | { allowed: true; mode: "local" | "token" }
  | { allowed: false; reason: "public_only" | "unconfigured_hosted" | "sign_in_required" };

/**
 * Checks whether the current Next.js server render has verified owner access.
 * Used by app/page.tsx so the owner workspace never renders on a public-only
 * deployment or an unauthenticated hosted deployment.
 */
export async function checkOwnerPageAccess(
  host = "",
): Promise<OwnerAccessStatus> {
  if (isPublicIntakeOnly()) {
    return { allowed: false, reason: "public_only" };
  }
  if (isHostedUnconfiguredOwnerBlocked(host)) {
    return { allowed: false, reason: "unconfigured_hosted" };
  }
  const token = configuredOwnerToken();
  if (!token) {
    return { allowed: true, mode: "local" };
  }
  const cookieVal = (await cookies()).get(OWNER_SESSION_COOKIE)?.value;
  if (isOwnerCookieValid(cookieVal)) {
    return { allowed: true, mode: "token" };
  }
  return { allowed: false, reason: "sign_in_required" };
}

/**
 * Enforces verified owner access for all private owner API routes
 * (/api/desk, /api/files/[id], /api/quotes/[id]/pdf, /api/outlook/*, /api/copilotkit/*).
 * Same-origin checks alone never authenticate an owner when hosted publicly.
 */
export function ownerGuard(req: Request): void {
  if (isPublicIntakeOnly()) {
    throw new Problem(
      "Owner workspace routes are disabled on public intake deployments.",
      403,
    );
  }
  guard(req);
  const host = req.headers.get("host") || "";
  if (isHostedUnconfiguredOwnerBlocked(host)) {
    throw new Problem(
      "Owner routes require OWNER_ACCESS_TOKEN on hosted deployments.",
      403,
    );
  }
  const token = configuredOwnerToken();
  if (!token) {
    // Local single-owner loopback workspace (or explicit private deployment).
    return;
  }
  const auth = req.headers.get("authorization") || "";
  const bearer = auth.toLowerCase().startsWith("bearer ")
    ? auth.slice(7).trim()
    : null;
  const headerToken = req.headers.get("x-owner-token")?.trim() || null;
  if (isOwnerTokenValid(bearer) || isOwnerTokenValid(headerToken)) {
    return;
  }
  const cookieVal = parseCookieHeader(
    req.headers.get("cookie"),
    OWNER_SESSION_COOKIE,
  );
  if (isOwnerCookieValid(cookieVal)) {
    return;
  }
  throw new Problem("Owner authentication required.", 401);
}
